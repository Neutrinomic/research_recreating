//! Private multi-owner dispatch. Only the authenticated action is recorded.
//! No effects are visible if a later reducer or journal admission refuses.
pub(crate) mod guard;
mod handles;
pub mod memory;
mod pool;
mod pool_api;
mod release;
pub(crate) mod replacement;
pub(crate) mod replacement_api;
pub(crate) use release::link;
mod retired;
mod seal;
pub(crate) mod seal_api;
pub(crate) mod stage_api;
pub(crate) use staging::LIMIT_RELEASED;
mod stage_replace;
pub(crate) mod stage_replace_api;
mod staging;
mod stall;
pub(crate) mod timer;

use crate::{
    Action, engine,
    history::VenueLog,
    maker, reserve,
    state::{Data, Transfer},
};
use cdk_rsx::Principal;
use cdk_rsx_reactor::{Result, WorkPriority, scheduler::Lease};
use cdk_rsx_rechain::{DispatchError, reducer::recorded};
use cdk_rsx_store::{
    Access, Scope,
    reducer::{Commit, pure},
};
use memory::current as Mem;
use std::{
    cell::{OnceCell, RefCell},
    rc::Rc,
};

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Venue {
    retired: RefCell<retired::Index>,
    maker: maker::Maker,
    reserve: Rc<reserve::Reserve>,
    profiles: Rc<crate::profile::Profiles>,
    order_wake: OnceCell<Lease<WorkPriority>>,
    prices: OnceCell<Rc<crate::prices::Prices>>,
}

impl Venue {
    pub(crate) fn replayed_freezes(&self) -> [bool; crate::state::ASSETS] {
        self.retired.borrow().frozen
    }
}

impl<A: Access> View<'_, A> {
    pub(crate) fn inspect_cash<T>(&self, f: impl FnOnce(&Data, u128) -> T) -> Result<T> {
        let d = self.memory.read()?;
        Ok(f(&d.economy, d.pool_cash))
    }
    pub(crate) fn pool_key(&self, who: Principal, key: u64) -> Result<bool> {
        let d = self.memory.read()?;
        Ok(d.economy
            .seat(who)
            .is_some_and(|id| d.pool_keys.contains_key(&(id, key))))
    }
    pub(crate) fn inspect_partial<T>(
        &self,
        f: impl FnOnce(&Data, &cdk_rsx_collections::nyxus::Map<(u8, u64), Mem::Partial>) -> T,
    ) -> Result<T> {
        let v = self.memory.read()?;
        Ok(f(&v.economy, &v.partial))
    }

    pub(crate) fn inspect_direct<T>(
        &self,
        f: impl FnOnce(&Data, &cdk_rsx_collections::nyxus::Map<(u8, u64), Mem::Direct>) -> T,
    ) -> Result<T> {
        let v = self.memory.read()?;
        Ok(f(&v.economy, &v.direct))
    }

    pub(crate) fn inspect_archive<T>(
        &self,
        f: impl FnOnce(&Data, &Mem::Archive) -> T,
    ) -> Result<T> {
        let v = self.memory.read()?;
        Ok(f(&v.economy, &v.archive))
    }

    pub(crate) fn inspect<T>(&self, f: impl FnOnce(&Data) -> T) -> Result<T> {
        Ok(f(&self.memory.read()?.economy))
    }

    pub(crate) fn retired(&self, who: Principal, key: u64) -> Option<Transfer> {
        self.service.retired.borrow().get(who, key)
    }

    pub(crate) fn page(&self, who: Principal, after: u64, limit: u8) -> (Vec<Transfer>, bool) {
        self.service.retired.borrow().page(who, after, limit)
    }

    pub(crate) fn frozen(&self) -> [bool; crate::state::ASSETS] {
        self.service
            .reserve
            .view(self.access())
            .frozen()
            .expect("reserve owner")
    }

    pub(crate) fn movement(&self, k: usize) -> u64 {
        self.service
            .reserve
            .view(self.access())
            .movement(k)
            .expect("configured asset")
    }

    pub(crate) fn previous_replacement(&self, a: &Action) -> Result<std::result::Result<bool, u8>> {
        let d = self.memory.read()?;
        if let Some(t) = d.archive.closed(&d.economy, a.who, a.key) {
            return Ok(if a.index == 0 || t.parent != a.index {
                Ok(false)
            } else if (t.amount, t.price, t.deadline_ns) == (a.amount, a.price, a.extra) {
                Ok(true)
            } else {
                Err(10)
            });
        }
        Ok(d.economy.previous_replacement(a, &d.replaced_key))
    }

    pub(crate) fn control(&self, who: Principal) -> Result<maker::Control> {
        Ok(self.service.maker.view(self.access()).control(who)?)
    }

    pub(crate) fn due(&self, now: u64) -> Result<u64> {
        Ok(self.service.maker.view(self.access()).due(now)?)
    }

    fn deadline(&self) -> Result<Option<u64>> {
        let data = self.memory.read()?;
        let hard = data.hard_deadline;
        let lease = self.service.maker.view(self.access()).deadline()?;
        Ok(lease
            .into_iter()
            .chain((hard != 0).then_some(hard))
            .chain(data.deadline())
            .min())
    }

    pub(crate) fn retired_check(
        &self,
        data: &Data,
        action: &Action,
    ) -> std::result::Result<(), u8> {
        self.service
            .retired
            .borrow()
            .check_with(data, action, self.frozen())
    }

    pub(crate) fn rebuild(
        &self,
        history: cdk_rsx_rechain::View<'_, A>,
        source: Principal,
    ) -> Result<()> {
        let data = self.memory.read()?;
        if data.hard_deadline != data.economy.books.hard_deadline() {
            return Err(cdk_rsx_reactor::Error::Corrupt(
                "invalid order deadline index",
            ));
        }
        if !data.archive.check_shape(&data.economy) {
            return Err(cdk_rsx_reactor::Error::Corrupt("invalid book archive"));
        }
        if !data
            .economy
            .check_direct_receipts(data.archive.through, |owner, key| {
                data.direct.get(&(owner, key)).copied()
            })
        {
            return Err(cdk_rsx_reactor::Error::Corrupt("invalid direct receipt"));
        }
        if !data
            .economy
            .check_partial_receipts(data.archive.through, |owner, key| {
                data.partial.get(&(owner, key)).copied()
            })
        {
            return Err(cdk_rsx_reactor::Error::Corrupt(
                "invalid partial swap receipt",
            ));
        }
        let rebuilt = retired::rebuild(&data, history, source)?;
        if replacement::consistent(&data, &rebuilt).is_none() {
            return Err(cdk_rsx_reactor::Error::Corrupt(
                "invalid replacement receipts",
            ));
        }
        if stage_replace::consistent(&data, &rebuilt).is_none() {
            return Err(cdk_rsx_reactor::Error::Corrupt(
                "invalid staged replacement receipts",
            ));
        }
        if pool::consistent(&data, &rebuilt).is_none() {
            return Err(cdk_rsx_reactor::Error::Corrupt(
                "invalid collateral pool accounting",
            ));
        }
        if seal::consistent(&data, &rebuilt).is_none() {
            return Err(cdk_rsx_reactor::Error::Corrupt(
                "invalid order key closures",
            ));
        }
        if staging::consistent(&data).is_none()
            || data
                .active()
                .iter()
                .any(|e| rebuilt.get(data.economy.user(e.owner).who, e.key).is_some())
        {
            return Err(cdk_rsx_reactor::Error::Corrupt("invalid stage holds"));
        }
        *self.service.retired.borrow_mut() = rebuilt;
        Ok(())
    }
}

mod reducer;
impl View<'_, Scope<'_>> {
    fn reducer(&self) -> impl Commit<Action, Error = u8> {
        pure(self.memory, reducer::decide, reducer::apply)
    }

    pub(crate) fn sweep(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        now: u64,
    ) -> Result<u8> {
        if self.deadline()?.is_none_or(|t| t > now) {
            return Ok(0);
        }
        let a = Action {
            when: now,
            index: self.due(now)?,
            ..Action::new(Principal::management_canister(), 24, 0)
        };
        self.dispatch(history, a, now)
    }

    pub(crate) fn execute(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        action: &Action,
        now: u64,
    ) -> Result<u8> {
        // Expiry is independent of the next customer's success. A stale
        // renewal must never revive an order when delivery of a timer is late.
        if matches!(action.op, 4 | 10..=14 | 18 | 23 | 26 | 27..=29 | 31 | 33..=35 | replacement::REPLACE | 42..=45)
        {
            if let Err(code) = stage_replace::collision(&*self.memory.read()?, action) {
                return Ok(code);
            }
            if let Err(code) = replacement::collision(&*self.memory.read()?, action) {
                return Ok(code);
            }
            // A delayed placement cannot spend its sealed key or even
            // trigger expiry work on another customer's behalf.
            if let Err(code) = pool::collision(&*self.memory.read()?, action) {
                return Ok(code);
            }
            if let Err(code) = seal::collision(&*self.memory.read()?, action) {
                return Ok(code);
            }
            let code = self.sweep(history, now)?;
            if code != 0 {
                return Ok(code);
            }
            return self.book_action(history, *action, now);
        }
        if action.op == guard::ENABLE {
            let code = self.guard_enable(action)?;
            if code != 0 {
                return Ok(code);
            }
        }
        if matches!(action.op, 24 | 30 | 32) {
            return Ok(1);
        }
        self.dispatch(history, *action, now)
    }

    fn dispatch(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        a: Action,
        now: u64,
    ) -> Result<u8> {
        self.dispatch_bound(history, a, now, None)
    }

    fn create_named(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        a: Action,
        name: &str,
    ) -> Result<u8> {
        self.dispatch_bound(history, a, a.when, Some(name))
    }

    fn dispatch_bound(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        mut a: Action,
        now: u64,
        name: Option<&str>,
    ) -> Result<u8> {
        let (displaced, credit, refresh_clock) = {
            let owner = self.memory.read()?;
            let d = &owner.economy;
            let stats = retired::complete(d, &history)?;
            // Direct and prepared push claims credit on success. A Takt
            // posting (6) may also be an outgoing payment, so look up the
            // trusted ticket in the same image used by the decision.
            let mut credit = matches!(a.op, 9 | 17);
            // Only the private thunk assigns customer slots and binds ledger
            // metadata for the reserve reducer. Clients supply neither.
            if a.op == 23 {
                a.asset = d.seat(a.who).unwrap_or(0);
            }
            if matches!(a.op, 5..=8 | 15 | 21) {
                if let Some(i) = d.transfer(a.who, a.key) {
                    let t = d.transfers[i];
                    a.asset = t.asset;
                    if a.op == 5 {
                        a.price = if t.kind == 2 { 2 } else { 0 };
                    } else if a.op == 6 {
                        credit = t.kind == 1;
                    }
                }
            }
            if let Err(code) = self.retired_check(d, &a) {
                return Ok(code);
            }
            let armed = self.service.maker.view(self.access()).armed()?;
            let fits = if matches!(a.op, pool::CREATE..=pool::RETURN) {
                pool::admit(
                    &owner,
                    &a,
                    crate::history::MAX_RECORDS.saturating_sub(stats.local_records),
                )
            } else {
                let used = stats
                    .local_records
                    .saturating_add(u64::from(owner.funded_pools));
                crate::history::admit(used, d, &a, armed, owner.waiting_limits)
            };
            if !fits {
                return Ok(pool::with_name(&owner, &pool::Input { action: a, name })
                    .err()
                    .unwrap_or(7));
            }
            (
                retired::candidate(d, &a),
                credit,
                match a.op {
                    29 | 33..=35 | 42..=45 => owner
                        .stage_wake()
                        .is_none_or(|t| stall::wake(a.when, a.extra) < t),
                    // Without a hard date or waiting stages, replacement
                    // only removes dates and renews existing leases later.
                    // An early alarm will reread the actual deadlines.
                    replacement::REPLACE => a.extra != 0 || owner.stage_count != 0,
                    4 | 10..=14 | 18 | 23 | 24 | 26 => true,
                    _ => false,
                },
            )
        };
        let maker = self.service.maker.view(self.access()).reducer();
        let reserve = self.service.reserve.view(self.access()).reducer();
        let venue = pool::Witness(pure(self.memory, pool::with_name, reducer::apply), name);
        let tree = recorded::<VenueLog, _>((venue, (reserve, maker)));
        let result = history.dispatch::<VenueLog, _>(&a, &tree, now, |accepted, _| {
            if let Some(old) = displaced {
                self.service.retired.borrow_mut().insert(old)?;
            }
            // Only a committed credit can retain a live draft. Propagate
            // Store errors to Rechain so the whole IC turn rolls back.
            if credit {
                self.service
                    .profiles
                    .view(self.access())
                    .promote(accepted.who, now)?;
            }
            Ok(())
        })?;
        Ok(match result {
            Ok(_) => {
                // A direct (27) or partial paired swap (28) never rests. It can only remove a
                // deadline or move an existing lease later. Keep the early
                // alarm and let Reactor read the live book on delivery.
                if refresh_clock && let Some(wake) = self.service.order_wake.get() {
                    wake.changed();
                }
                0
            }
            Err(DispatchError::App(code)) => code,
            Err(DispatchError::Rechain(_)) => 251,
        })
    }
}

#[cfg(test)]
mod tests;

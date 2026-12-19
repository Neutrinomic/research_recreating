//! Only this transient link can authorize a release. Record a snapshot of
//! the timing evidence in the action so replay needs no publisher or timer.
use super::{Action, Principal, Result, Scope, Venue, View, stall};
use crate::prices::{Prices, memory::current::Market};
use cdk_rsx_store::Access;
use std::rc::Rc;

pub(crate) fn link(venue: &Rc<Venue>, prices: &Rc<Prices>) -> Result<()> {
    venue
        .prices
        .set(prices.clone())
        .map_err(|_| cdk_rsx_reactor::Error::AlreadyExists)?;
    prices
        .venue
        .set(Rc::downgrade(venue))
        .map_err(|_| cdk_rsx_reactor::Error::AlreadyExists)
}

impl<A: Access> View<'_, A> {
    pub(crate) fn price_changed(&self) -> cdk_rsx_store::Result<()> {
        if self.memory.read()?.stage_count != 0
            && let Some(wake) = self.service.order_wake.get()
        {
            wake.changed();
        }
        Ok(())
    }

    pub(crate) fn has_stage(&self, who: Principal, key: u64) -> Result<bool> {
        Ok(self.memory.read()?.staged(who, key).is_some())
    }

    pub(super) fn references(&self) -> Result<(u64, [Market; 4])> {
        let prices = self
            .service
            .prices
            .get()
            .ok_or(cdk_rsx_reactor::Error::Corrupt("missing prices"))?;
        Ok(prices.view(self.access()).references()?)
    }

    fn release_action(&self, now: u64, filter: Option<&Action>) -> Result<Option<Action>> {
        let d = self.memory.read()?;
        if d.stage_count == 0 {
            return Ok(None);
        }
        let (epoch, markets) = self.references()?;
        if d.active().iter().any(|entry| entry.epoch != epoch) {
            return Ok(Some(Action {
                when: now,
                index: epoch,
                ..Action::new(Principal::management_canister(), 32, 0)
            }));
        }
        // An update has already swept leases. A read-only preview must
        // exclude orders that the same sweep would disconnect.
        let due = if filter.is_some_and(|a| a.key == 0) {
            self.due(now)?
        } else {
            0
        };
        for entry in d.active() {
            if due & (1u64 << (entry.owner - 1)) != 0 {
                continue;
            }
            if filter.is_some_and(|a| {
                entry.asset != a.asset && !(matches!(a.op, 18 | 28) && entry.asset == a.side)
            }) {
                continue;
            }
            let m = &markets[entry.asset as usize - 1];
            if now >= entry.deadline_ns {
                continue;
            }
            let valid = m.applied_ns <= now
                && m.published != 0
                && m.price != 0
                && matches!(m.source, 1 | 2)
                && m.observed_ns <= now
                && now - m.observed_ns <= stall::AGE;
            let source = if valid && entry.created_ns < m.dispatch_ns {
                m.source
            } else if now.saturating_sub(entry.created_ns) >= stall::STALL {
                // A short deadline cannot reach this arm. The reducer checks
                // the policy again from the durable receipt before execution.
                let row = &d.stages[&(entry.owner, entry.key)];
                if !valid || !row.limit() {
                    return Ok(Some(Action {
                        asset: entry.asset,
                        side: stall::REFUND,
                        index: epoch,
                        when: now,
                        ..Action::new(d.economy.user(entry.owner).who, 30, entry.key)
                    }));
                }
                m.source + 2
            } else {
                continue;
            };
            return Ok(Some(Action {
                asset: entry.asset,
                side: source,
                price: m.price,
                when: now,
                index: epoch,
                extra: m.published,
                amount: m.dispatch_ns.into(),
                target_amount: m.observed_ns.into(),
                target_price: m.applied_ns.into(),
                ..Action::new(d.economy.user(entry.owner).who, 30, entry.key)
            }));
        }
        Ok(None)
    }

    pub(crate) fn stage_barrier(&self, a: &Action) -> Result<bool> {
        if self
            .release_action(a.when, Some(a))?
            .is_none_or(|action| action.op != 30)
        {
            return Ok(false);
        }
        // Replays still have to reach the original key/terms check.
        let d = self.memory.read()?;
        let base = &d.economy;
        Ok(!(d.staged(a.who, a.key).is_some()
            || base
                .seat(a.who)
                .is_some_and(|owner| crate::spot::used(base, owner, a.key))
            || d.archive.closed(base, a.who, a.key).is_some()))
    }

    /// One disposable image per quote. Keep the published account unchanged
    /// until a journal decision actually refunds the hold.
    pub(crate) fn quote_book<T>(
        &self,
        a: &Action,
        plan: impl FnOnce(Box<super::Data>, &Action, u64) -> std::result::Result<T, u8>,
    ) -> Result<std::result::Result<T, u8>> {
        if self.stage_barrier(a)? {
            return Ok(Err(7));
        }
        let mask = self.due(a.when)?;
        let mut quote = *a;
        let code = self.guard_price(&mut quote, mask)?;
        if code != 0 {
            return Ok(Err(code));
        }
        let d = self.memory.read()?;
        let mut work = Box::new(d.economy);
        if d.stage_count != 0 {
            let epoch = self.references()?.0;
            if let Err(code) = super::staging::refunds_at(&d, &mut work, a.when, mask, Some(epoch))
            {
                return Ok(Err(code));
            }
        }
        Ok(plan(work, a, mask))
    }

    pub(super) fn wake_at(&self, now: u64) -> Result<Option<u64>> {
        if self.release_action(now, None)?.is_some() {
            Ok(Some(now))
        } else {
            // The soft wake does not authorize an expiry sweep. Keep it
            // separate so an unrelated command cannot journal an empty sweep.
            Ok(self
                .deadline()?
                .into_iter()
                .chain(self.memory.read()?.stage_wake())
                .min())
        }
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn service_stage(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        now: u64,
    ) -> Result<u8> {
        let code = self.sweep(history, now)?;
        if code != 0 {
            return Ok(code);
        }
        match self.release_action(now, None)? {
            Some(action) => self.dispatch(history, action, now),
            None => Ok(0),
        }
    }

    pub(super) fn book_action(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        mut a: Action,
        now: u64,
    ) -> Result<u8> {
        if let Some(reset) = self.release_action(now, None)?.filter(|r| r.op == 32) {
            let code = self.dispatch(history, reset, now)?;
            if code != 0 {
                return Ok(code);
            }
        }
        if matches!(a.op, 29 | 33..=35)
            && !self.has_stage(a.who, a.key)?
            && (a.index == 0 || a.index != self.references()?.0)
        {
            return Ok(10);
        }
        if matches!(a.op, 42..=45) {
            let (epoch, markets) = self.references()?;
            if epoch == 0 || a.target_price != u128::from(epoch) {
                return Ok(10);
            }
            if a.op <= 43 {
                // Capture the same in-flight watermark as ordinary cancellation.
                let dispatch = markets[a.asset as usize - 1]
                    .active
                    .iter()
                    .filter(|x| x.id != 0)
                    .map(|x| x.dispatch_ns)
                    .max()
                    .unwrap_or(0);
                a.target_price |= u128::from(dispatch) << 64;
            }
        }
        if a.op == 11 && self.has_stage(a.who, a.key)? {
            a.op = 31;
        }
        if a.op == 31 {
            let d = self.memory.read()?;
            a.index = if let Some(row) = d.staged(a.who, a.key).filter(|r| r.waiting()) {
                self.references()?.1[row.asset as usize - 1]
                    .active
                    .iter()
                    .filter(|x| x.id != 0)
                    .map(|x| x.dispatch_ns)
                    .max()
                    .unwrap_or(0)
            } else {
                0
            };
        }
        if matches!(
            a.op,
            10 | 12..=14 | 18 | 27 | 28 | super::replacement::REPLACE | 42..=45
        ) && self.stage_barrier(&a)?
        {
            return Ok(7);
        }
        let code = self.guard_price(&mut a, 0)?;
        if code != 0 {
            return Ok(code);
        }
        self.dispatch(history, a, now)
    }
}

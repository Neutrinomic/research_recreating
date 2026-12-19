//! Controller inspection never changes payment eligibility. Only the Takt
//! scheduler may dispatch an unsent leg, even when an operator requests work.
use super::*;
use crate::root;
use cdk_rsx::api;

fn bucket(r: &Row, leg: usize) -> Option<usize> {
    let state = r.legs[leg].state;
    if matches!(state, RESERVED | SENT | FEE_HOLD | DISPUTED) {
        Some(18 * r.asset(leg) + 9 * usize::from(leg != 0) + usize::from(state))
    } else {
        None
    }
}
fn prefix(group: usize) -> u128 {
    (group as u128) << 96
}
fn age_key(group: usize, created: u64, slot: u32, leg: usize) -> u128 {
    prefix(group) | (u128::from(created) << 32) | (u128::from(slot) << 2) | leg as u128
}

impl Data {
    pub(super) fn project_pending(&mut self, slot: u32, old: &Row, new: &Row) {
        let mut changed = false;
        for i in 0..3 {
            if old.legs[i].state == new.legs[i].state {
                continue;
            }
            changed = true;
            if let Some(g) = bucket(old, i) {
                let k = age_key(g, old.created, slot, i);
                assert!(self.oldest.remove(&k).is_some());
                self.open_count[g] = self.open_count[g].checked_sub(1).expect("pending count");
                self.open_gross[g] = self.open_gross[g]
                    .checked_sub(old.legs[i].gross)
                    .expect("pending amount");
            }
            if let Some(g) = bucket(new, i) {
                let k = age_key(g, new.created, slot, i);
                assert!(self.oldest.insert(k, 0).is_none());
                self.open_count[g] += 1;
                self.open_gross[g] = self.open_gross[g]
                    .checked_add(new.legs[i].gross)
                    .expect("gross bound");
            }
        }
        if changed {
            if new.settled() {
                self.pending.remove(&slot);
            } else {
                self.pending.insert(slot, 0);
            }
        }
    }

    fn payout_page(&self, start: u32, stop: u32) -> (u32, Option<u32>) {
        let mut index = self.pending.range(start..stop);
        let mut next = stop;
        for _ in 0..16 {
            let Some((&slot, _)) = index.next() else {
                return (stop, None);
            };
            next = slot + 1;
            let row = &self.rows[&slot];
            if row.legs[1..]
                .iter()
                .any(|p| p.state == RESERVED && !p.assigned && p.fee_refusals == 0)
                && self.permitted(self.accounts[row.user as usize].owner, true)
            {
                return (next, Some(slot));
            }
        }
        (next, None)
    }

    fn aggregates(&self, now: u64) -> Vec<Outstanding> {
        (0..36)
            .filter(|&g| self.open_count[g] != 0)
            .map(|g| {
                let (key, _) = self
                    .oldest
                    .range(prefix(g)..prefix(g + 1))
                    .next()
                    .expect("oldest matching leg");
                let first = (*key >> 32) as u64;
                Outstanding {
                    asset: (g / 18) as u8,
                    funding: g % 18 < 9,
                    state: (g % 9) as u8,
                    count: self.open_count[g],
                    gross: self.open_gross[g],
                    oldest_created: first,
                    age_ns: now.saturating_sub(first),
                }
            })
            .collect()
    }
}
impl<A: Access> View<'_, A> {
    pub(crate) fn payouts_enabled(&self) -> Result<bool> {
        let d = self.memory.read()?;
        Ok(d.policy.activation.creation != 0
            && d.mode != 2
            && (0..2).any(|asset| d.open_count[18 * asset + 9 + RESERVED as usize] != 0))
    }
    pub(crate) fn payout_page(&self, start: u32, stop: u32) -> Result<(u32, Option<u32>)> {
        Ok(self.memory.read()?.payout_page(start, stop))
    }
    pub fn pending_slots(&self, after: u32, limit: u8) -> Result<Vec<u32>> {
        let d = self.memory.read()?;
        Ok(d.pending
            .range(after..)
            .take(usize::from(limit.min(16)))
            .map(|(slot, _)| *slot)
            .collect())
    }
}

#[cdk_rsx::dto]
pub struct Outstanding {
    pub asset: u8,
    pub funding: bool,
    pub state: u8,
    pub count: u32,
    pub gross: u64,
    pub oldest_created: u64,
    pub age_ns: u64,
}

// Keep the established OperatorHealth encoding stable for older clients.
// A fenced upgrade must be able to restore the *original* business mode.
fn can_restore(mode: u8, changes: u8) -> bool {
    match mode {
        0 => changes < u8::MAX - 3,
        1 => changes < u8::MAX - 1,
        2 => true,
        _ => false,
    }
}

#[cdk_rsx::dto]
pub struct OperatorLimits {
    pub version: u64,
    pub mode: u8,
    pub modes: u8,
    pub max_modes: u8,
    pub can_restore_mode: bool,
    pub policy_changes: u16,
    pub policy_change_limit: u16,
    pub fee_changes: u16,
    pub max_fee_changes: u16,
    pub positions: u32,
    pub max_positions: u32,
    pub ticks: u32,
    pub max_ticks: u32,
    pub foreign_used: u32,
    pub foreign_limit: u32,
    pub staged0_used: u32,
    pub staged1_used: u32,
    pub staged_limit_per_asset: u32,
    pub activity_configured: bool,
    pub activity_consumer: bool,
    pub forwarding_backlog: u64,
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn operator_limits() -> OperatorLimits {
    let activity = crate::activity::activity_status();
    root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        let (foreign_used, foreign_limit, [staged0_used, staged1_used], staged_limit_per_asset) =
            app.recovery().occupancy()?;
        Ok(OperatorLimits {
            version: api::canister_version(),
            mode: d.mode,
            modes: d.policy.modes,
            max_modes: u8::MAX,
            can_restore_mode: can_restore(d.mode, d.policy.modes),
            policy_changes: d.policy.changes,
            policy_change_limit: policy::CHANGE_LIMIT,
            fee_changes: d.policy.repricings,
            max_fee_changes: MAX_REPRICINGS,
            positions: d.portfolio.live_count() as u32,
            max_positions: positions::LIVE_CAP as u32,
            ticks: d.market.len() as u32,
            max_ticks: amm::TICK_CAP as u32,
            foreign_used,
            foreign_limit,
            staged0_used,
            staged1_used,
            staged_limit_per_asset,
            activity_configured: activity.configured,
            activity_consumer: activity.consumer,
            forwarding_backlog: if activity.configured && !activity.consumer {
                activity.count - activity.confirmed
            } else {
                0
            },
        })
    })
}

#[cdk_rsx::dto]
pub struct OperatorHealth {
    pub version: u64,
    pub cycles: Vec<u64>,
    pub liquid_cycles: Vec<u64>,
    pub dispatch_paused: bool,
    pub mode: u8,
    pub epoch: u64,
    pub retired: bool,
    pub users: u32,
    pub user_slots: u32,
    pub admissions: u32,
    pub ordinary_remaining: u32,
    pub records: u64,
    pub max_records: u64,
    pub fee_changes: u16,
    pub last_fee_change: u64,
    pub ordered_turns: u32,
    pub worker_remaining: u32,
    pub active_generation: u64,
    pub workflow_pending: u32,
    pub logical_calls: u32,
    pub physical_calls: u32,
    pub reactor_outgoing: u64,
    pub unconfirmed_fills: u64,
    pub pending_operations: u32,
    pub totals: Vec<Outstanding>,
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn operator_health() -> OperatorHealth {
    let (workflow_pending, logical_calls, physical_calls) = root::driver_counts();
    let activity = crate::activity::activity_status();
    root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        Ok(OperatorHealth {
            version: api::canister_version(),
            cycles: crate::liquidity::limbs(api::canister_cycle_balance()),
            liquid_cycles: crate::liquidity::limbs(api::canister_liquid_cycle_balance()),
            dispatch_paused: cdk_rsx::dispatch::is_paused(),
            mode: d.mode,
            epoch: d.epoch,
            retired: d.policy.retired,
            users: d.accounts.len() as u32,
            user_slots: USERS as u32,
            admissions: d.count,
            ordinary_remaining: d.remaining(app.history().stats(0)?.expect("history").next_index),
            records: app.history().stats(0)?.expect("history").next_index,
            max_records: renewal::PHYSICAL_RECORDS,
            fee_changes: d.policy.repricings,
            last_fee_change: d.policy.refreshed_at,
            ordered_turns: d.worker_turns,
            worker_remaining: MAX_WORKER_TURNS - d.worker_turns,
            active_generation: d.work.generation,
            workflow_pending,
            logical_calls,
            physical_calls,
            reactor_outgoing: activity.outgoing,
            unconfirmed_fills: if activity.consumer {
                0
            } else {
                activity.count - activity.confirmed
            },
            pending_operations: d.pending.len() as u32,
            totals: d.aggregates(api::time()),
        })
    })
}

#[cdk_rsx::dto]
pub struct OpenItem {
    pub cursor: u32,
    pub owner: Principal,
    pub id: u64,
    pub created: u64,
    pub decision: u8,
    pub funding: crate::Leg,
    pub output: crate::Leg,
    pub refund: crate::Leg,
}
#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn open_obligations(after: u32, limit: u8) -> Vec<OpenItem> {
    let rows = root::read(|app| {
        let book = app.book();
        let slots = book.pending_slots(after, limit)?;
        let d = book.memory.read()?;
        Ok(slots
            .into_iter()
            .map(|slot| {
                let r = d.rows[&slot];
                (slot, d.accounts[usize::from(r.user)].owner, r)
            })
            .collect::<Vec<_>>())
    });
    rows.into_iter()
        .map(|(slot, owner, r)| OpenItem {
            cursor: slot + 1,
            owner,
            id: r.terms.id,
            created: r.created,
            decision: r.decision,
            funding: crate::leg(r.legs[0], true),
            output: crate::leg(r.legs[1], false),
            refund: crate::leg(r.legs[2], false),
        })
        .collect()
}

#[cdk_rsx::dto]
pub struct WorkPage {
    pub cursor: u32,
    pub started: u8,
}
#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller)]
fn drive_payments(after: u32, limit: u8) -> WorkPage {
    let (cursor, started) = root::drive_page(after, limit, api::time());
    WorkPage { cursor, started }
}

/// Notifications only. A matching driver owns all actual work, including
/// the original deadline, assignment identity and final eligibility checks.
#[cdk_rsx::dto]
pub struct JobWake {
    pub order_wake: bool,
    pub payout_wake: bool,
    pub fees_verified: bool,
}

#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller)]
async fn force_restart_jobs(probe_fees: bool) -> JobWake {
    let (order_wake, payout_wake) = root::with(|app| {
        if cdk_rsx::dispatch::is_paused() {
            return Ok((false, false));
        }
        let book = app.book();
        let mut orders = false;
        if let Some(head) = book.order_head()?
            && (head.can_begin || (head.ticket.generation != 0 && api::time() < head.retry_at))
            && let Some(lease) = book.service.order_wake.get()
        {
            lease.changed();
            orders = true;
        }
        let mut payouts = false;
        if book.payouts_enabled()? {
            // Inspect at most 16 pending entries. A full, blocked prefix
            // leaves the rest to the normal bounded Reactor scan.
            let stop = book.count()?;
            let (next, found) = book.payout_page(0, stop)?;
            let start = found.unwrap_or(next);
            if start < stop {
                payouts = book.service.payout_wake.restart(start, stop);
            }
        }
        Ok((orders, payouts))
    });
    let fees_verified = probe_fees && crate::management::restart_fee_probe().await;
    JobWake {
        order_wake,
        payout_wake,
        fees_verified,
    }
}

#[cdk_rsx::dto]
pub struct VaultSample {
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub vault0: Option<u64>,
    pub vault1: Option<u64>,
    pub start: u64,
    pub finish: u64,
    pub before: u64,
    pub after: u64,
}

#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller)]
async fn observe_vault() -> Option<VaultSample> {
    let caller = api::msg_caller();
    if cdk_rsx::dispatch::is_paused() {
        return None;
    }
    let start = api::time();
    let ([ledger0, ledger1], before) = root::read(|app| {
        Ok((
            app.book().config()?.0,
            app.history().stats(0)?.expect("history").next_index,
        ))
    });
    if !policy::valid(ledger0) || !policy::valid(ledger1) {
        return None;
    }
    let vault0 = ledger::vault_balance(ledger0).await;
    if !api::is_controller(&caller) || cdk_rsx::dispatch::is_paused() {
        return None;
    }
    let vault1 = ledger::vault_balance(ledger1).await;
    if !api::is_controller(&caller) || cdk_rsx::dispatch::is_paused() {
        return None;
    }
    let after = root::read(|app| Ok(app.history().stats(0)?.expect("history").next_index));
    Some(VaultSample {
        ledger0,
        ledger1,
        vault0,
        vault1,
        start,
        finish: api::time(),
        before,
        after,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn require_both_sides_of_the_maintenance_fence() {
        for modes in 0..=u8::MAX {
            assert_eq!(can_restore(0, modes), modes <= 251);
            assert_eq!(can_restore(1, modes), modes <= 253);
            assert!(can_restore(2, modes));
        }
    }

    #[test]
    fn bounded_sweep_skips_non_dispatchable_legs_and_revisits_stale_work() {
        let user = Principal::from_slice(&[42, 1]);
        let blocked = Principal::from_slice(&[43, 1]);
        let mut d = Data::empty();
        d.epoch = 1;
        d.policy.roles[0] = AccessRule {
            principal: blocked,
            role: policy::DENY,
        };
        d.save_account(Account::empty(user));
        d.save_account(Account::empty(blocked));
        for slot in 0..=17 {
            let mut r = Row {
                user: u16::from(slot == 16),
                decision: WITHDRAWING,
                terms: Terms {
                    id: 1 + u64::from(slot),
                    route: WITHDRAW,
                    ..Default::default()
                },
                ..Default::default()
            };
            let (leg, state, assigned) = match slot {
                0 => (1, RESERVED, true),
                1 => (0, RESERVED, false),
                2 => (2, DISPUTED, false),
                3 => (2, FEE_HOLD, false),
                16 | 17 => (1, RESERVED, false),
                _ => (1, SENT, false),
            };
            r.legs[leg] = Payment {
                state,
                assigned,
                gross: 10,
                execution: 1,
                ..Default::default()
            };
            d.save_row(slot, r, d.accounts[r.user as usize]);
        }
        assert_eq!(d.payout_page(0, 18), (16, None));
        assert_eq!(d.payout_page(16, 18), (18, Some(17)));
        d.mode = 2;
        assert_eq!(d.payout_page(16, 18), (18, None));
        d.mode = 1;
        let outcome = decide(
            &d,
            &Action::Finish {
                slot: 0,
                leg: 1,
                execution: 1,
                now: 1,
                verdict: NO_SEND,
                block: 0,
            },
        )
        .unwrap();
        apply(&mut d, outcome);
        assert_eq!(d.payout_page(0, 1), (1, Some(0)));
        let admission = decide(
            &d,
            &Action::Assign {
                slot: 0,
                leg: 1,
                execution: 2,
            },
        )
        .unwrap();
        apply(&mut d, admission);
        assert_eq!(d.payout_page(0, 1), (1, None));
        assert_eq!(d.rows[&0].legs[1].epoch, d.epoch);
        assert_eq!(d.rows[&0].legs[1].execution, 2);
    }
}

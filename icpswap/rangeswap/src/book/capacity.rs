//! Preserve the V1 prefix and every protected exit. Extension decisions use a
//! new Rechain action, so replay can distinguish an ordinary withdrawal from
//! one that uses its owner's terminal allowance. No row or memo is recycled.
use super::*;
use cdk_rsx::api;

pub(crate) const MAX_ORDINARY: usize = 1_000_000;
const WITHDRAW_ROWS: usize = 2 * USERS * EXIT_TRIES as usize;
pub(super) const LEGACY_ROW_LIMIT: usize = MAX_ORDINARY + positions::SLOTS + WITHDRAW_ROWS;
pub(crate) const ROW_LIMIT: usize = MAX_ORDINARY + positions::LIVE_CAP + WITHDRAW_ROWS;
const OWNER_ROOM: u64 = positions::LIVE_CAP as u64 + 2 * EXIT_TRIES as u64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Admission {
    Ordinary,
    Legacy,
    Expanded,
}

impl Admission {
    pub(super) fn continued(self) -> bool {
        self != Self::Ordinary
    }
    fn cap(self) -> usize {
        match self {
            Self::Legacy => positions::SLOTS,
            Self::Expanded => positions::LIVE_CAP,
            Self::Ordinary => unreachable!("no extension limit on the prefix or terminal routes"),
        }
    }
    fn id_reserve(self) -> u64 {
        self.cap() as u64 + 2 * EXIT_TRIES as u64
    }
    fn reserve(self) -> u64 {
        BACKGROUND + self.cap() as u64 * ROW + WITHDRAW_ROWS as u64 * WITHDRAWAL
    }
}
// One assignment, dispatch and outcome per attempt, and a manual return.
// Stale assignments are charged separately against the policy epochs.
const LEG: u64 = 3 * MAX_FEE_REFUSALS as u64 + 1;
const ROW: u64 = 3 + 2 * LEG + 1; // admission, inbound, two payouts and a collection
const WITHDRAWAL: u64 = 1 + LEG;
const BACKGROUND: u64 =
    MAX_GENERATIONS * (2 * MAX_PAYMENT_TASKS as u64 + 1) + 2 * MAX_WORKER_TURNS as u64 + 1; // already realized protocol fees
const RESERVE: u64 = BACKGROUND
    + positions::LIVE_CAP as u64 * ROW
    + (2 * USERS as u64 * EXIT_TRIES as u64) * WITHDRAWAL;
pub(super) const PREFIX_BUDGET: u64 = GENERAL as u64 * ROW + RESERVE;
const _: () = assert!(PREFIX_BUDGET <= RECORD_LIMIT);
const _: () = assert!(ROW_LIMIT < 1 << 30); // monitor packs the leg in two low bits
const _: () = assert!(MAX_ORDINARY as u128 * 1_000_000_000_000 + 2996 < u64::MAX as u128);
const _: () = assert!(OWNER_ROOM <= (CAP - GENERAL) as u64);

impl Data {
    // At the cut before the last continued action all earlier non-terminal
    // rows can be charged their full cost again. From that cut only those
    // debts, the new action and the complete protected reserve are needed.
    // Recompute at every admission. Settlement may release slack.
    pub(super) fn remaining(&self, records: u64) -> u32 {
        self.remaining_for(records, Admission::Expanded)
    }

    fn remaining_for(&self, records: u64, kind: Admission) -> u32 {
        if (self.count as usize) < GENERAL {
            return GENERAL as u32 - self.count;
        }
        let slack = RECORD_LIMIT
            .saturating_sub(records)
            .saturating_sub(kind.reserve())
            .saturating_sub(self.pending.len() as u64 * ROW);
        (MAX_ORDINARY as u32)
            .saturating_sub(self.count)
            .min((slack / ROW) as u32)
    }

    pub(super) fn owner_room(&self, owner: Principal, records: u64) -> u32 {
        self.room_for(owner, records, Admission::Expanded)
    }

    fn room_for(&self, owner: Principal, records: u64, kind: Admission) -> u32 {
        if self.accounts.len() >= USERS && self.user(owner).is_none() {
            return 0;
        }
        let n = self.remaining_for(records, kind);
        if (self.count as usize) < GENERAL || n == 0 {
            return n;
        }
        if let Some(i) = self.user(owner) {
            let a = self.accounts[i];
            if a.exits != [0, 0] || a.high >= u64::MAX - kind.id_reserve() {
                return 0;
            }
        }
        n
    }

    pub(super) fn continuation(&self, owner: Principal, records: u64, id: u64) -> bool {
        self.permits_tag(owner, records, id, Admission::Expanded)
    }

    pub(super) fn permits_tag(
        &self,
        owner: Principal,
        records: u64,
        id: u64,
        kind: Admission,
    ) -> bool {
        self.count as usize >= GENERAL
            && kind.continued()
            && (kind != Admission::Legacy || !self.expanded)
            && id <= u64::MAX - kind.id_reserve()
            && self.room_for(owner, records, kind) != 0
    }

    pub(super) fn select(&self, original: Action, records: u64) -> Action {
        let (owner, terms, now, execution, command) = match original {
            Action::Admit {
                owner,
                terms,
                now,
                execution,
            } => (owner, terms, now, execution, None),
            Action::Liquidity {
                owner,
                terms,
                command,
                now,
            } => (owner, terms, now, 0, Some(command)),
            other => return other,
        };
        if !self.continuation(owner, records, terms.id) {
            return original;
        }
        Action::Expanded {
            owner,
            terms,
            now,
            execution,
            command,
            records,
        }
    }

    // Before the prefix fills, keep the exact historical ceiling. Afterwards
    // reserve one number per remaining close and per protected withdrawal.
    // A terminal action consumes one of those rights. Only terminal actions
    // can use the last numbers, including an automatic close by a worker.
    pub(super) fn id_room(&self, a: Account, kind: Admission) -> u64 {
        if (self.count as usize) < GENERAL {
            return (CAP - 1 - self.count as usize) as u64;
        }
        if kind.continued() {
            return kind.id_reserve();
        }
        let rights = 2 * EXIT_TRIES as u64 - u64::from(a.exits[0]) - u64::from(a.exits[1]);
        (rights + self.portfolio.owned_count(a.owner) as u64).saturating_sub(1)
    }

    pub(super) fn can_receive_position(&self, owner: Principal, kind: Admission) -> bool {
        self.user(owner).is_none_or(|i| {
            let a = self.accounts[i];
            a.exits == [0, 0] && a.high <= u64::MAX - kind.id_reserve()
        })
    }
}

impl<A: Access> View<'_, A> {
    pub fn request_room(&self, owner: Principal) -> Result<u64> {
        let d = self.memory.read()?;
        let account = d
            .user(owner)
            .map(|i| d.accounts[i])
            .unwrap_or_else(|| Account::empty(owner));
        Ok(d.id_room(account, Admission::Ordinary))
    }

    pub fn remaining(&self, owner: Principal, records: u64) -> Result<u32> {
        Ok(self.memory.read()?.owner_room(owner, records))
    }
}

#[cdk_rsx::dto]
pub struct AdmissionCapacity {
    pub admissions: u32,
    pub ordinary_remaining: u32,
    pub records: u64,
    pub record_limit: u64,
    pub extended: bool,
    pub pending: u16,
    pub exit_attempts0: u8,
    pub exit_attempts1: u8,
    pub max_ordinary: u32,
    pub owner_slots_full: bool,
    /// Storage admission only. Permissions and balances are checked separately.
    pub exit_only: bool,
}

#[cdk_rsx::query]
fn admission_capacity() -> AdmissionCapacity {
    let owner = api::msg_caller();
    crate::root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        let records = app.history().stats(0)?.expect("history").next_index;
        let account = d
            .user(owner)
            .map(|i| d.accounts[i])
            .unwrap_or_else(|| Account::empty(owner));
        let ordinary_remaining = d.owner_room(owner, records);
        Ok(AdmissionCapacity {
            admissions: d.count,
            ordinary_remaining,
            records,
            record_limit: RECORD_LIMIT,
            extended: d.count as usize >= GENERAL,
            pending: account.pending_funding,
            exit_attempts0: EXIT_TRIES - account.exits[0],
            exit_attempts1: EXIT_TRIES - account.exits[1],
            max_ordinary: MAX_ORDINARY as u32,
            owner_slots_full: d.accounts.len() >= USERS,
            exit_only: ordinary_remaining == 0,
        })
    })
}
// Keep the C10 admission and operator replies intact. This query makes
// the independent bound on concurrent locked orders visible to clients.
#[cdk_rsx::dto]
pub struct LiquidityCapacity {
    pub positions: u32,
    pub max_positions: u32,
    pub ticks: u32,
    pub max_ticks: u32,
    pub active_orders: u32,
    pub max_active_orders: u32,
    pub ordinary_remaining: u32,
}

#[cdk_rsx::query]
fn liquidity_capacity() -> LiquidityCapacity {
    let owner = api::msg_caller();
    crate::root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        let records = app.history().stats(0)?.expect("history").next_index;
        Ok(LiquidityCapacity {
            positions: d.portfolio.live_count() as u32,
            max_positions: positions::LIVE_CAP as u32,
            ticks: d.market.len() as u32,
            max_ticks: amm::TICK_CAP as u32,
            active_orders: d.portfolio.active_orders() as u32,
            max_active_orders: positions::SLOTS as u32,
            ordinary_remaining: d.owner_room(owner, records),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx_rechain::block;

    #[test]
    fn exact_chain_cut_and_row_cut() {
        let mut d = Data::empty();
        d.count = GENERAL as u32 - 1;
        assert_eq!(d.remaining(0), 1);
        d.count += 1;
        let edge = RECORD_LIMIT - RESERVE - ROW;
        assert_eq!(d.remaining(edge), 1);
        assert_eq!(d.remaining(edge + 1), 0);
        assert_eq!(d.remaining(u64::MAX), 0);
        d.count = MAX_ORDINARY as u32 - 1;
        assert_eq!(d.remaining(u64::from(d.count)), 1);
        d.count += 1;
        assert_eq!(d.remaining(u64::from(d.count)), 0);
        assert_eq!(LEG, 13);
        assert_eq!((ROW, WITHDRAWAL), (30, 14));
    }

    #[test]
    fn identity_record_header_fits_byte_budget() {
        // The pool uses the identity hook, with empty per-record policy.
        assert_eq!(
            PoolChain::CONTRACT,
            cdk_rsx_rechain::RecordContract::IDENTITY
        );
        let header = block::RecordHeader {
            format: block::RECORD_FORMAT,
            context: block::RecordContext {
                source: Principal::from_slice(&[255; 29]),
                genesis: [255; 32],
                chain: 0,
                index: u64::MAX,
                phash: Some([255; 32]),
                committed_at_ns: u64::MAX,
                contract: PoolChain::CONTRACT,
                blinding_epoch: u64::MAX,
            },
            read_policy: Vec::new(),
        };
        let overhead = block::encode_header(&header).unwrap().len() as u64 + 32;
        assert!(overhead <= 952);
        assert!((2048 + overhead) * RECORD_LIMIT <= 12_000_000_000);
    }
}

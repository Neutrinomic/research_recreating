//! Private settlement archive and independent sink acknowledgement state.
//! Terminal rows are immutable, so the two indexes retain only slots. Do
//! not give receipt delivery any authority to issue or settle a transfer.
use super::{Data, PENDING, PHYSICAL_ROWS, Row, amm, positions};
use crate::root;
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
pub(crate) use projection::Detail;

mod projection;
#[cfg(test)]
mod tests;

const LIMIT: u32 = 100;
// Leave room for complete 100-record echoes and keep decoding work bounded
// before the method validates the exact array length and each stored field.
const ACK_REQUEST: cdk_rsx::wire::Limits = cdk_rsx::wire::Limits {
    bytes: 96 * 1024,
    ..cdk_rsx::wire::DEFAULT_LIMITS
};
const _: () = assert!(PHYSICAL_ROWS < u32::MAX as usize);

#[repr(C)]
#[derive(NyxusData)]
pub(in crate::book) struct Queue {
    legacy_end: u32,
    legacy_total: u32,
    scanned: u32,
    indexed: u32,
    completed: u32,
    acknowledged: u32,
    by_sequence: Map<u32, u32>,
    pending: Map<u32, u32>,
    late: Map<u32, u8>,
    snapshots: projection::Snapshots,
}

impl Queue {
    /// All pre-cut settled rows own ordinals even before the first page
    /// is materialized. A late settlement must always sort after them.
    pub(super) fn new(legacy_end: u32, legacy_total: u32) -> Self {
        assert!(legacy_total <= legacy_end && legacy_end as usize <= PHYSICAL_ROWS);
        Self {
            legacy_end,
            legacy_total,
            scanned: 0,
            indexed: 0,
            completed: legacy_total,
            acknowledged: 0,
            by_sequence: Default::default(),
            pending: Default::default(),
            late: Default::default(),
            snapshots: Default::default(),
        }
    }

    fn visible(&self) -> u32 {
        if self.scanned == self.legacy_end {
            self.completed
        } else {
            self.indexed
        }
    }

    fn add(&mut self, sequence: u32, slot: u32) {
        assert!(sequence > 0 && sequence as usize <= PHYSICAL_ROWS);
        assert!(self.by_sequence.insert(sequence, slot).is_none());
        assert!(self.pending.insert(sequence, slot).is_none());
    }

    pub(super) fn capture_lp(
        &mut self,
        slot: u32,
        before: Option<positions::Position>,
        after: Option<positions::Position>,
        prior_fees: [u64; 2],
        fees: [u64; 2],
    ) {
        self.snapshots
            .capture_lp(slot, before, after, prior_fees, fees);
    }

    pub(super) fn observe(&mut self, slot: u32, old: &Row, row: &Row, market: &amm::Indexed) {
        if old.decision <= PENDING && row.decision > PENDING {
            self.snapshots.capture(slot, row, market);
        }
        if !old.settled() && row.settled() {
            if (self.scanned..self.legacy_end).contains(&slot) {
                assert!(self.late.insert(slot, 0).is_none());
            }
            self.completed += 1;
            self.add(self.completed, slot);
        }
    }
}

#[cdk_rsx::dto]
pub struct State {
    pub pool: Principal,
    pub creation: u64,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub legacy_end: u32,
    pub legacy_total: u32,
    pub scanned: u32,
    pub visible: u32,
    pub completed: u32,
    pub pending: u32,
    pub acknowledged: u32,
    pub paused: bool,
}

#[cdk_rsx::dto]
pub struct Checkpoint {
    pub height: u64,
    pub hash: Vec<u8>,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transaction {
    pub sequence: u32,
    pub transaction: u32,
    pub record: Detail,
}

#[cdk_rsx::dto]
pub struct Page {
    pub state: State,
    pub rows: Vec<Transaction>,
}

impl Data {
    /// The old book was converted completely during KEEP. Only this
    /// secondary view is populated lazily. Physical scan work is bounded
    /// even when all prior rows still have outstanding ledger calls.
    pub(super) fn index_transactions(&mut self, limit: u32) {
        let q = &mut self.transactions;
        let stop = (q.scanned + limit.min(LIMIT)).min(q.legacy_end);
        while q.scanned < stop {
            let slot = q.scanned;
            let row = &self.rows[&slot];
            assert_ne!(self.pending.contains_key(&slot), row.settled());
            if q.late.remove(&slot).is_some() {
                assert!(row.settled());
            } else if row.settled() {
                assert!(q.indexed < q.legacy_total);
                q.indexed += 1;
                q.add(q.indexed, slot);
            }
            q.scanned += 1;
        }
        if q.scanned == q.legacy_end {
            assert_eq!(q.indexed, q.legacy_total);
            assert!(q.late.is_empty());
        }
    }

    fn transaction_state(&self, pool: Principal, paused: bool) -> State {
        let q = &self.transactions;
        State {
            pool,
            creation: self.policy.activation.creation,
            ledger0: self.ledgers[0],
            ledger1: self.ledgers[1],
            legacy_end: q.legacy_end,
            legacy_total: q.legacy_total,
            scanned: q.scanned,
            visible: q.visible(),
            completed: q.completed,
            pending: q.completed - q.acknowledged,
            acknowledged: q.acknowledged,
            paused,
        }
    }

    pub(super) fn export_record(&self, sequence: u32) -> Option<Transaction> {
        let q = &self.transactions;
        if sequence == 0 || sequence > q.visible() {
            return None;
        }
        let slot = q.by_sequence[&sequence];
        let row = &self.rows[&slot];
        assert!(row.settled());
        let owner = self.accounts[row.user as usize].owner;
        Some(Transaction {
            sequence,
            transaction: slot + 1,
            record: q.snapshots.detail(slot, row, owner),
        })
    }

    fn transactions_page(&self, after: Option<u32>, limit: Option<u32>) -> Vec<Transaction> {
        let q = &self.transactions;
        let max = q.visible();
        if after.unwrap_or(0) >= max {
            return Vec::new();
        }
        let (index, start) = match after {
            Some(n) => (&q.by_sequence, n + 1),
            None => (&q.pending, 1),
        };
        index
            .range(start..=max)
            .take(limit.unwrap_or(LIMIT).min(LIMIT) as usize)
            .map(|(&sequence, _)| self.export_record(sequence).expect("visible sequence"))
            .collect()
    }

    /// Check the entire echo before changing the first pending flag. The
    /// index is independent of payment state and the public Reactor feed.
    fn acknowledge(
        &mut self,
        pool: Principal,
        origin: Principal,
        creation: u64,
        rows: &[Transaction],
    ) -> bool {
        if pool != origin
            || self.policy.activation.creation != creation
            || rows.len() > LIMIT as usize
            || !rows
                .iter()
                .all(|echo| self.export_record(echo.sequence).as_ref() == Some(echo))
        {
            return false;
        }
        let q = &mut self.transactions;
        for row in rows {
            if q.pending.remove(&row.sequence).is_some() {
                q.acknowledged += 1;
            }
        }
        true
    }
}

fn state(d: &Data) -> State {
    d.transaction_state(root::source(), cdk_rsx::dispatch::is_paused())
}

fn page(after: Option<u32>, limit: Option<u32>) -> Page {
    root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        Ok(Page {
            state: state(&d),
            rows: d.transactions_page(after, limit),
        })
    })
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn get_swap_record_state() -> State {
    root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        Ok(state(&d))
    })
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn transaction_checkpoint() -> Checkpoint {
    root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        Ok(Checkpoint {
            height: d.transactions_height,
            hash: d.transactions_hash.to_vec(),
        })
    })
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn get_pending_sync_data(limit: Option<u32>) -> Page {
    page(None, limit)
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn transaction_archive(after: u32, limit: Option<u32>) -> Page {
    page(Some(after), limit)
}

#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller)]
fn read_transactions(after: Option<u32>, limit: Option<u32>) -> Page {
    page(after, limit)
}

#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller)]
fn prepare_transaction_index(limit: u32) -> State {
    root::with(|app| {
        let book = app.book();
        let mut d = book.memory.write()?;
        if !cdk_rsx::dispatch::is_paused() {
            d.index_transactions(limit);
        }
        Ok(state(&d))
    })
}

#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller, request_limits=ACK_REQUEST)]
fn delete_synced_data(pool: Principal, creation: u64, records: Vec<Transaction>) -> bool {
    if cdk_rsx::dispatch::is_paused() || records.len() > LIMIT as usize {
        return false;
    }
    root::with(|app| {
        let book = app.book();
        let mut d = book.memory.write()?;
        Ok(d.acknowledge(root::source(), pool, creation, &records))
    })
}

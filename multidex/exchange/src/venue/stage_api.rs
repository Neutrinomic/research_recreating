//! Customer-keyed receipts for opt-in staged orders. Queries return the
//! committed status without driving a timer or inferring a refund from time.
use super::Mem;
use crate::{Action, root};
use cdk_rsx::{Principal, api};

#[cdk_rsx::update]
fn stage_fok(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    epoch: u64,
    deadline_ns: u64,
) -> u8 {
    crate::request(Action {
        asset,
        side,
        amount,
        price,
        index: epoch,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), 29, key)
    })
}

#[cdk_rsx::update]
fn stage_limit(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    epoch: u64,
    deadline_ns: u64,
) -> u8 {
    crate::request(Action {
        asset,
        side,
        amount,
        price,
        index: epoch,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), 33, key)
    })
}

#[cdk_rsx::update]
fn stage_stall_fok(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    epoch: u64,
    deadline_ns: u64,
) -> u8 {
    crate::request(Action {
        asset,
        side,
        amount,
        price,
        index: epoch,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), 34, key)
    })
}

#[cdk_rsx::update]
fn stage_stall_limit(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    epoch: u64,
    deadline_ns: u64,
) -> u8 {
    crate::request(Action {
        asset,
        side,
        amount,
        price,
        index: epoch,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), 35, key)
    })
}

#[cdk_rsx::update]
fn cancel_stage(key: u64) -> u8 {
    crate::request(Action::new(api::msg_caller(), 31, key))
}

/// Anyone may drive one bounded turn. Only the worker chooses eligible orders.
#[cdk_rsx::update]
fn settle_stages() -> u8 {
    root::with(|app| app.venue().service_stage(app.history(), api::time()))
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct StageReceipt {
    pub code: u8,
    pub asset: u8,
    pub side: u8,
    pub status: u8,
    pub source: u8,
    pub key: u64,
    pub sequence: u64,
    pub ordinal: u64,
    pub epoch: u64,
    pub created_ns: u64,
    pub deadline_ns: u64,
    pub final_ns: u64,
    pub order_id: u64,
    pub round: u64,
    pub dispatch_ns: u64,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub amount: u128,
    pub price: u128,
    pub reserved: u128,
    pub gross: u128,
    pub fee: u128,
    pub mark: u128,
}

impl From<&Mem::Stage> for StageReceipt {
    fn from(r: &Mem::Stage) -> Self {
        Self {
            code: 0,
            asset: r.asset,
            side: r.side,
            status: r.status,
            source: r.source,
            key: r.key,
            sequence: r.sequence,
            ordinal: r.ordinal,
            epoch: r.epoch,
            created_ns: r.created_ns,
            deadline_ns: r.deadline_ns,
            final_ns: r.final_ns,
            order_id: r.order_id,
            round: r.round,
            dispatch_ns: r.dispatch_ns,
            observed_ns: r.observed_ns,
            applied_ns: r.applied_ns,
            amount: r.amount,
            price: r.price,
            reserved: r.reserved,
            gross: r.gross,
            fee: r.fee,
            mark: r.mark,
        }
    }
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct StagePage {
    pub code: u8,
    pub revision: u64,
    pub now_ns: u64,
    pub next: u64,
    pub rows: Vec<StageReceipt>,
}

fn status(d: &Mem::Data, who: Principal, key: u64) -> StageReceipt {
    let code = match d.economy.seat(who) {
        Some(owner) => match d.stages.get(&(owner, key)) {
            Some(r) if r.owner == owner && r.key == key => return r.into(),
            Some(_) => 251,
            None => 8,
        },
        None => 8,
    };
    StageReceipt {
        code,
        ..Default::default()
    }
}

#[cdk_rsx::query]
fn stage_status(key: u64) -> StageReceipt {
    let who = api::msg_caller();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        Ok(status(&d, who, key))
    })
}

const PAGE: u8 = 32;

fn page(d: &Mem::Data, who: Principal, before: u64, limit: u8, now_ns: u64) -> StagePage {
    let mut out = StagePage {
        now_ns,
        ..Default::default()
    };
    if !(1..=PAGE).contains(&limit) {
        out.code = 5;
        return out;
    }
    let Some(owner) = d.economy.seat(who) else {
        return out;
    };
    out.revision = d.economy.revision;
    let total = d.stage_totals[usize::from(owner - 1)];
    let start = if before == 0 {
        total
    } else {
        total.min(before - 1)
    };
    let remaining = start.saturating_sub(u64::from(limit));
    out.rows.reserve((start - remaining) as usize);
    for ordinal in (remaining..start).rev().map(|n| n + 1) {
        let row = d.stage_keys.get(&(owner, ordinal)).and_then(|&key| {
            d.stages
                .get(&(owner, key))
                .filter(|r| r.owner == owner && r.key == key && r.ordinal == ordinal)
        });
        let Some(row) = row else {
            // Missing or mismatched bindings must never look like the end
            // of a complete account history or expose another customer's row.
            out.rows.clear();
            out.code = 251;
            return out;
        };
        out.rows.push(row.into());
    }
    if remaining != 0 {
        out.next = remaining + 1;
    }
    out
}

#[cdk_rsx::query]
fn stage_page(before: u64, limit: u8) -> StagePage {
    let who = api::msg_caller();
    let now = api::time();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        Ok(page(&d, who, before, limit, now))
    })
}

impl<A: cdk_rsx_store::Access> super::View<'_, A> {
    pub(crate) fn stage_row(&self, who: Principal, key: u64) -> super::Result<StageReceipt> {
        Ok(status(&*self.memory.read()?, who, key))
    }
    pub(crate) fn stage_rows(
        &self,
        who: Principal,
        before: u64,
        limit: u8,
        now: u64,
    ) -> super::Result<StagePage> {
        Ok(page(&*self.memory.read()?, who, before, limit, now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx::wire::{self, DEFAULT_LIMITS};
    use cdk_rsx_collections::nyxus::Map;

    fn customer(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }

    fn fixture() -> Box<Mem::Data> {
        let mut d = Box::new(Mem::Data {
            economy: Default::default(),
            hard_deadline: 0,
            replaced_key: [0; 128],
            archive: Mem::Archive::empty(0),
            direct: Map::new(),
            partial: Map::new(),
            stages: Map::new(),
            stage_keys: Map::new(),
            stage_totals: [0; 16],
            stage_head: 0,
            pending: [Mem::OpenStage::default(); 128],
            stage_count: 0,
            waiting_limits: 0,
            seals: Map::new(),
            seal_counts: [0; 16],
            pools: Map::new(),
            pool_ids: Map::new(),
            pool_keys: Map::new(),
            pool_counts: [0; 16],
            pool_closures: [0; 16],
            pool_head: 0,
            funded_pools: 0,
            pool_cash: 0,
            replacements: Map::new(),
            replacement_counts: [0; 27],
            stage_replacements: Map::new(),
            stage_replacement_counts: [0; 27],
            guard_revision: 0,
            guard_receipts: Map::new(),
        });
        d.economy.count = 2;
        d.economy.revision = 92;
        for owner in 1..=2 {
            d.economy.user_mut(owner).who = customer(owner);
            let total = if owner == 1 { 33 } else { 1 };
            d.stage_totals[usize::from(owner - 1)] = total;
            for ordinal in 1..=total {
                // Both customers use key 999. Key order opposes ordinal order.
                let key = 1000 - ordinal;
                d.stage_head += 1;
                d.stage_keys.insert((owner, ordinal), key);
                d.stages.insert(
                    (owner, key),
                    Mem::Stage {
                        owner,
                        key,
                        ordinal,
                        sequence: d.stage_head,
                        asset: owner,
                        status: 5,
                        reserved: u128::from(owner),
                        ..Default::default()
                    },
                );
            }
        }
        d
    }

    #[test]
    fn caller_owns_both_the_lookup_and_the_exclusive_ordinal_cursor() {
        let d = fixture();
        let a = customer(1);
        let b = customer(2);
        let guest = Principal::anonymous();
        assert_eq!(status(&d, a, 999).reserved, 1);
        assert_eq!(status(&d, b, 999).reserved, 2);
        assert_eq!(status(&d, b, 998).code, 8);
        assert_eq!(status(&d, guest, 999).code, 8);
        let empty = page(&d, guest, 0, PAGE, 101);
        assert!(empty.rows.is_empty());
        assert_eq!((empty.code, empty.next, empty.revision), (0, 0, 0));
        let first = page(&d, a, 0, PAGE, 101);
        assert_eq!(
            (first.code, first.now_ns, first.revision, first.next),
            (0, 101, 92, 2)
        );
        assert_eq!(first.rows.len(), 32);
        for (i, row) in first.rows.iter().enumerate() {
            assert_eq!(row.ordinal, 33 - i as u64);
            assert_eq!((row.key, row.asset, row.code), (1000 - row.ordinal, 1, 0));
        }
        let last = page(&d, a, first.next, PAGE, 102);
        assert_eq!(
            (last.rows.len(), last.next, last.rows[0].ordinal),
            (1, 0, 1)
        );
        assert!(page(&d, a, 1, 1, 102).rows.is_empty());
        let other = page(&d, b, u64::MAX, 1, 102);
        assert_eq!(
            (other.rows.len(), other.rows[0].asset, other.next),
            (1, 2, 0)
        );
        for limit in [0, PAGE + 1, u8::MAX] {
            assert_eq!(page(&d, a, 0, limit, 102).code, 5);
        }
    }

    #[test]
    fn broken_binding_discards_the_whole_page() {
        let mut d = fixture();
        d.stage_keys.insert((1, 32), 999);
        let broken = page(&d, customer(1), 0, PAGE, 101);
        assert_eq!((broken.code, broken.next, broken.rows.len()), (251, 0, 0));
        let wrong = d.stages[&(2, 999)];
        d.stages.insert((1, 999), wrong);
        let row = status(&d, customer(1), 999);
        assert_eq!((row.code, row.reserved), (251, 0));
    }

    #[test]
    fn full_width_stage_page_round_trips_within_default_wire_limits() {
        let max = Mem::Stage {
            owner: 1,
            asset: u8::MAX,
            side: u8::MAX,
            status: u8::MAX,
            source: u8::MAX,
            key: u64::MAX,
            sequence: u64::MAX,
            ordinal: u64::MAX,
            epoch: u64::MAX,
            created_ns: u64::MAX,
            deadline_ns: u64::MAX,
            final_ns: u64::MAX,
            order_id: u64::MAX,
            round: u64::MAX,
            dispatch_ns: u64::MAX,
            observed_ns: u64::MAX,
            applied_ns: u64::MAX,
            amount: u128::MAX,
            price: u128::MAX,
            reserved: u128::MAX,
            gross: u128::MAX,
            fee: u128::MAX,
            mark: u128::MAX,
        };
        let page = StagePage {
            code: 0,
            revision: u64::MAX,
            now_ns: u64::MAX,
            next: u64::MAX,
            rows: (0..PAGE).map(|_| StageReceipt::from(&max)).collect(),
        };
        let bytes = wire::with_encoded((page,), DEFAULT_LIMITS, <[u8]>::to_vec).unwrap();
        assert!(bytes.len() < DEFAULT_LIMITS.bytes);
        let (decoded,): (StagePage,) = wire::decode(&bytes, DEFAULT_LIMITS).unwrap();
        assert_eq!(decoded.rows.len(), PAGE as usize);
        let row = decoded.rows.last().unwrap();
        assert_eq!(
            (row.ordinal, row.reserved, row.mark),
            (u64::MAX, u128::MAX, u128::MAX)
        );
    }
}

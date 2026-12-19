//! Caller-only history in descending admission order. No retained cursor,
//! additional index, ledger reads or payment actions.
use super::*;
use crate::{
    Balance,
    owner_history::{self, OperationEntry},
    root,
};
use cdk_rsx::api;

#[cdk_rsx::dto]
pub struct OwnerItem {
    pub transaction: u32,
    pub operation: OperationEntry,
}

#[cdk_rsx::dto]
pub struct OwnerActivity {
    pub owner: Principal,
    pub pool: Principal,
    pub registry: Principal,
    pub creation: u64,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub records: u64,
    pub mode: u8,
    pub can_exit: bool,
    pub paused: bool,
    pub retired: bool,
    pub balances: Balance,
    pub pending_funding: u16,
    pub examined: u8,
    pub next: Vec<u64>,
    pub rows: Vec<OwnerItem>,
}

fn bounds(through: &[u64], limit: u8) -> Option<[u64; 3]> {
    if !(1..=32).contains(&limit) {
        return None;
    }
    match through {
        [] => Some([u64::MAX; 3]),
        &[a, b, c] => Some([a, b, c]),
        _ => None,
    }
}

#[derive(Default)]
struct Scan {
    examined: u8,
    next: Vec<u64>,
    rows: Vec<(u32, Row)>,
}

impl Data {
    fn owner_scan(&self, user: u16, caps: [u64; 3], limit: u8, pending_only: bool) -> Scan {
        // IDs grow within each lane, including automatic order exits. The
        // append-only slot gives their common order even for identical IDs.
        let bases = [
            index::key(user, 0),
            renewal::key(user, true, 0),
            renewal::key(user, false, 0),
        ];
        let mut lanes = std::array::from_fn::<_, 3, _>(|i| {
            let last = bases[i] | u128::from(caps[i]);
            self.requests.range(bases[i]..=last).rev().peekable()
        });
        let mut scan = Scan::default();
        for _ in 0..limit {
            let Some((slot, i)) = lanes
                .iter_mut()
                .enumerate()
                .filter_map(|(i, lane)| lane.peek().map(|&(_, slot)| (*slot, i)))
                .max()
            else {
                break;
            };
            lanes[i].next();
            scan.examined += 1;
            let row = self.rows[&slot];
            if !pending_only || !row.settled() {
                scan.rows.push((slot + 1, row));
            }
        }
        // Capture every remaining head, including lanes untouched by this
        // page. Zero seals an exhausted lane against later appends.
        let heads = lanes
            .each_mut()
            .map(|lane| lane.peek().map_or(0, |&(key, _)| *key as u64));
        if heads != [0; 3] {
            scan.next = heads.to_vec();
        }
        scan
    }
}

#[cdk_rsx::query]
fn owner_activity(through: Vec<u64>, limit: u8, pending_only: bool) -> Option<OwnerActivity> {
    let owner = api::msg_caller();
    if !policy::valid(owner) {
        return None;
    }
    let caps = bounds(&through, limit)?;
    let (mut page, rows) = root::read(|app| {
        let book = app.book();
        let balances = book.balances(owner)?;
        let records = app.history().stats(0)?.expect("pool history").next_index;
        let d = book.memory.read()?;
        if d.epoch == 0 {
            return Ok(None);
        }
        let (pending_funding, scan) = match d.owners.get(&owner).copied() {
            Some(user) => (
                d.accounts[usize::from(user)].pending_funding,
                d.owner_scan(user, caps, limit, pending_only),
            ),
            None => (0, Scan::default()),
        };
        Ok(Some((
            OwnerActivity {
                owner,
                pool: api::canister_self(),
                registry: d.policy.activation.registry,
                creation: d.policy.activation.creation,
                ledger0: d.ledgers[0],
                ledger1: d.ledgers[1],
                records,
                mode: d.mode,
                can_exit: d.permitted(owner, true),
                paused: cdk_rsx::dispatch::is_paused(),
                retired: d.policy.retired,
                balances,
                pending_funding,
                examined: scan.examined,
                next: scan.next,
                rows: Vec::new(),
            },
            scan.rows,
        )))
    })?;
    // Project uncertain workflow states only after releasing the book.
    page.rows = rows
        .into_iter()
        .map(|(transaction, row)| OwnerItem {
            transaction,
            operation: owner_history::entry(row),
        })
        .collect();
    Some(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn append(d: &mut Data, user: u16, lane: usize, id: u64, pending: bool) {
        let slot = d.count;
        let key = match lane {
            0 => index::key(user, id),
            _ => renewal::key(user, lane == 1, id),
        };
        let row = Row {
            terms: Terms {
                route: if lane == 0 { WITHDRAW } else { renewal::ROUTE },
                id,
                zero_for_one: lane != 2,
                ..Default::default()
            },
            user,
            decision: WITHDRAWING,
            ..Default::default()
        };
        let mut row = row;
        row.legs[1].state = if pending { FEE_HOLD } else { PAID };
        assert_eq!(d.requests.insert(key, slot), None);
        d.rows.insert(slot, row);
        d.count += 1;
    }

    #[test]
    fn bounded_merge_matches_reverse_slot_order_across_all_page_sizes() {
        let mut d = Data::empty();
        d.requests.insert(renewal::USED, u32::MAX);
        d.requests.insert(renewal::TOTAL, u32::MAX);
        let mut ids = [0; 3];
        for i in 0..103 {
            let lane = i % 3;
            ids[lane] += 1;
            append(&mut d, 1, lane, ids[lane], i % 11 == 0);
            append(&mut d, 0, 0, i as u64 + 1, true);
            append(&mut d, 2, 0, i as u64 + 1, true);
        }
        append(&mut d, 1, 0, u64::MAX, true);
        for pending in [false, true] {
            let expected: Vec<_> = (0..d.count)
                .rev()
                .filter_map(|s| {
                    let r = d.rows[&s];
                    (r.user == 1 && (!pending || !r.settled())).then_some((s + 1, r))
                })
                .collect();
            for limit in 1..=32 {
                let mut caps = bounds(&[], limit).unwrap();
                let mut got = Vec::new();
                let mut examined = 0;
                loop {
                    let page = d.owner_scan(1, caps, limit, pending);
                    got.extend(page.rows);
                    examined += usize::from(page.examined);
                    assert!(examined <= 104);
                    if page.next.is_empty() {
                        break;
                    }
                    assert_eq!(page.examined, limit);
                    let next = bounds(&page.next, limit).unwrap();
                    assert!(next != caps && (0..3).all(|i| next[i] <= caps[i]));
                    caps = next;
                }
                assert_eq!(examined, 104);
                assert_eq!(got, expected);
            }
        }
        assert_eq!(d.owner_scan(1, [0; 3], 32, false).examined, 0);
        assert_eq!(d.owner_scan(3, [u64::MAX; 3], 32, false).examined, 0);
    }

    #[test]
    fn sparse_page_seals_untouched_and_empty_lanes() {
        let mut d = Data::empty();
        append(&mut d, 0, 0, 1, true);
        append(&mut d, 0, 1, 1, true);
        append(&mut d, 0, 0, 42, false);
        let first = d.owner_scan(0, [u64::MAX; 3], 1, true);
        assert!(first.rows.is_empty());
        assert_eq!(first.next, [1, 1, 0]);
        append(&mut d, 0, 2, 1, true);
        append(&mut d, 0, 1, 2, true);
        append(&mut d, 0, 0, u64::MAX, true);
        let last = d.owner_scan(0, bounds(&first.next, 32).unwrap(), 32, true);
        assert_eq!(last.rows, vec![(2, d.rows[&1]), (1, d.rows[&0])]);
        assert!(last.next.is_empty());
        for malformed in [&[0][..], &[0, 0], &[0; 4]] {
            assert!(bounds(malformed, 1).is_none());
        }
        for limit in [0, 33, u8::MAX] {
            assert!(bounds(&[], limit).is_none());
        }
    }
}

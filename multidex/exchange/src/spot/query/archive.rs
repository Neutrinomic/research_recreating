//! Private views across compaction. Only permanent order and execution IDs
//! cross the query boundary. Both indexes start with the caller's seat.
use super::*;
use crate::venue::memory::current::{Archive, Closed, Print};
use std::ops::Bound::{Excluded, Included};

const ACCOUNT_ROWS: usize = 64;

pub(in crate::spot::query) fn closed(t: &Closed) -> MyOrder {
    MyOrder {
        asset: t.asset,
        order: Order {
            id: t.id,
            route_peer: t.route_peer,
            key: t.key,
            side: t.side,
            kind: t.kind,
            status: t.status,
            amount: t.amount,
            price: t.price,
            filled: t.filled,
            // A cancellation or expiry can leave an unfilled quantity,
            // but only tickets whose reservation was released retire.
            remaining: t.amount - t.filled,
            gross: t.gross,
            fee: t.fee,
            held: 0,
            created_ns: t.created_ns,
            deadline_ns: t.deadline_ns,
        },
    }
}

pub(super) fn statuses(
    d: &Data,
    h: &Archive,
    who: Principal,
    keys: &[u64],
    now: u64,
    due: u64,
) -> Vec<Option<MyOrder>> {
    let Some(owner) = d.seat(who) else {
        return vec![None; keys.len()];
    };
    let current: BTreeMap<_, _> = d
        .books
        .orders()
        .iter()
        .enumerate()
        .filter(|(_, t)| t.owner == owner)
        .map(|(i, t)| (t.key, (i, t)))
        .collect();
    keys.iter()
        .map(|&key| {
            if let Some(&(i, t)) = current.get(&key) {
                let mut order = order_row(i, t, effective_status(t, now, due));
                order.id = h.ids[i];
                Some(MyOrder {
                    asset: t.asset,
                    order,
                })
            } else {
                h.tickets.get(&(owner, key)).map(closed)
            }
        })
        .collect()
}

fn private_print(id: u64, p: &Print, owner: u8) -> MyFill {
    let (maker_fee, taker_fee, _, _) = fees(p.gross);
    let maker = owner == p.maker;
    let (key, side, fee) = if maker {
        (p.maker_key, p.maker_side, maker_fee)
    } else {
        // Fail closed on a broken secondary index, before reading a key.
        assert_eq!(owner, p.taker, "invalid fill owner index");
        (
            p.taker_key,
            if p.maker_side == BUY { SELL } else { BUY },
            taker_fee,
        )
    };
    MyFill {
        asset: p.asset,
        fill: Fill {
            id,
            key,
            side,
            maker,
            amount: p.amount,
            price: p.price,
            gross: p.gross,
            fee,
            at_ns: p.at_ns,
        },
    }
}

fn archived_fills(
    h: &Archive,
    owner: u8,
    after: u64,
    through: u64,
) -> impl Iterator<Item = MyFill> {
    // (after, after] is empty even for a cursor in the current book.
    let end = through.min(h.through).max(after);
    h.owned
        .range((Excluded((owner, after)), Included((owner, end))))
        .map(move |&(_, id)| private_print(id, &h.fills[&id], owner))
}

fn page<T>(mut rows: impl Iterator<Item = T>, limit: usize) -> (Vec<T>, bool) {
    let batch = rows.by_ref().take(limit).collect();
    (batch, rows.next().is_some())
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct MyFillPage {
    pub code: u8,
    pub high_water: u64,
    pub next_after: u64,
    pub has_more: bool,
    pub gap: bool,
    pub fills: Vec<MyFill>,
}

pub(super) fn fill_page(
    d: &Data,
    h: &Archive,
    who: Principal,
    after: u64,
    through: u64,
    limit: u16,
) -> MyFillPage {
    let latest = h
        .through
        .checked_add(u64::from(d.books.fills))
        .expect("fill IDs");
    let high_water = if through == 0 { latest } else { through };
    if after > high_water || high_water > latest {
        return MyFillPage {
            code: 2,
            ..Default::default()
        };
    }
    if !(1..=200).contains(&limit) {
        return MyFillPage {
            code: 5,
            ..Default::default()
        };
    }
    let mut result = MyFillPage {
        high_water,
        next_after: after,
        ..Default::default()
    };
    if let Some(owner) = d.seat(who) {
        let archived = archived_fills(h, owner, after, high_water);
        let current = owned_fills(d, owner, None).filter_map(|(asset, mut fill)| {
            fill.id += h.through;
            (after < fill.id && fill.id <= high_water).then_some(MyFill { asset, fill })
        });
        (result.fills, result.has_more) = page(archived.chain(current), usize::from(limit));
        if let Some(last) = result.fills.last() {
            result.next_after = last.fill.id;
        }
    }
    result
}

/// Start with (0, 0), continue with (next_after, high_water), then poll
/// (high_water, 0). Both cursors are public global execution positions.
/// Other owners' fills do not imply a gap. All prior fills are retained.
#[cdk_rsx::query]
fn my_fill_page(after: u64, through: u64, limit: u16) -> MyFillPage {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue()
            .inspect_archive(|d, h| fill_page(d, h, who, after, through, limit))
    })
}

#[cdk_rsx::dto]
pub struct AccountArchive {
    pub owner: Principal,
    pub revision: u64,
    pub code: u8,
    pub orders: Vec<MyOrder>,
    pub fills: Vec<MyFill>,
    pub has_more: bool,
}

fn archive_at(
    d: &Data,
    h: &Archive,
    who: Principal,
    revision: u64,
    after_order: u64,
    after_fill: u64,
) -> AccountArchive {
    let mut result = AccountArchive {
        owner: who,
        revision: 0,
        code: 2,
        orders: Vec::new(),
        fills: Vec::new(),
        has_more: false,
    };
    let Some(owner) = d.seat(who) else {
        return result;
    };
    result.revision = d.revision;
    if revision != d.revision {
        result.code = 10;
        return result;
    }
    if (after_order != 0 && !h.by_id.contains_key(&(owner, after_order)))
        || (after_fill != 0 && !h.owned.contains(&(owner, after_fill)))
    {
        return result;
    }
    let orders = h
        .by_id
        .range((Excluded((owner, after_order)), Included((owner, u64::MAX))))
        .map(|(_, &key)| closed(&h.tickets[&(owner, key)]));
    let fills = archived_fills(h, owner, after_fill, h.through);
    let (orders, more_orders) = page(orders, ACCOUNT_ROWS);
    let (fills, more_fills) = page(fills, ACCOUNT_ROWS);
    result.code = 0;
    result.orders = orders;
    result.fills = fills;
    result.has_more = more_orders || more_fills;
    result
}

/// Complete account_snapshot at its exact revision. Start both cursors
/// at zero. Advance each to its last returned ID, preserving the previous
/// cursor on an empty side. Restart the entire export on code 10.
#[cdk_rsx::query]
fn account_archive(revision: u64, after_order: u64, after_fill: u64) -> AccountArchive {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue()
            .inspect_archive(|d, h| archive_at(d, h, who, revision, after_order, after_fill))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn who(seat: u8) -> Principal {
        Principal::from_slice(&[seat, 1])
    }

    fn accounts() -> Box<Data> {
        let mut d = Box::new(Data::default());
        d.count = 3;
        d.revision = 700;
        for owner in 1..=3 {
            d.user_mut(owner).who = who(owner);
        }
        d
    }

    fn append(h: &mut Archive, taker: u8, key: u64) {
        h.through += 1;
        let id = h.through;
        h.fills.insert(
            id,
            Print {
                asset: 1,
                maker: 1,
                taker,
                maker_key: 93,
                taker_key: key,
                maker_side: SELL,
                amount: 4_000,
                gross: 4_000,
                price: 100 * PRICE,
                at_ns: SECOND,
            },
        );
        h.owned.insert((1, id));
        h.owned.insert((taker, id));
    }

    #[test]
    fn pinned_sparse_page_keeps_its_prefix_across_rollover_and_an_equal_time_append() {
        let mut d = accounts();
        let mut h = Archive::empty(0);
        append(&mut h, 2, 1);
        append(&mut h, 3, 4);
        append(&mut h, 2, 6);
        let first = fill_page(&d, &h, who(2), 0, 0, 1);
        assert_eq!(
            (
                first.code,
                first.high_water,
                first.next_after,
                first.has_more
            ),
            (0, 3, 1, true)
        );
        let buyer = &first.fills[0].fill;
        assert_eq!(
            (buyer.id, buyer.key, buyer.maker, buyer.side, buyer.fee),
            (1, 1, false, BUY, 4)
        );
        let sellers = fill_page(&d, &h, who(1), 0, 0, 200);
        let seller = &sellers.fills[0].fill;
        assert_eq!(
            (seller.id, seller.key, seller.maker, seller.side, seller.fee),
            (1, 93, true, SELL, 2)
        );
        d.books.count = 2;
        d.books.orders[0] = Ticket {
            owner: 1,
            key: 93,
            side: SELL,
            asset: 1,
            ..Ticket::default()
        };
        d.books.orders[1] = Ticket {
            owner: 2,
            key: 8,
            side: BUY,
            asset: 1,
            ..Ticket::default()
        };
        d.books.fills = 1;
        d.books.trades[0] = Execution {
            maker: 0,
            taker: 1,
            amount: 4_000,
            gross: 4_000,
            price: 100 * PRICE,
            at_ns: SECOND,
        };
        let pinned = fill_page(&d, &h, who(2), first.next_after, first.high_water, 1);
        assert_eq!(
            (pinned.fills[0].fill.key, pinned.next_after, pinned.has_more),
            (6, 3, false)
        );
        let both = fill_page(&d, &h, who(2), 2, 0, 2);
        assert_eq!(
            (both.high_water, both.has_more, both.gap),
            (4, false, false)
        );
        assert_eq!(
            both.fills
                .iter()
                .map(|r| (r.fill.id, r.fill.key))
                .collect::<Vec<_>>(),
            [(3, 6), (4, 8)]
        );
        let idle = fill_page(&d, &h, who(2), 4, 0, 1);
        assert!(idle.fills.is_empty() && idle.next_after == 4 && !idle.has_more);
        let guest = fill_page(&d, &h, Principal::anonymous(), 0, 0, 1);
        assert!(guest.fills.is_empty() && guest.high_water == 4 && !guest.has_more);
        for (after, through) in [(0, 5), (3, 1), (u64::MAX, 0)] {
            assert_eq!(fill_page(&d, &h, who(2), after, through, 1).code, 2);
        }
        for limit in [0, 201] {
            assert_eq!(fill_page(&d, &h, who(2), 0, 0, limit).code, 5);
        }
        d.books.fills = 0;
        append(&mut h, 2, 8);
        let rolled = fill_page(&d, &h, who(2), 2, 4, 2);
        assert_eq!(
            serde_json::to_value(&rolled).unwrap(),
            serde_json::to_value(&both).unwrap()
        );
    }

    #[test]
    fn archive_orders_by_global_id_and_validates_both_owner_cursors_before_either_read() {
        let mut d = accounts();
        let mut h = Archive::empty(0);
        for id in 1..=66 {
            let seat = if id == 2 { 3 } else { 2 };
            let key = 100 - id;
            h.by_id.insert((seat, id), key);
            h.tickets.insert(
                (seat, key),
                Closed {
                    id,
                    key,
                    parent: 0,
                    route_peer: 0,
                    asset: 1,
                    side: BUY,
                    kind: LIMIT,
                    status: CANCELLED,
                    amount: 5_000,
                    filled: 4_000,
                    price: 100 * PRICE,
                    gross: 4_000,
                    fee: 4,
                    created_ns: SECOND,
                    deadline_ns: 0,
                },
            );
            append(&mut h, seat, key);
        }
        // Same user key as the other seat's retired order.
        d.books.count = 1;
        h.ids[0] = 67;
        h.head = 67;
        d.books.orders[0] = Ticket {
            owner: 2,
            asset: 2,
            key: 98,
            status: RESTING,
            amount: 5,
            held: 5,
            ..Ticket::default()
        };
        let order = statuses(&d, &h, who(2), &[98, 99, 99, 999], SECOND, 2);
        let current = &order[0].as_ref().unwrap().order;
        assert_eq!((current.id, current.status, current.held), (67, EXPIRED, 5));
        let old = &order[1].as_ref().unwrap().order;
        assert_eq!((old.id, old.remaining, old.held), (1, 1_000, 0));
        assert_eq!(order[2].as_ref().unwrap().order.id, 1);
        assert!(order[3].is_none());
        let other = statuses(&d, &h, who(3), &[98, 99], SECOND, 0);
        assert_eq!(other[0].as_ref().unwrap().order.id, 2);
        assert!(other[1].is_none());

        let page = |a, b| archive_at(&d, &h, who(2), d.revision, a, b);
        let first = page(0, 0);
        assert_eq!(
            (
                first.code,
                first.orders.len(),
                first.fills.len(),
                first.has_more
            ),
            (0, 64, 64, true)
        );
        assert_eq!(
            (first.orders[63].order.id, first.fills[63].fill.id),
            (65, 65)
        );
        let tail = page(65, 66);
        assert_eq!(
            (tail.orders[0].order.id, tail.fills.len(), tail.has_more),
            (66, 0, false)
        );
        let tail = page(66, 65);
        assert_eq!(
            (tail.orders.len(), tail.fills[0].fill.id, tail.has_more),
            (0, 66, false)
        );
        for (a, b) in [(2, 0), (0, 2), (67, 1), (1, u64::MAX)] {
            let denied = page(a, b);
            assert!(denied.code == 2 && denied.orders.is_empty() && denied.fills.is_empty());
        }
        let stale = archive_at(&d, &h, who(2), d.revision - 1, 2, 2);
        assert_eq!((stale.code, stale.revision), (10, d.revision));
        assert!(stale.orders.is_empty() && stale.fills.is_empty() && !stale.has_more);
        let guest = archive_at(&d, &h, Principal::anonymous(), d.revision, 0, 0);
        assert_eq!((guest.code, guest.revision), (2, 0));
    }
}

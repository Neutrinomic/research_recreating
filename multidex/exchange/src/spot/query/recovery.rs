//! Resolve a missing ordinary placement acknowledgement. The query never
//! closes a key. The update cannot cancel, replace or resubmit an order.
use super::*;
use crate::{
    root,
    venue::{memory::current::Archive, seal_api::Decision},
};

#[cdk_rsx::dto]
pub struct Recovery {
    pub code: u8,
    pub state: u8,
    pub asset: u8,
    pub key: u64,
    pub side: u8,
    pub amount: u128,
    pub price: u128,
    pub kind: u8,
    pub deadline_ns: u64,
    pub revision: u64,
    pub order: Option<Order>,
}

fn terms(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    kind: u8,
    deadline_ns: u64,
) -> Action {
    Action {
        asset,
        side,
        amount,
        price,
        index: u64::from(kind),
        extra: deadline_ns,
        when: api::time(),
        ..Action::new(api::msg_caller(), 36, key)
    }
}

/// Use the same time-adjusted status and permanent ID as order_status.
/// A replacement's parent and a route's other leg distinguish their
/// authorizations even when the displayed order terms happen to match.
fn ordinary(
    d: &Data,
    h: &Archive,
    parents: &[u64; ORDERS],
    owner: u8,
    due: u64,
    a: &Action,
) -> Result<Option<Order>, u8> {
    let active = d.books.lookup(owner, a.key);
    let retired = h.tickets.get(&(owner, a.key));
    let (parent, asset, order) = match (active, retired) {
        (None, None) => return Ok(None),
        (Some(_), Some(_)) => return Err(251),
        (Some(i), None) => {
            let t = &d.books.orders[i];
            if t.filled > t.amount {
                return Err(251);
            }
            let mut row = order_row(i, t, effective_status(t, a.when, due));
            row.id = h.ids[i];
            (parents[i], t.asset, row)
        }
        (None, Some(t)) => {
            if t.filled > t.amount
                || t.status == RESTING
                || h.by_id.get(&(owner, t.id)) != Some(&a.key)
            {
                return Err(251);
            }
            (t.parent, t.asset, maker::archive::closed(t).order)
        }
    };
    if order.id == 0 || order.id > h.head || order.key != a.key || d.revision == 0 {
        return Err(251);
    }
    if parent != 0
        || order.route_peer != 0
        || (
            asset,
            order.side,
            order.amount,
            order.price,
            u64::from(order.kind),
            order.deadline_ns,
        ) != (a.asset, a.side, a.amount, a.price, a.index, a.extra)
    {
        return Err(10);
    }
    Ok(Some(order))
}

fn resolve(a: &Action, closing: bool) -> Recovery {
    let mut result = Recovery {
        code: 0,
        state: 0,
        asset: a.asset,
        key: a.key,
        side: a.side,
        amount: a.amount,
        price: a.price,
        kind: a.index as u8,
        deadline_ns: a.extra,
        revision: 0,
        order: None,
    };
    if !crate::allowed(a.who) {
        result.code = 1;
        return result;
    }
    let (revision, decision) = root::read(|app| {
        app.venue()
            .order_decision(a, closing, |d, h, parents, owner, due| {
                ordinary(d, h, parents, owner, due, a)
            })
    });
    result.revision = revision;
    match decision {
        Decision::Vacant => (),
        Decision::Refused(code) => result.code = code,
        Decision::Sealed => result.state = 1,
        Decision::Placed(order) => {
            result.state = 2;
            result.order = Some(order);
        }
    }
    result
}

#[cdk_rsx::query]
fn order_recovery(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    kind: u8,
    deadline_ns: u64,
) -> Recovery {
    let a = terms(asset, key, side, amount, price, kind, deadline_ns);
    resolve(&a, false)
}

#[cdk_rsx::update]
fn close_unused_order(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    kind: u8,
    deadline_ns: u64,
) -> Recovery {
    let a = terms(asset, key, side, amount, price, kind, deadline_ns);
    let mut before = resolve(&a, true);
    if before.code != 0 || before.state != 0 {
        return before;
    }
    // The lookup, Rechain dispatch and read-back are one synchronous IC
    // turn. A failed postcondition must roll back the entire turn.
    before.code = crate::request(a);
    if before.code != 0 {
        return before;
    }
    let receipt = resolve(&a, true);
    assert_eq!(
        (receipt.code, receipt.state),
        (0, 1),
        "missing committed seal"
    );
    receipt
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx::wire::{self, DEFAULT_LIMITS};

    #[test]
    fn ordinary_recovery_preserves_expiring_and_retired_terms_and_rejects_other_origins() {
        let mut d = Box::<Data>::default();
        d.count = 1;
        d.revision = 8;
        let who = Principal::from_slice(&[42, 1]);
        d.user_mut(1).who = who;
        let a = Action {
            asset: 1,
            side: BUY,
            amount: 100_000_000,
            price: 1_000_000_000,
            index: u64::from(LIMIT),
            extra: 99,
            when: 98,
            ..Action::new(who, 36, u64::MAX)
        };
        let mut h = Archive::empty(1);
        let mut parents = [0; ORDERS];
        let held = 10_010_000;
        d.user_mut(1).held[0] = held;
        d.books.count = 1;
        d.books.orders[0] = Ticket {
            owner: 1,
            key: a.key,
            asset: a.asset,
            side: a.side,
            kind: LIMIT,
            status: RESTING,
            created_ns: 5,
            deadline_ns: a.extra,
            amount: a.amount,
            price: a.price,
            held,
            ..Ticket::default()
        };
        for (now, mask, expected) in [(98, 0, RESTING), (98, 1, EXPIRED), (99, 0, EXPIRED)] {
            let row = ordinary(&d, &h, &parents, 1, mask, &Action { when: now, ..a })
                .unwrap()
                .unwrap();
            assert_eq!((row.id, row.status, row.held), (1, expected, held));
        }
        assert!(ordinary(&d, &h, &parents, 2, 0, &a).unwrap().is_none());
        assert_eq!(d.books.orders[0].status, RESTING);
        parents[0] = 77;
        assert!(matches!(ordinary(&d, &h, &parents, 1, 0, &a), Err(10)));
        parents[0] = 0;
        d.books.orders[0].route_peer = 71;
        assert!(matches!(ordinary(&d, &h, &parents, 1, 0, &a), Err(10)));
        d.books.orders[0].route_peer = 0;
        close(&mut d, 0, EXPIRED).unwrap();
        h.retire(&d, &mut parents);
        let d = d.packed();
        let retired = |h: &Archive, a: &Action| ordinary(&d, h, &parents, 1, 0, a);
        let row = retired(&h, &a).unwrap().unwrap();
        assert_eq!((row.id, row.status, row.held), (1, EXPIRED, 0));
        for changed in [
            Action { asset: 2, ..a },
            Action { side: SELL, ..a },
            Action {
                amount: a.amount + 1,
                ..a
            },
            Action {
                price: a.price - 1,
                ..a
            },
            Action {
                index: u64::from(POST),
                ..a
            },
            Action { extra: 10, ..a },
        ] {
            assert!(matches!(retired(&h, &changed), Err(10)));
        }
        let key = (1, a.key);
        let mut old = h.tickets[&key];
        old.parent = 77;
        h.tickets.insert(key, old);
        assert!(matches!(retired(&h, &a), Err(10)));
        old.parent = 0;
        old.route_peer = 71;
        h.tickets.insert(key, old);
        assert!(matches!(retired(&h, &a), Err(10)));
        h.by_id.insert((1, old.id), 31);
        assert!(matches!(retired(&h, &a), Err(251)));
    }

    #[test]
    fn full_width_recovery_request_and_order_receipt_round_trip() {
        let (b, n, q) = (u8::MAX, u64::MAX, u128::MAX);
        let args = (b, n, b, q, q, b, n);
        let bytes = wire::with_encoded(args, DEFAULT_LIMITS, <[u8]>::to_vec).unwrap();
        let request: (u8, u64, u8, u128, u128, u8, u64) =
            wire::decode(&bytes, DEFAULT_LIMITS).unwrap();
        assert_eq!(args, request);
        let response = Recovery {
            code: 0,
            state: 2,
            asset: b,
            key: n,
            side: b,
            amount: q,
            price: q,
            kind: b,
            deadline_ns: n,
            revision: n,
            order: Some(Order {
                id: n,
                route_peer: n,
                key: n,
                side: b,
                kind: b,
                status: b,
                amount: q,
                price: q,
                filled: q,
                remaining: q,
                gross: q,
                fee: q,
                held: q,
                created_ns: n,
                deadline_ns: n,
            }),
        };
        let bytes = wire::with_encoded((response,), DEFAULT_LIMITS, <[u8]>::to_vec).unwrap();
        assert!(bytes.len() < DEFAULT_LIMITS.bytes / 2);
        let (row,): (Recovery,) = wire::decode(&bytes, DEFAULT_LIMITS).unwrap();
        let order = row.order.unwrap();
        assert_eq!(
            (row.state, row.revision, row.key, order.id, order.held),
            (2, n, n, n, q)
        );
    }
}

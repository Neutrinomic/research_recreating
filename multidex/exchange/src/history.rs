//! The action log stays internal. User queries expose caller-scoped projections.
use crate::{
    Action,
    evidence::PAGE,
    state::{ASSETS, Data, MAX_PENDING, MOVES},
};
use cdk_rsx_rechain::{Chain, ChainConfig, Limits, RecordContract};

pub(crate) const MAX_RECORDS: u64 = 65_536;
pub(crate) const RECOVERY_RESERVE: u64 = 1_024;
const ORDER_CANCELS: u64 = 128;
const SCAN_PAGES: u64 = 64;

// At the ordinary cutoff, even a full book and eight dispatched sends
// owe at most 2 * 128 + 5 + 128 + 8 * (1 + 64) + 16 = 925 records,
// including one disarm or empty firing per lease. No new order, lease
// or controller repair can enter the tail. Each existing order can close
// once and each asset can latch one emergency freeze before repair.
// A waiting limit may need two records in its shared slot, one for release
// and one for eventual closure. Other book and FOK slots need at most one.
const _: () = assert!(
    2 * ORDER_CANCELS
        + ASSETS as u64
        + MOVES as u64
        + MAX_PENDING as u64 * (1 + SCAN_PAGES)
        + crate::state::SEATS as u64
        <= RECOVERY_RESERVE
);

fn reserved(d: &Data) -> u64 {
    let mut due = ORDER_CANCELS + ASSETS as u64;
    for t in &d.transfers[..d.moves as usize] {
        // A prepared ticket can cancel or post. A send still needs a
        // terminal decision even after an uncertain callback is recorded.
        due += u64::from(matches!(t.status, 1..=3));
        due += u64::from(t.status == 2);
        if matches!(t.status, 2 | 3) {
            // While unresolved, block is the next unread history index.
            due += SCAN_PAGES.saturating_sub(t.block / PAGE);
        }
    }
    due
}

/// The reducer validates the exact owner, status, attempt and cursor.
/// A replay or refusal never consumes an entry. This gate only budgets
/// actions that could commit. Ordinary traffic avoids the transfer scan.
#[cfg(test)]
fn can_append(local_records: u64, d: &Data, a: &Action) -> bool {
    admit(local_records, d, a, 0, 0)
}

pub(crate) fn admit(
    local_records: u64,
    d: &Data,
    a: &Action,
    armed: u64,
    waiting_limits: u8,
) -> bool {
    let remaining = MAX_RECORDS.saturating_sub(local_records);
    if remaining > RECOVERY_RESERVE {
        return true;
    }
    if remaining == 0 {
        return false;
    }
    let protected = || reserved(d) + armed + u64::from(waiting_limits);
    match a.op {
        // Prepare, initial send, callback, protected pages and final decision.
        4 => remaining >= protected() + 4 + SCAN_PAGES,
        // A retry already owns its final record and scan budget. Both
        // attempts must pay for dispatch and reserve a fresh callback.
        5 => {
            let retry = d
                .transfer(a.who, a.key)
                .is_some_and(|i| d.transfers[i].status == 3);
            remaining >= protected() + 2 + if retry { 0 } else { SCAN_PAGES }
        }
        // Covers op 7/8 with a deficit flag in the very same record.
        // Every sweep closes an order or consumes an armed lease. Neither
        // can be created in this tail. Disarm also consumes its own slot.
        6..=8 | 11 | 15 | 17 | 19 | 21 | 24 | 26 | 30..=32 => true,
        23 => a.side == 0,
        // The last page uses the terminal decision (6 or 21). Longer
        // histories can only consume surplus beyond everyone's budget.
        20 => a.index / PAGE < SCAN_PAGES || remaining > protected(),
        _ => false,
    }
}

pub(crate) struct VenueLog;

impl Chain for VenueLog {
    const ID: u8 = 0;
    type Action = crate::Action;
    // The SDK identity hook records block::encode(action) without a transform.
    const CONTRACT: RecordContract = RecordContract {
        schema_id: *b"exchange/custody1/action-wire/v1",
        ..RecordContract::IDENTITY
    };
}

pub(crate) fn config(source: cdk_rsx::Principal) -> [ChainConfig<'static>; 1] {
    [ChainConfig::of::<VenueLog>(
        "venue",
        "Custody and trading decisions in commit order",
        Limits {
            record: true,
            max_payload_bytes: 4096,
            max_local_records: MAX_RECORDS,
            max_local_bytes: 320 * 1024 * 1024,
        },
    )
    .with_domain(source, *b"exchange/custody1/action-log/v01")]
}

#[cfg(not(target_family = "wasm"))]
mod descriptor {
    use crate::Action;
    use cdk_rsx::{
        interface::{PayloadType, inventory},
        wire::WireType,
    };

    const PACKAGE: &str = concat!(
        env!("CARGO_PKG_NAME"),
        "@",
        env!("CARGO_PKG_VERSION"),
        ":",
        env!("CARGO_MANIFEST_DIR")
    );

    inventory::submit! {
        PayloadType { package: PACKAGE, name: "Action", schema: Action::wire_type }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        engine,
        state::{PRICE, SECOND},
    };
    use cdk_rsx::Principal;

    fn fixture() -> Box<Data> {
        let mut d = Box::new(Data::default());
        d.count = 1;
        d.user_mut(1).who = Principal::from_slice(&[42, 1]);
        d.user_mut(1).free[0] = 1_000_000;
        d.ledger[0] = Principal::from_slice(&[7, 1]);
        d.ledger[1] = Principal::from_slice(&[8, 1]);
        d
    }
    fn action(op: u8) -> Action {
        Action {
            amount: 10_000,
            when: SECOND,
            extra: 61 * SECOND,
            ..Action::new(Principal::from_slice(&[42, 1]), op, 9)
        }
    }
    fn admits(left: u64, d: &Data, a: Action) -> bool {
        can_append(MAX_RECORDS - left, d, &a)
    }
    fn commit(left: &mut u64, d: &mut Box<Data>, a: Action) {
        assert!(admits(*left, d, a), "op {} at {}", a.op, left);
        *d = engine::decide(d, &a).expect("admitted by reducer");
        *left -= 1;
    }

    #[test]
    fn waiting_limits_keep_two_decisions_across_all_tail_admissions() {
        let mut d = fixture();
        d.moves = MOVES as u16;
        for (i, t) in d.transfers.iter_mut().enumerate() {
            t.status = if i < MAX_PENDING { 2 } else { 1 };
        }
        let more = Action {
            index: SCAN_PAGES * PAGE,
            ..action(20)
        };
        let fits = |left, a, n| admit(MAX_RECORDS - left, &d, &a, 16, n);
        for n in 0..=128u8 {
            let needed = 797 + u64::from(n);
            for (a, extra) in [(more, 1), (action(4), 68), (action(5), 66)] {
                assert!(!fits(needed + extra - 1, a, n));
                assert!(fits(needed + extra, a, n));
            }
            assert!(!fits(1024, action(33), n));
        }
        // Tight model schedule. Two public slots plus 126 waiting limits.
        assert!(!fits(923, more, 126));
        assert!(fits(923, action(30), 126));
        assert!(!fits(922, more, 125));
        assert!(fits(922, action(31), 125));
        assert!(!fits(921, more, 125));
        assert!(fits(1, action(31), 1));
        assert!(!fits(0, action(31), 0));
        d.transfers[0].owner = 1;
        d.transfers[0].key = action(5).key;
        d.transfers[0].status = 3;
        assert_eq!(reserved(&d), 780);
        for n in 0..=128u8 {
            let left = 796 + u64::from(n) + 2;
            assert!(admit(MAX_RECORDS - left, &d, &action(5), 16, n));
            assert!(!admit(MAX_RECORDS - left + 1, &d, &action(5), 16, n));
        }
    }

    #[test]
    fn ordinary_cutoff_keeps_controller_repair_and_new_orders_out() {
        let mut d = fixture();
        d.moves = MOVES as u16;
        for (i, t) in d.transfers.iter_mut().enumerate() {
            t.status = if i < MAX_PENDING { 2 } else { 1 };
        }
        assert_eq!(reserved(&d), 781);
        for op in 1..=22 {
            assert!(admits(1025, &d, action(op)));
            assert_eq!(
                admits(1024, &d, action(op)),
                matches!(op, 4..=8 | 11 | 15 | 17 | 19..=21)
            );
            assert!(!admits(0, &d, action(op)));
        }
        // The extra outcome remains due even if recovery has started.
        d.transfers[0].block = PAGE * SCAN_PAGES;
        assert_eq!(reserved(&d), 717);
        d.transfers[0].status = 3;
        assert_eq!(reserved(&d), 716);
    }

    #[test]
    fn prepare_cannot_take_the_last_cancellation_or_dispatch() {
        let mut d = fixture();
        for left in [130, 200] {
            assert!(!admits(left, &d, action(4)));
        }
        let mut left = 201;
        commit(&mut left, &mut d, action(4));
        assert_eq!(d.user(1).locked[0], 11_000);
        assert!(admits(left, &d, action(5)));
        assert!(!admits(left - 1, &d, action(5)));
        // A legacy lock at the old 129-record cutoff can still cancel.
        left = 129;
        commit(&mut left, &mut d, action(15));
        assert_eq!(d.user(1).free[0], 1_000_000);
        assert_eq!(d.user(1).locked[0], 0);
        for op in [6, 7, 8, 11, 15, 17, 19, 21] {
            assert!(admits(1, &d, action(op)));
        }
    }

    #[test]
    fn each_dispatch_protects_its_own_deficit_reply() {
        for retry in [false, true] {
            let mut d = fixture();
            let mut left = if retry { 203 } else { 201 };
            commit(&mut left, &mut d, action(4));
            commit(&mut left, &mut d, action(5));
            if retry {
                commit(
                    &mut left,
                    &mut d,
                    Action {
                        side: 1,
                        ..action(8)
                    },
                );
                assert!(!admits(left - 1, &d, action(5)));
                commit(&mut left, &mut d, action(5));
            }
            assert_eq!(left, reserved(&d));
            let (op, side) = if retry { (8, 2) } else { (7, 1) };
            commit(
                &mut left,
                &mut d,
                Action {
                    side,
                    price: 1,
                    ..action(op)
                },
            );
            assert_eq!(d.transfers[0].status, if retry { 3 } else { 5 });
            assert_eq!(d.user(1).locked[0], if retry { 11_000 } else { 0 });
            assert!(left >= reserved(&d));
        }
    }

    #[test]
    fn first_64_pages_are_protected_and_excess_cannot_consume_the_final_record() {
        let mut d = fixture();
        let mut left = 202;
        for op in [4, 5] {
            commit(&mut left, &mut d, action(op));
        }
        let t = d.transfers[0];
        let tip = 66 * PAGE;
        let page = |index, op| Action {
            side: 1,
            index,
            extra: tip,
            price: (index + PAGE).into(),
            target_price: t.fee,
            target_amount: t.created.into(),
            peer: t.destination,
            when: 90_000 * SECOND,
            ..action(op)
        };
        for i in 0..64 {
            assert_eq!(left, reserved(&d) + 1);
            assert!(admits(left - 1, &d, page(i * PAGE, 20)));
            commit(&mut left, &mut d, page(i * PAGE, 20));
        }
        let extra = page(64 * PAGE, 20);
        assert!(!admits(left - 1, &d, extra));
        // One surplus record permits exactly one additional nonfinal page.
        commit(&mut left, &mut d, extra);
        // A late ambiguous reply still leaves the proven-absence decision.
        commit(
            &mut left,
            &mut d,
            Action {
                side: 1,
                ..action(8)
            },
        );
        commit(&mut left, &mut d, page(65 * PAGE, 21));
        assert_eq!(left, ORDER_CANCELS + ASSETS as u64);
        assert_eq!(d.user(1).locked[0], 0);
        assert_eq!(d.transfers[0].status, 7);
    }

    #[test]
    fn cancellation_budget_covers_every_resting_order() {
        let mut d = fixture();
        d.user_mut(1).free[1] = 100_000_000 * u128::from(ORDER_CANCELS + 1);
        let ask = |key| Action {
            asset: 1,
            side: 1,
            amount: 100_000_000,
            price: 100 * PRICE,
            key,
            ..action(10)
        };
        let mut left = 1024 + ORDER_CANCELS;
        for key in 1..=ORDER_CANCELS {
            commit(&mut left, &mut d, ask(key));
        }
        assert_eq!(engine::decide(&d, &ask(ORDER_CANCELS + 1)).err(), Some(7));
        left = ORDER_CANCELS + ASSETS as u64;
        for key in 1..=ORDER_CANCELS {
            commit(&mut left, &mut d, Action { key, ..action(11) });
        }
        assert_eq!(left, ASSETS as u64);
        assert_eq!(d.user(1).held[1], 0);
    }
}

#[test]
fn a_live_lease_reserves_its_exit_even_without_any_resting_orders() {
    let d = Box::<Data>::default();
    let mut a = Action::new(cdk_rsx::Principal::from_slice(&[50, 1]), 4, 1);
    let left = reserved(&d) + 4 + SCAN_PAGES;
    assert!(admit(MAX_RECORDS - left, &d, &a, 0, 0));
    assert!(!admit(MAX_RECORDS - left, &d, &a, 1, 0));
    assert!(admit(MAX_RECORDS - left - 16, &d, &a, 16, 0));
    a.op = 23;
    assert!(admit(MAX_RECORDS - 1, &d, &a, 1, 0));
    a.side = 1;
    assert!(!admit(MAX_RECORDS - RECOVERY_RESERVE, &d, &a, 0, 0));
    a.op = 24;
    assert!(admit(MAX_RECORDS - 1, &d, &a, 1, 0));
}

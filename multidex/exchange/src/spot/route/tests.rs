use super::*;
use crate::engine::decide;

const SOL: u128 = 1_000_000_000;
const ICP: u128 = 100_000_000;
const USD: u128 = 1_000_000;
fn who(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn fresh() -> Box<Data> {
    let mut d = Box::<Data>::default();
    d.count = 3;
    for n in 1..=3 {
        d.user_mut(n).who = who(n);
    }
    for s in 0..ASSETS {
        d.ledger[s] = who(100 + s as u8);
        d.mint[s] = who(150 + s as u8);
    }
    d.user_mut(1).free[4] = 2 * SOL;
    d.user_mut(1).free[0] = 5 * USD;
    d.user_mut(1).locked[0] = 20 * USD;
    d.user_mut(2).free[0] = 250 * USD;
    d.user_mut(3).free[3] = 2 * ICP;
    d
}
fn action() -> Action {
    Action {
        asset: 4,
        side: 3,
        index: 42,
        amount: 2 * SOL,
        price: 100 * PRICE,
        target_amount: 2 * ICP,
        target_price: 105 * PRICE,
        when: 3 * SECOND,
        extra: 4 * SECOND,
        ..Action::new(who(1), 18, 41)
    }
}
fn post(id: u8, key: u64, amount: u128, price: u128) -> Action {
    let (asset, side) = if id == 2 { (4, BUY) } else { (3, SELL) };
    Action {
        asset,
        side,
        amount,
        price,
        when: SECOND,
        ..Action::new(who(id), 10, key)
    }
}
fn take(d: &mut Box<Data>, a: Action) {
    *d = decide(d, &a).unwrap()
}
fn total(d: &Data) -> [u128; ASSETS] {
    std::array::from_fn(|s| {
        d.users
            .iter()
            .map(|u| u.free[s] + u.held[s] + u.locked[s])
            .sum::<u128>()
            + d.vault[s]
            + d.treasury[s]
    })
}
fn setup(ask: u128) -> Box<Data> {
    let mut d = fresh();
    take(&mut d, post(2, 1, 2 * SOL, 1001 * PRICE / 10));
    take(&mut d, post(3, 2, 2 * ICP, ask));
    d
}

#[test]
fn t08_may_spend_only_net_proceeds_and_replay_stays_killed() {
    let mut d = setup(100 * PRICE);
    let before = total(&d);
    let a = action();
    take(&mut d, a);
    assert_eq!(total(&d), before);
    assert_eq!(d.books.fills, 0);
    for t in &d.books.orders()[2..] {
        assert_eq!((t.status, t.gross, t.fee, t.filled), (KILLED, 0, 0, 0));
    }
    assert_eq!(d.user(1).free[4], 2 * SOL);
    take(
        &mut d,
        Action {
            when: 3 * SECOND,
            ..Action::new(who(3), 11, 2)
        },
    );
    take(&mut d, post(3, 3, 2 * ICP, 999 * PRICE / 10));
    assert_eq!(decide(&d, &a).err(), Some(REPLAY));
    assert_eq!(
        decide(
            &d,
            &Action {
                target_amount: ICP,
                ..a
            }
        )
        .err(),
        Some(10)
    );
    assert_eq!(decide(&d, &Action { index: 43, ..a }).err(), Some(10));
    assert_eq!(decide(&d, &Action { key: 43, ..a }).err(), Some(10));
    assert_eq!(
        decide(
            &d,
            &Action {
                side: SELL,
                op: 13,
                ..a
            }
        )
        .err(),
        Some(10)
    );
    take(
        &mut d,
        Action {
            key: 43,
            index: 44,
            ..a
        },
    );
    assert_eq!(total(&d), before);
    assert_eq!(d.books.fills, 2);
    assert_eq!(d.user(1).free, [5 * USD, 0, 0, 2 * ICP, 0]);
    assert_eq!(d.user(1).locked[0], 20 * USD);
    assert_eq!((d.vault[0], d.treasury[0]), (300_000, 300_000));
}

#[test]
fn only_fresh_funded_distinct_makers_can_clear_at_price_time_priority() {
    let mut d = fresh();
    take(&mut d, post(2, 1, SOL, 100 * PRICE));
    take(&mut d, post(2, 2, SOL, 101 * PRICE));
    take(&mut d, post(3, 1, ICP, 99 * PRICE));
    take(&mut d, post(3, 2, ICP, 99 * PRICE));
    let before = total(&d);
    take(&mut d, action());
    assert_eq!(total(&d), before);
    assert_eq!(d.books.fills, 4);
    assert_eq!(
        d.books.trades[..4]
            .iter()
            .map(|e| e.maker)
            .collect::<Vec<_>>(),
        [1, 0, 2, 3]
    );
    assert_eq!(d.user(1).free[0], 5 * USD + 2_601_000);
    assert_eq!(d.books.orders[4].route_peer, 42);
    assert_eq!(d.books.orders[5].route_peer, 41);
    d.paused = true;
    assert_eq!(
        decide(
            &d,
            &Action {
                when: 10 * SECOND,
                ..action()
            }
        )
        .err(),
        Some(REPLAY)
    );
}

#[test]
fn partial_expired_and_self_owned_legs_preserve_live_reservations() {
    for case in 0..3 {
        let mut d = fresh();
        take(&mut d, post(2, 1, 2 * SOL, 101 * PRICE));
        if case == 0 {
            take(&mut d, post(3, 2, ICP, 99 * PRICE));
        }
        if case == 1 {
            take(
                &mut d,
                Action {
                    extra: 3 * SECOND,
                    ..post(3, 2, 2 * ICP, 99 * PRICE)
                },
            );
        }
        if case == 2 {
            d.user_mut(1).free[3] = 2 * ICP;
            take(&mut d, post(1, 2, 2 * ICP, 99 * PRICE));
        }
        let mut expected = d.users;
        if case == 1 {
            // The expired ask is not liquidity. Only its existing claim
            // changes class, from reserved ICP back to the maker's free ICP.
            expected[2].held[3] = 0;
            expected[2].free[3] = 2 * ICP;
        }
        take(&mut d, action());
        assert_eq!(d.books.fills, 0);
        assert!(d.users == expected);
        if case == 1 {
            assert_eq!(d.books.orders[1].status, EXPIRED);
        }
    }
}

#[test]
fn invalid_terms_capacity_and_expiry_are_preflight_only() {
    let mut d = fresh();
    let a = action();
    for (act, code) in [
        (Action { index: a.key, ..a }, 5),
        (Action { side: a.asset, ..a }, 2),
        (Action { extra: a.when, ..a }, 12),
        (Action { extra: 0, ..a }, 12),
        (
            Action {
                target_amount: 0,
                ..a
            },
            5,
        ),
        (
            Action {
                amount: 3 * SOL,
                ..a
            },
            6,
        ),
    ] {
        assert_eq!(decide(&d, &act).err(), Some(code));
    }
    d.books.count = ORDERS as u16 - 1;
    assert_eq!(decide(&d, &a).err(), Some(7));
}

// A sell above the source bid locks the full swap input. A cheap bid on the
// destination holds quote at the same deadline. An unrelated live bid keeps
// its reservation throughout. Neither bid can pay for the incoming purchase.
fn expiring_holds(with_ask: bool) -> Box<Data> {
    let mut d = fresh();
    let deadline = action().when;
    take(
        &mut d,
        Action {
            asset: 4,
            side: SELL,
            amount: 2 * SOL,
            price: 110 * PRICE,
            when: SECOND,
            extra: deadline,
            ..Action::new(who(1), 10, 11)
        },
    );
    for (key, price, extra) in [(12, PRICE, deadline), (13, 2 * PRICE, 0)] {
        take(
            &mut d,
            Action {
                asset: 3,
                side: BUY,
                amount: ICP,
                price,
                when: SECOND,
                extra,
                ..Action::new(who(1), 10, key)
            },
        );
    }
    take(&mut d, post(2, 1, 2 * SOL, 1001 * PRICE / 10));
    if with_ask {
        take(&mut d, post(3, 2, 2 * ICP, 999 * PRICE / 10));
    }
    assert_eq!((d.user(1).free[4], d.user(1).held[4]), (0, 2 * SOL));
    assert_eq!(
        (d.user(1).free[0], d.user(1).held[0]),
        (1_997_000, 3_003_000)
    );
    d
}

fn assert_released(d: &Data) {
    for t in &d.books.orders()[..2] {
        assert_eq!((t.status, t.held, t.filled), (EXPIRED, 0, 0));
    }
    let live = &d.books.orders[2];
    assert_eq!((live.status, live.held), (RESTING, 2_002_000));
    assert_eq!(
        (d.user(1).free[0], d.user(1).held[0], d.user(1).locked[0]),
        (2_998_000, 2_002_000, 20 * USD)
    );
}

#[test]
fn own_expired_holds_release_on_both_books_at_the_exact_cutoff() {
    let mut d = expiring_holds(true);
    let initial = total(&d);
    let a = action();
    assert_eq!(
        decide(
            &d,
            &Action {
                when: a.when - 1,
                ..a
            }
        )
        .err(),
        Some(6)
    );
    assert_eq!(decide(&d, &Action { extra: a.when, ..a }).err(), Some(12));
    take(&mut d, a);
    assert_released(&d);
    assert_eq!(
        (d.user(1).free[4], d.user(1).held[4], d.user(1).free[3]),
        (0, 0, 2 * ICP)
    );
    assert_eq!(d.books.fills, 2);
    assert_eq!((d.vault[0], d.treasury[0]), (300_000, 300_000));
    assert_eq!(total(&d), initial);
    assert_eq!(
        decide(
            &d,
            &Action {
                when: a.extra + 1,
                ..a
            }
        )
        .err(),
        Some(REPLAY)
    );
}

#[test]
fn unavailable_second_leg_kills_both_tickets_but_closes_expired_holds_once() {
    let mut d = expiring_holds(false);
    let initial = total(&d);
    let maker = *d.user(2);
    let a = action();
    take(&mut d, a);
    assert_released(&d);
    assert_eq!(
        (d.user(1).free[4], d.user(1).held[4], d.user(1).free[3]),
        (2 * SOL, 0, 0)
    );
    assert_eq!((d.books.fills, d.vault[0], d.treasury[0]), (0, 0, 0));
    assert!(*d.user(2) == maker);
    for t in &d.books.orders()[4..] {
        assert_eq!((t.status, t.filled, t.fee, t.held), (KILLED, 0, 0, 0));
    }
    assert_eq!(d.books.count, 6);
    // Replenished depth cannot turn an already recorded refusal into a trade.
    take(
        &mut d,
        Action {
            when: a.when + 1,
            ..post(3, 2, 2 * ICP, 999 * PRICE / 10)
        },
    );
    assert_eq!(decide(&d, &a).err(), Some(REPLAY));
    assert_eq!(total(&d), initial);
    assert_eq!(d.books.fills, 0);
}

#[test]
fn failed_second_settlement_rolls_back_expiry_and_first_leg_together() {
    let mut d = expiring_holds(true);
    // The target seller's quote cap is checked during the second commit,
    // after the source maker, sale fees and first execution were planned.
    d.user_mut(3).free[0] = MAX_AMOUNT;
    let a = action();
    let before = d.clone();
    // Verify the fixture reaches the second leg on a disposable projection.
    let mut staged = d.clone();
    assert_eq!(apply(&mut staged, &a), Err(5));
    assert_released(&staged);
    assert_eq!(staged.books.fills, 1);
    assert_eq!(staged.books.orders[5].status, FILLED);
    // Production accepts only the complete projection.
    assert_eq!(decide(&d, &a).err(), Some(5));
    assert!(d == before);
    assert_eq!(
        (d.books.count, d.books.fills, d.user(1).held[4]),
        (5, 0, 2 * SOL)
    );
    d.user_mut(3).free[0] = 0;
    take(&mut d, a);
    assert_released(&d);
    assert_eq!(d.books.fills, 2);
}

#[test]
fn stale_retry_and_key_conflict_do_not_sweep_a_later_reservation() {
    let mut d = fresh();
    let a = action();
    take(&mut d, a);
    let later = Action {
        asset: 4,
        side: SELL,
        amount: 2 * SOL,
        price: 110 * PRICE,
        when: a.when + 1,
        extra: a.extra,
        ..Action::new(who(1), 10, 80)
    };
    take(&mut d, later);
    let retry = Action {
        when: a.extra + 1,
        ..a
    };
    // Inspect the reducer directly to prove no attempted mutation on replay.
    let before = d.clone();
    assert_eq!(apply(&mut d, &retry), Err(REPLAY));
    assert_eq!(
        apply(
            &mut d,
            &Action {
                target_amount: ICP,
                ..retry
            }
        ),
        Err(10)
    );
    assert!(d == before);
}

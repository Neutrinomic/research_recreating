use super::*;
use crate::engine::decide;

const USD: u128 = 1_000_000;
const BTC: u128 = 100_000_000;

fn player(id: u8) -> Principal {
    Principal::from_slice(&[id, 1])
}

fn accounts(n: u8) -> Box<Data> {
    let mut d = Box::new(Data::default());
    d.count = n;
    for id in 1..=n {
        d.user_mut(id).who = player(id);
    }
    for slot in 0..ASSETS {
        d.ledger[slot] = player(100 + slot as u8);
        d.mint[slot] = player(200 + slot as u8);
    }
    d
}

fn bid(id: u8, key: u64) -> Action {
    Action {
        asset: 1,
        side: BUY,
        amount: BTC,
        price: 100 * PRICE,
        when: SECOND,
        ..Action::new(player(id), 10, key)
    }
}

fn ask(id: u8, key: u64) -> Action {
    Action {
        side: SELL,
        ..bid(id, key)
    }
}

fn revoke(id: u8, key: u64, when: u64) -> Action {
    Action {
        when,
        ..Action::new(player(id), 11, key)
    }
}

fn accept(state: &mut Box<Data>, a: Action) {
    *state = decide(state, &a).expect("accepted action");
}

fn totals(d: &Data) -> [u128; ASSETS] {
    std::array::from_fn(|s| {
        d.users
            .iter()
            .map(|u| u.free[s] + u.held[s] + u.locked[s])
            .sum::<u128>()
            + d.vault[s]
            + d.treasury[s]
    })
}

#[test]
fn worked_trade_keeps_remainder_funded_in_every_native_scale() {
    for asset in 1..ASSETS {
        let base = 10u128.pow(DECIMALS[asset] as u32);
        let mut d = accounts(2);
        d.user_mut(1).free[0] = 250 * USD;
        d.user_mut(2).free[asset] = base;
        let before = totals(&d);
        let offer = Action {
            asset: asset as u8,
            amount: base,
            ..ask(2, 7)
        };
        let buy = Action {
            asset: asset as u8,
            price: 101 * PRICE,
            amount: 2 * base,
            ..bid(1, 7)
        };
        accept(&mut d, offer);
        assert_eq!((d.user(2).free[asset], d.user(2).held[asset]), (0, base));
        accept(&mut d, buy);
        assert_eq!(
            (d.user(1).free[0], d.user(1).held[0], d.user(1).free[asset]),
            (48_799_000, 101_101_000, base)
        );
        assert_eq!((d.user(2).free[0], d.user(2).held[asset]), (99_950_000, 0));
        assert_eq!((d.vault[0], d.treasury[0]), (75_000, 75_000));
        assert_eq!(totals(&d), before);
        let receipt = query::snapshot(&d, player(1), asset as u8, SECOND);
        assert_eq!((receipt.orders.len(), receipt.fills.len()), (1, 1));
        assert_eq!(
            (receipt.bids[0].price, receipt.bids[0].amount),
            (101 * PRICE, base)
        );
        let f = &receipt.fills[0];
        assert_eq!(
            (f.side, f.fee, f.amount, f.maker),
            (BUY, 100_000, base, false)
        );
        let public = query::snapshot(&d, Principal::anonymous(), asset as u8, SECOND);
        assert!(public.fills.is_empty() && public.orders.is_empty());
        assert_eq!(public.bids.len(), 1);
        assert_eq!(decide(&d, &offer).err(), Some(REPLAY));
        assert_eq!(decide(&d, &buy).err(), Some(REPLAY));
        assert_eq!(decide(&d, &revoke(2, 7, SECOND)).err(), Some(13));
        accept(&mut d, revoke(1, 7, SECOND));
        assert_eq!((d.user(1).free[0], d.user(1).held[0]), (149_900_000, 0));
        assert_eq!(decide(&d, &revoke(1, 7, SECOND)).err(), Some(REPLAY));
        assert_eq!(decide(&d, &buy).err(), Some(REPLAY));
        assert_eq!(totals(&d), before);
    }
}

#[test]
fn native_price_precision_holds_and_odd_atom() {
    for s in 1..ASSETS {
        let q = query::estimate(
            s as u8,
            BUY,
            2 * 10u128.pow(DECIMALS[s] as u32),
            101 * PRICE,
        );
        assert_eq!(
            (q.code, q.held_asset, q.gross, q.held),
            (0, 0, 202 * USD, 202_202_000)
        );
    }
    let odd = query::estimate(1, SELL, BTC, 100_000_000_000);
    assert_eq!((odd.gross, odd.held), (1_000 * USD, BTC));
    let odd = query::estimate(1, BUY, 1_000_010_000, 100 * PRICE);
    assert_eq!(
        (odd.maker_fee, odd.taker_fee, odd.vault, odd.treasury),
        (500_005, 1_000_010, 750_007, 750_008)
    );
    // 10^28 ETH atoms multiplied by an E8 price needs more than u128
    // internally. These figures come from independent integer divmod.
    let amount = 10u128.pow(28) - 87_654;
    let price = 248_991_230_456_789;
    assert!(amount.checked_mul(price).is_none());
    assert_eq!(
        cost(2, amount, price),
        Ok((24_899_123_045_678_899_999_999, true))
    );
    let q = query::estimate(2, BUY, amount, price);
    let ceiling = 24_899_123_045_678_900_000_000u128;
    assert_eq!(q.held, ceiling + ceiling.div_ceil(1000));
    assert_eq!(cost(1, u128::MAX, u128::MAX), Err(5));
    assert_eq!(query::estimate(1, BUY, u128::MAX, 1).code, 5);
    assert_eq!(query::estimate(1, BUY, 1, 1).code, 5);
    assert_eq!(query::estimate(0, BUY, 1, 1).code, 2);
    assert_eq!(query::estimate(5, SELL, 1, 1).code, 2);
}

#[test]
fn fifo_at_equal_timestamps_and_other_books_are_isolated() {
    let mut d = accounts(4);
    d.user_mut(1).free[0] = 1_000 * USD;
    for s in 2..=4 {
        d.user_mut(s).free[1] = BTC;
    }
    d.user_mut(4).free[3] = BTC;
    accept(
        &mut d,
        Action {
            price: 101 * PRICE,
            ..ask(2, 1)
        },
    );
    accept(&mut d, ask(3, 1));
    accept(&mut d, ask(4, 1));
    accept(
        &mut d,
        Action {
            asset: 3,
            price: 50 * PRICE,
            ..ask(4, 2)
        },
    );
    let book = query::snapshot(&d, player(1), 1, SECOND);
    assert_eq!(book.asks.len(), 2);
    assert_eq!(
        (book.asks[0].price, book.asks[0].amount),
        (100 * PRICE, 2 * BTC)
    );
    accept(
        &mut d,
        Action {
            amount: BTC + BTC / 2,
            price: 101 * PRICE,
            ..bid(1, 1)
        },
    );
    assert_eq!(
        (
            d.books.fills,
            d.books.trades[0].maker,
            d.books.trades[1].maker
        ),
        (2, 1, 2)
    );
    assert_eq!(
        (d.user(2).held[1], d.user(3).held[1], d.user(4).held[1]),
        (BTC, 0, BTC / 2)
    );
    assert_eq!(d.user(4).held[3], BTC);
    assert!(query::snapshot(&d, player(1), 3, SECOND).fills.is_empty());
}

#[test]
fn buyer_maker_receives_base_and_keeps_only_the_remaining_quote() {
    let mut d = accounts(2);
    d.user_mut(1).free[0] = 250 * USD;
    d.user_mut(2).free[1] = BTC;
    let before = totals(&d);
    accept(
        &mut d,
        Action {
            amount: 2 * BTC,
            ..bid(1, 1)
        },
    );
    assert_eq!(d.user(1).held[0], 200_200_000);
    accept(
        &mut d,
        Action {
            op: 13,
            price: 99 * PRICE,
            ..ask(2, 1)
        },
    );
    assert_eq!(
        (d.user(1).free[0], d.user(1).held[0]),
        (49_850_000, 100_100_000)
    );
    assert_eq!(d.user(2).free[0], 99_900_000);
    assert_eq!(d.user(1).free[1], BTC);
    assert_eq!(totals(&d), before);
}

#[test]
fn post_only_fok_and_ioc_preserve_consent_and_refund_once() {
    let mut d = accounts(2);
    d.user_mut(1).free[0] = 250 * USD;
    d.user_mut(2).free[1] = BTC;
    let before = totals(&d);
    accept(
        &mut d,
        Action {
            op: 14,
            ..ask(2, 1)
        },
    );
    for (op, key) in [(13, 1), (14, 2)] {
        let intent = Action {
            op,
            amount: 2 * BTC,
            ..bid(1, key)
        };
        accept(&mut d, intent);
        assert_eq!(d.books.orders[key as usize].status, KILLED);
        assert_eq!(d.user(1).free[0], 250 * USD);
        assert_eq!(d.user(2).held[1], BTC);
        assert_eq!(d.books.fills, 0);
        assert_eq!(decide(&d, &intent).err(), Some(REPLAY));
        assert_eq!(decide(&d, &Action { op: 12, ..intent }).err(), Some(10));
    }
    accept(
        &mut d,
        Action {
            op: 12,
            amount: 2 * BTC,
            ..bid(1, 3)
        },
    );
    assert_eq!(
        (d.books.orders[3].filled, d.books.orders[3].status),
        (BTC, CANCELLED)
    );
    assert_eq!((d.user(1).free[0], d.user(1).held[0]), (149_900_000, 0));
    assert_eq!(totals(&d), before);
}

#[test]
fn last_dust_slice_does_not_commit_first_fok_leg() {
    let mut d = accounts(2);
    d.user_mut(1).free[0] = 20 * USD;
    d.user_mut(2).free[1] = 21 * BTC;
    accept(
        &mut d,
        Action {
            price: PRICE / 2,
            amount: 20 * BTC,
            ..ask(2, 1)
        },
    );
    accept(
        &mut d,
        Action {
            price: 51 * PRICE / 100,
            ..ask(2, 2)
        },
    );
    let incoming = Action {
        price: 51 * PRICE / 100,
        amount: 20 * BTC + 1,
        op: 13,
        ..bid(1, 1)
    };
    accept(&mut d, incoming);
    assert_eq!(
        (d.books.fills, d.user(2).held[1], d.user(1).free[0]),
        (0, 21 * BTC, 20 * USD)
    );
    accept(
        &mut d,
        Action {
            op: 12,
            key: 2,
            ..incoming
        },
    );
    assert_eq!(
        (d.books.fills, d.user(2).held[1], d.user(1).free[0]),
        (1, BTC, 10 * USD - 10_000)
    );
}

#[test]
fn self_cross_fok_does_not_destroy_the_existing_maker() {
    let mut d = accounts(1);
    d.user_mut(1).free[0] = 250 * USD;
    d.user_mut(1).free[1] = BTC;
    accept(&mut d, ask(1, 1));
    accept(
        &mut d,
        Action {
            op: 13,
            ..bid(1, 2)
        },
    );
    assert_eq!(d.user(1).held[1], BTC);
    accept(&mut d, bid(1, 3));
    assert_eq!(d.books.orders[0].status, CANCELLED);
    assert_eq!(d.user(1).free[1], BTC);
    assert_eq!((d.vault[0], d.treasury[0], d.books.fills), (0, 0, 0));
}

#[test]
fn expiry_is_inclusive_and_pause_preserves_exit_and_replay() {
    let mut d = accounts(2);
    d.user_mut(1).free[0] = 250 * USD;
    d.user_mut(2).free[1] = BTC;
    let intent = Action {
        extra: 2 * SECOND,
        ..ask(2, 1)
    };
    accept(&mut d, intent);
    let expired = query::snapshot(&d, player(2), 1, 2 * SECOND);
    assert_eq!(
        (expired.orders[0].status, expired.orders[0].held),
        (EXPIRED, BTC)
    );
    assert!(expired.asks.is_empty());
    accept(
        &mut d,
        Action {
            when: 2 * SECOND,
            ..bid(1, 1)
        },
    );
    assert_eq!(d.books.fills, 0);
    assert_eq!(d.user(2).held[1], 0);
    d.paused = true;
    assert_eq!(
        decide(
            &d,
            &Action {
                when: 3 * SECOND,
                ..intent
            }
        )
        .err(),
        Some(REPLAY)
    );
    assert_eq!(decide(&d, &ask(2, 2)).err(), Some(3));
    assert_eq!(decide(&d, &revoke(2, 2, 3 * SECOND)).err(), Some(8));
    accept(&mut d, revoke(1, 1, 3 * SECOND));
    assert_eq!(d.user(1).free[0], 250 * USD);
}

#[test]
fn held_cash_and_withdrawals_never_compete_for_the_same_atoms() {
    let mut d = accounts(1);
    d.user_mut(1).free[0] = 250 * USD;
    accept(
        &mut d,
        Action {
            amount: 2 * BTC,
            price: 101 * PRICE,
            ..bid(1, 1)
        },
    );
    let payout = Action {
        op: 4,
        key: 2,
        asset: 0,
        amount: 47_798_000 - FEE[0],
        when: SECOND,
        extra: 61 * SECOND,
        ..bid(1, 2)
    };
    assert_eq!(decide(&d, &Action { key: 1, ..payout }).err(), Some(10));
    assert_eq!(
        decide(
            &d,
            &Action {
                amount: payout.amount + 1,
                ..payout
            }
        )
        .err(),
        Some(6)
    );
    accept(&mut d, payout);
    assert_eq!(decide(&d, &bid(1, 2)).err(), Some(10));
    accept(&mut d, revoke(1, 1, SECOND));
    assert_eq!(
        (d.user(1).free[0], d.user(1).held[0], d.user(1).locked[0]),
        (202_202_000, 0, 47_798_000)
    );
}

#[test]
fn full_receipt_capacity_still_allows_cancel_and_exact_replay() {
    let mut d = accounts(1);
    d.user_mut(1).free[0] = 20_000 * USD;
    let before = totals(&d);
    for k in 1..=ORDERS as u64 {
        accept(&mut d, bid(1, k));
    }
    assert_eq!(decide(&d, &bid(1, 129)).err(), Some(7));
    assert_eq!(decide(&d, &bid(1, 128)).err(), Some(REPLAY));
    for k in 1..=ORDERS as u64 {
        accept(&mut d, revoke(1, k, SECOND));
    }
    assert_eq!(d.user(1).held[0], 0);
    assert_eq!(totals(&d), before);
}

fn check_invariants(d: &Data, initial: [u128; ASSETS], now: u64) {
    assert_eq!(totals(d), initial);
    let mut held = [[0u128; ASSETS]; SEATS];
    let mut filled = [(0u128, 0u128, 0u128); ORDERS];
    let mut protocol = (0u128, 0u128);
    for e in &d.books.trades[..d.books.fills as usize] {
        let m = &d.books.orders[e.maker as usize];
        let t = &d.books.orders[e.taker as usize];
        assert_eq!(m.asset, t.asset);
        assert_ne!(m.owner, t.owner);
        assert_ne!(m.side, t.side);
        assert!(m.price == e.price && e.maker < e.taker);
        assert!(e.amount > 0 && e.gross > 0);
        assert!(if t.side == BUY {
            e.price <= t.price
        } else {
            e.price >= t.price
        });
        assert!(!m.past(e.at_ns) && !t.past(e.at_ns));
        // These bounded generated orders fit the direct, unscaled product.
        let base = 10u128.pow(DECIMALS[t.asset as usize] as u32);
        assert_eq!(e.gross, e.amount * e.price * USD / (base * PRICE));
        let maker = e.gross * 50 / 100_000;
        let taker = e.gross * 100 / 100_000;
        protocol.0 += (maker + taker) / 2;
        protocol.1 += (maker + taker).div_ceil(2);
        for (i, fee) in [(e.maker, maker), (e.taker, taker)] {
            let item = &mut filled[i as usize];
            item.0 += e.amount;
            item.1 += e.gross;
            item.2 += fee;
        }
    }
    assert_eq!(protocol, (d.vault[0], d.treasury[0]));
    for (i, t) in d.books.orders().iter().enumerate() {
        assert_eq!(filled[i], (t.filled, t.gross, t.fee));
        assert!(t.filled <= t.amount);
        if t.status == RESTING {
            assert!(matches!(t.kind, LIMIT | POST));
            let amount = t.amount - t.filled;
            let reserved = if t.side == BUY {
                let base = 10u128.pow(DECIMALS[t.asset as usize] as u32);
                let before_fee = (amount * t.price * USD).div_ceil(base * PRICE);
                before_fee + (before_fee * 100).div_ceil(100_000)
            } else {
                amount
            };
            assert_eq!(t.held, reserved);
            held[t.owner as usize - 1][t.input()] += reserved;
            if !t.past(now) {
                assert!(
                    !d.books
                        .orders()
                        .iter()
                        .any(|u| t.crosses(u) && !u.past(now))
                );
            }
        } else {
            assert_eq!(t.held, 0);
        }
        if t.kind == FOK {
            assert!(t.filled == 0 || t.filled == t.amount);
        }
        if t.status == FILLED {
            assert_eq!(t.filled, t.amount);
        }
    }
    for (u, expected) in d.users.iter().zip(held) {
        assert_eq!(u.held, expected);
    }
}

#[test]
fn generated_four_book_sequences_reconcile_independently_per_ledger() {
    let mut fills = 0usize;
    let mut controls = [0usize; 6];
    for seed in 1u64..=16 {
        let mut d = accounts(4);
        for player in 1..=4 {
            let p = d.user_mut(player);
            p.free[0] = 10_000 * USD;
            for slot in 1..ASSETS {
                p.free[slot] = 20 * 10u128.pow(DECIMALS[slot] as u32);
                p.locked[slot] = 123;
            }
        }
        let initial = totals(&d);
        let mut rng = seed;
        let mut pick = |range: u64| {
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1);
            (rng >> 32) % range
        };
        for key in 1..=128u64 {
            let id = 1 + pick(4) as u8;
            let asset = 1 + pick(4) as u8;
            let base = 10u128.pow(DECIMALS[asset as usize] as u32);
            let amount = base / 4 + u128::from(pick(100_000_000)) * base / PRICE;
            let op = [10, 10, 10, 12, 13, 14][pick(6) as usize];
            let now = key * SECOND;
            let a = Action {
                op,
                asset,
                side: pick(2) as u8,
                amount,
                price: (98 + u128::from(pick(5))) * PRICE + u128::from(pick(100)),
                when: now,
                extra: if pick(4) == 0 { now + 10 * SECOND } else { 0 },
                ..bid(id, key)
            };
            accept(&mut d, a);
            assert_eq!(decide(&d, &a).err(), Some(REPLAY));
            assert_eq!(
                decide(
                    &d,
                    &Action {
                        side: 1 - a.side,
                        ..a
                    }
                )
                .err(),
                Some(10)
            );
            if pick(6) == 0 {
                let idx = pick(key) as usize;
                let candidate = d.books.orders[idx];
                if candidate.status == RESTING {
                    accept(&mut d, revoke(candidate.owner, candidate.key, now));
                }
            }
            check_invariants(&d, initial, now);
        }
        for t in d.books.orders() {
            controls[t.status as usize] += 1;
        }
        fills += d.books.fills as usize;
    }
    assert!(controls[1..].iter().all(|n| *n > 0));
    assert!(fills > 100);
    eprintln!("2048 generated orders, {fills} matched slices, counts by status {controls:?}");
}

#[test]
fn cap_rejection_after_planned_match_discards_both_sides_and_receipts() {
    let mut d = accounts(2);
    d.user_mut(1).free[0] = 250 * USD;
    d.user_mut(1).free[1] = MAX_AMOUNT;
    d.user_mut(2).free[1] = BTC;
    accept(&mut d, ask(2, 1));
    let before = totals(&d);
    assert_eq!(decide(&d, &bid(1, 1)).err(), Some(5));
    assert_eq!(totals(&d), before);
    assert_eq!(
        (d.books.count, d.books.fills, d.user(2).held[1]),
        (1, 0, BTC)
    );
    assert!(!used(&d, 1, 1));
}

#[test]
fn full_book_sweep_preserves_every_slice_and_allocates_odd_atoms_per_fill() {
    // At 100 ckUSDC per ckBTC one native base atom equals one quote atom.
    // 1,001 gross gives a 0 maker fee and a 1 taker fee. The treasury
    // receives that odd atom on every slice, even in a 127-row sweep.
    let mut d = accounts(2);
    let lots = (ORDERS - 1) as u128;
    let size = 1_001u128;
    let cash = lots * size + (lots * size).div_ceil(1000);
    d.user_mut(1).free[0] = cash;
    d.user_mut(2).free[1] = lots * size;
    let initial = totals(&d);
    for key in 1..ORDERS as u64 {
        accept(
            &mut d,
            Action {
                amount: size,
                ..ask(2, key)
            },
        );
    }
    accept(
        &mut d,
        Action {
            op: 13,
            amount: lots * size,
            ..bid(1, 1)
        },
    );
    check_invariants(&d, initial, SECOND);
    assert_eq!((d.vault[0], d.treasury[0]), (0, lots));
    assert_eq!((d.user(1).free[0], d.user(1).held[0]), (1, 0));
    let taker = query::snapshot(&d, player(1), 1, SECOND);
    let maker = query::snapshot(&d, player(2), 1, SECOND);
    assert!(taker.asks.is_empty() && taker.bids.is_empty());
    assert_eq!(
        (taker.fills.len(), maker.fills.len()),
        (ORDERS - 1, ORDERS - 1)
    );
    for (i, (a, b)) in taker.fills.iter().zip(&maker.fills).enumerate() {
        assert_eq!(
            (a.id, b.id, b.key),
            (i as u64 + 1, i as u64 + 1, i as u64 + 1)
        );
        assert_eq!((a.fee, b.fee), (1, 0));
    }
}

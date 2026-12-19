use super::*;
use crate::{engine, venue::memory::current::Partial};
use std::cmp::Reverse;

// E8 prices at which one ckSOL or ICP atom costs one ckUSDC atom.
const S: u128 = 100_000_000_000;
const T: u128 = 10_000_000_000;
const NOW: u64 = 3 * SECOND;
const END: u64 = 5 * SECOND;

fn owner(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn market() -> Box<Data> {
    let mut d = Box::<Data>::default();
    d.count = 3;
    for i in 1..=3 {
        d.user_mut(i).who = owner(i);
    }
    for i in 0..ASSETS {
        d.ledger[i] = owner(50 + i as u8);
        d.mint[i] = owner(90 + i as u8);
    }
    d.user_mut(1).free = [50_000, 0, 0, 12, 10_000];
    d.user_mut(1).locked = [500, 0, 0, 1, 200];
    d.user_mut(2).free[0] = 100_000;
    d.user_mut(3).free[3] = 10_000;
    d
}

fn post(d: &mut Box<Data>, id: u8, asset: u8, side: u8, amount: u128, price: u128, end: u64) {
    let a = Action {
        asset,
        side,
        amount,
        price,
        extra: end,
        when: SECOND,
        ..Action::new(owner(id), 10, u64::from(d.books.count) + 1)
    };
    *d = engine::decide(d, &a).unwrap();
}

fn pair(bid_qty: u128, bid: u128, ask_qty: u128, ask: u128) -> Box<Data> {
    let mut d = market();
    post(&mut d, 2, 4, BUY, bid_qty, bid, 0);
    post(&mut d, 3, 3, SELL, ask_qty, ask, 0);
    d
}

fn terms(q: u128, floor: u128, cap: u128, absolute: u128, full: u128) -> Action {
    let mut a = action(owner(1), 4, 3, 41, 42, q, floor, cap, absolute, full, END);
    a.when = NOW;
    a
}

fn claims(d: &Data) -> [u128; ASSETS] {
    std::array::from_fn(|i| {
        d.vault[i]
            + d.treasury[i]
            + d.users
                .iter()
                .map(|u| u.free[i] + u.held[i] + u.locked[i])
                .sum::<u128>()
    })
}

fn run(d: &Data, a: &Action) -> (Box<Data>, Partial) {
    let (next, direct, partial) = engine::project(d, a).unwrap();
    assert!(direct.is_none());
    let r = partial.unwrap();
    assert_eq!(claims(&next), claims(d));
    assert_eq!(next.revision, d.revision + 1);
    assert_eq!(next.books.count, d.books.count + 2);
    let i = d.books.count as usize;
    let sell = next.books.orders[i];
    let buy = next.books.orders[i + 1];
    assert_eq!(
        (sell.key, sell.route_peer, buy.key, buy.route_peer),
        (41, 42, 42, 41)
    );
    assert_eq!((sell.kind, buy.kind, sell.held, buy.held), (6, 6, 0, 0));
    assert_eq!((sell.status, buy.status), (r.status, r.status));
    assert_eq!(
        (sell.amount, sell.filled, sell.gross, sell.fee),
        (a.amount, r.sold, r.sale_gross, r.sale_fee)
    );
    assert_eq!(
        (buy.amount, buy.filled, buy.gross, buy.fee),
        (r.received, r.received, r.buy_gross, r.buy_fee)
    );
    assert_eq!(
        (r.source, r.target, r.buy_key, r.requested),
        (4, 3, 42, a.amount)
    );
    assert_eq!((r.created_ns, r.deadline_ns), (a.when, a.extra));
    assert_eq!((r.floor, r.cap), (sell.price, buy.price));
    if r.status == KILLED {
        assert_eq!(
            (
                r.sold,
                r.received,
                r.residual,
                r.sale_gross,
                r.sale_fee,
                r.buy_gross,
                r.buy_fee
            ),
            (0, 0, 0, 0, 0, 0, 0)
        );
        assert_eq!((r.first_fill, r.last_sale, r.last_fill), (0, 0, 0));
        assert_eq!(next.books.fills, d.books.fills);
        assert!(next.books.trades == d.books.trades);
        assert_eq!((next.vault, next.treasury), (d.vault, d.treasury));
        // Even a kill sweeps expired orders. All other reservations survive.
        let mut users = d.users;
        for (j, mut t) in d.books.orders().iter().copied().enumerate() {
            if t.status == RESTING && t.deadline_ns != 0 && t.deadline_ns <= a.when {
                let slot = if t.side == BUY { 0 } else { t.asset as usize };
                let u = &mut users[t.owner as usize - 1];
                u.held[slot] -= t.held;
                u.free[slot] += t.held;
                t.held = 0;
                t.status = EXPIRED;
            }
            assert!(next.books.orders[j] == t);
        }
        assert!(next.users == users);
    } else {
        assert_eq!((r.status, r.reason), (FILLED, 0));
        assert_eq!(r.first_fill, u64::from(d.books.fills) + 1);
        assert_eq!(r.last_fill, u64::from(next.books.fills));
        assert!(r.first_fill <= r.last_sale && r.last_sale < r.last_fill);
        assert_eq!(
            r.sale_gross - r.sale_fee,
            r.buy_gross + r.buy_fee + r.residual
        );
    }
    (next, r)
}

#[derive(Clone, Default)]
struct Prefix {
    qty: u128,
    gross: u128,
    fee: u128,
    slices: Vec<(usize, u128, u128)>,
}

// Independent small integer oracle. Try every last slice on a maker, taking
// all earlier makers in full. No inverse pricing or reducer helpers here.
fn prefixes(prices: [u128; 2], sale: bool) -> Vec<Prefix> {
    let mut order = [0, 1];
    order.sort_by_key(|&i| {
        if sale {
            u128::MAX - prices[i]
        } else {
            prices[i]
        }
    });
    let mut result = Vec::new();
    let mut prior = Prefix::default();
    for i in order {
        for n in 1..=3 {
            let gross = n * prices[i] / 1000;
            if gross == 0 {
                continue;
            }
            let mut p = prior.clone();
            p.qty += n;
            p.gross += gross;
            p.fee += gross / 1000;
            p.slices.push((if sale { i } else { i + 2 }, n, gross));
            result.push(p);
        }
        prior = result.last().unwrap().clone();
    }
    result
}

#[test]
fn exhaustive_tiny_prefix_pairs_match_funded_settlement() {
    // Thousandths of a quote atom per base atom. Include tied prices,
    // reversed insertion order, dust and both maker and taker fee boundaries.
    let levels = [
        [500, 500],
        [500, 1250],
        [3000, 1000],
        [1000, 1000],
        [333_333, 333_334],
        [499_999, 500_000],
        [1_000_000, 999_999],
        [2_000_000, 2_000_000],
    ];
    for bids in levels {
        let sales = prefixes(bids, true);
        for asks in levels {
            let buys = prefixes(asks, false);
            let mut d = market();
            for price in bids {
                post(&mut d, 2, 4, BUY, 3, price * S / 1000, 0);
            }
            for price in asks {
                post(&mut d, 3, 3, SELL, 3, price * T / 1000, 0);
            }
            for q in 1..=6 {
                let best = sales
                    .iter()
                    .flat_map(|s| buys.iter().map(move |b| (s, b)))
                    .filter(|(s, b)| s.qty <= q && s.gross - s.fee >= b.gross + b.fee)
                    .max_by_key(|(s, b)| (b.qty, Reverse(s.qty)));
                for (absolute, full) in [(1, 1), (3, 1), (1, 5)] {
                    let a = terms(q, S / 2, 2000 * T, absolute, full);
                    let (next, r) = run(&d, &a);
                    let case = (bids, asks, q, absolute, full);
                    assert_eq!((r.absolute, r.full), (absolute, full));
                    let Some((s, b)) = best else {
                        assert_eq!(r.status, KILLED, "{case:?}");
                        continue;
                    };
                    let reason = if b.qty < absolute {
                        2
                    } else if b.qty * q < full * s.qty {
                        3
                    } else {
                        0
                    };
                    assert_eq!(r.reason, reason, "{case:?}");
                    if reason != 0 {
                        assert_eq!(r.status, KILLED);
                        continue;
                    }
                    assert_eq!(
                        (r.status, r.sold, r.received),
                        (FILLED, s.qty, b.qty),
                        "{case:?}"
                    );
                    assert_eq!(
                        (r.sale_gross, r.sale_fee, r.buy_gross, r.buy_fee),
                        (s.gross, s.fee, b.gross, b.fee)
                    );
                    let mut wallet = *d.user(1);
                    wallet.free[4] -= s.qty;
                    wallet.free[3] += b.qty;
                    wallet.free[0] += s.gross - s.fee - (b.gross + b.fee);
                    assert!(*next.user(1) == wallet, "{case:?}");
                    assert_eq!(r.last_sale as usize, s.slices.len());
                    assert_eq!(r.last_fill as usize, s.slices.len() + b.slices.len());
                    let (mut vault, mut treasury) = (0, 0);
                    for (k, &(i, qty, gross)) in s.slices.iter().chain(&b.slices).enumerate() {
                        let e = next.books.trades[k];
                        let m = next.books.orders[i];
                        assert_eq!(
                            (e.maker as usize, e.amount, e.gross),
                            (i, qty, gross),
                            "{case:?}"
                        );
                        assert_eq!(
                            (e.taker, e.at_ns, e.price),
                            (if i < 2 { 4 } else { 5 }, NOW, m.price)
                        );
                        assert_eq!((m.filled, m.gross, m.fee), (qty, gross, gross / 2000));
                        let fees = gross / 2000 + gross / 1000;
                        vault += fees / 2;
                        treasury += fees - fees / 2;
                    }
                    assert_eq!((next.vault[0], next.treasury[0]), (vault, treasury));
                }
            }
        }
    }
}

#[test]
fn exact_plateau_edges_trim_the_sale_and_maximize_the_purchase() {
    for k in [1, 2] {
        // At gross 1000 and 2000 the last seller atom adds no proceeds.
        let n = 1000 * k;
        let d = pair(n, S, 1, (n - k - (k - 1)) * T);
        let (_, r) = run(&d, &terms(n, S, n * T, 1, 1));
        assert_eq!(
            (r.sold, r.sale_fee, r.received, r.residual),
            (n - 1, k - 1, 1, 0)
        );
        // One atom below the cash needed for n. The fee jumps at n, so
        // buying n-1 leaves one atom and the last ask remains funded.
        let d = pair(1, (n + 2 * k - 1) * S, n, T);
        let (next, r) = run(&d, &terms(1, S, T, 1, 1));
        assert_eq!((r.received, r.buy_fee, r.residual), (n - 1, k - 1, 1));
        assert_eq!((next.books.orders[1].held, next.user(3).held[3]), (1, 1));
    }
}

#[test]
fn the_largest_purchase_can_fail_even_with_a_smaller_feasible_pair() {
    let mut d = pair(2, 10 * S, 2, 4 * T);
    let a = terms(2, 10 * S, 11 * T, 2, 4);
    let (_, r) = run(&d, &a);
    assert_eq!((r.sold, r.received, r.residual), (1, 2, 2));
    post(&mut d, 3, 3, SELL, 1, 11 * T, 0);
    assert_eq!(run(&d, &a).1.reason, 3);
    assert_eq!(run(&d, &terms(2, 10 * S, 11 * T, 4, 4)).1.reason, 2);
    let (_, r) = run(&d, &terms(2, 10 * S, 11 * T, 3, 3));
    assert_eq!((r.sold, r.received, r.residual), (2, 3, 1));
}

#[test]
fn proportional_products_exceed_u128_at_equality_and_one_atom_either_side() {
    let q = 10u128.pow(24);
    assert!(q.checked_mul(q).is_none());
    let mut d = market();
    d.user_mut(1).free[4] = q;
    d.user_mut(2).free[0] = 1003 * q;
    d.user_mut(3).free[3] = q;
    post(&mut d, 2, 4, BUY, q, 1001 * S, 0);
    post(&mut d, 3, 3, SELL, q, 999 * T, 0);
    // 1001 * 999 = 999 * 1001 after both taker fees.
    for full in [q - 1, q, q + 1] {
        let (_, r) = run(&d, &terms(q, 1001 * S, 999 * T, q, full));
        if full > q {
            assert_eq!(r.reason, 3);
        } else {
            assert_eq!((r.sold, r.received, r.residual), (q, q, 0));
        }
    }
}

#[test]
fn price_limits_own_orders_and_dust_stop_both_walks() {
    let a = terms(2, S, T, 1, 1);
    for (bid, ask) in [(S - 1, T), (S, T + 1)] {
        assert_eq!(run(&pair(2, bid, 2, ask), &a).1.reason, 1);
    }
    let d = pair(2, S / 2, 2, T);
    assert_eq!(run(&d, &terms(1, S / 2, T, 1, 1)).1.reason, 5);
    assert_eq!(run(&d, &terms(2, S / 2, T, 1, 1)).1.received, 1);
    // Existing free cash cannot bridge even a one-atom shortfall.
    let d = pair(2, S, 1, 3 * T);
    assert_eq!(run(&d, &terms(2, S, 3 * T, 1, 1)).1.reason, 1);
    for (asset, side, price) in [(4, BUY, S), (3, SELL, T)] {
        let mut d = market();
        post(&mut d, 1, asset, side, 1, price, 0);
        post(&mut d, 2, 4, BUY, 2, S, 0);
        post(&mut d, 3, 3, SELL, 2, T, 0);
        assert_eq!(run(&d, &a).1.reason, 4);
        // The same price with one available predecessor can trade up to
        // that maker, without cancelling the owner's hold or skipping it.
        let mut d = pair(1, S, 1, T);
        post(&mut d, 1, asset, side, 1, price, 0);
        post(&mut d, 2, 4, BUY, 1, S, 0);
        post(&mut d, 3, 3, SELL, 1, T, 0);
        let (next, r) = run(&d, &a);
        assert_eq!((r.sold, r.received), (1, 1));
        assert!(next.books.orders[2..5] == d.books.orders[2..5]);
        assert_eq!(next.user(1).held, d.user(1).held);
    }
}

#[test]
fn expired_liquidity_and_source_holds_use_the_same_exact_cutoff() {
    let a = terms(2, S, T, 1, 1);
    let mut d = market();
    d.user_mut(1).free[4] = 2;
    post(&mut d, 1, 4, SELL, 2, 2 * S, NOW);
    post(&mut d, 2, 4, BUY, 2, S, 0);
    post(&mut d, 3, 3, SELL, 2, T, NOW);
    assert_eq!(
        engine::project(&d, &Action { when: NOW - 1, ..a }).err(),
        Some(6)
    );
    let (killed, r) = run(&d, &a);
    assert_eq!(r.reason, 1);
    assert_eq!(
        (killed.books.orders[0].status, killed.books.orders[2].status),
        (EXPIRED, EXPIRED)
    );
    assert_eq!((killed.user(1).free[4], killed.user(1).held[4]), (2, 0));
    assert_eq!(killed.user(3).held[3], 0);
    post(&mut d, 3, 3, SELL, 2, T, 0);
    let (next, r) = run(&d, &a);
    assert_eq!((r.sold, r.received, next.books.trades[1].maker), (2, 2, 3));
    assert_eq!((next.user(1).free[4], next.user(1).held[4]), (0, 0));
    assert_eq!(run(&d, &Action { when: END - 1, ..a }).1.status, FILLED);
    for when in [END, END + 1] {
        assert_eq!(engine::project(&d, &Action { when, ..a }).err(), Some(12));
    }
}

#[test]
fn late_target_credit_failure_discards_sale_fees_and_expiry() {
    let mut d = pair(2, 2000 * S, 1, 1999 * T);
    post(&mut d, 1, 4, SELL, 1, 3000 * S, NOW);
    d.user_mut(3).free[0] = MAX_AMOUNT;
    let a = terms(2, S, 2000 * T, 1, 1);
    let before = d.clone();
    // Establish that the error occurs after the sale on the private image.
    let mut scratch = d.clone();
    assert_eq!(super::apply(&mut scratch, &a).err(), Some(5));
    assert_eq!(scratch.books.orders[2].status, EXPIRED);
    assert_eq!(scratch.books.fills, 1);
    assert!(scratch.vault[0] + scratch.treasury[0] > 0);
    assert_eq!(engine::project(&d, &a).err(), Some(5));
    assert!(d == before);
    d.user_mut(3).free[0] = 0;
    let (next, r) = run(&d, &a);
    assert_eq!((r.status, next.books.fills), (FILLED, 2));
}

#[test]
fn rejected_terms_and_capacity_do_not_use_either_key() {
    let mut d = pair(2, S, 2, T);
    let a = terms(2, S, T, 1, 1);
    let before = d.clone();
    for (bad, code) in [
        (
            Action {
                who: Principal::anonymous(),
                ..a
            },
            1,
        ),
        (
            Action {
                who: d.mint[3],
                ..a
            },
            2,
        ),
        (
            Action {
                who: d.ledger[4],
                ..a
            },
            2,
        ),
        (Action { asset: 0, ..a }, 2),
        (Action { side: 0, ..a }, 2),
        (Action { side: 4, ..a }, 2),
        (Action { side: 255, ..a }, 2),
        (Action { key: 0, ..a }, 5),
        (Action { index: 0, ..a }, 5),
        (Action { index: a.key, ..a }, 5),
        (Action { extra: 0, ..a }, 12),
        (terms(0, S, T, 1, 1), 5),
        (terms(MAX_AMOUNT + 1, S, T, 1, 1), 5),
        (terms(10_001, S, T, 1, 1), 6),
        (terms(2, 0, T, 1, 1), 5),
        (terms(2, S, 0, 1, 1), 5),
        (terms(2, S, T, 0, 1), 5),
        (terms(2, S, T, 1, 0), 5),
        (terms(2, S, T, MAX_AMOUNT + 1, 1), 5),
        (terms(2, S, T, 1, MAX_AMOUNT + 1), 5),
    ] {
        assert_eq!(engine::project(&d, &bad).err(), Some(code));
        assert!(d == before);
    }
    d.paused = true;
    assert_eq!(engine::project(&d, &a).err(), Some(3));
    d.paused = false;
    d.books.count = ORDERS as u16 - 1;
    assert_eq!(engine::project(&d, &a).err(), Some(7));
    d.books.count = before.books.count;
    assert_eq!(run(&d, &a).1.status, FILLED);
}

use super::*;

const ICP: u8 = 2;
fn person(id: u8) -> Principal {
    Principal::from_slice(&[id, 1])
}

fn venue() -> Box<Data> {
    let mut d = Box::<Data>::default();
    let m = &mut d.markets[0];
    m.count = 2;
    for id in 1..=m.count {
        let p = &mut m.players[id as usize - 1];
        p.owner = person(id);
        p.cash = 25 * UNIT;
        p.sol = 2 * UNIT;
        p.used = 225 * UNIT;
    }
    d
}

fn draft(from: u8, to: u8, partial: bool, amount: u64, minimum: u64) -> Action {
    Action {
        op: PREPARE,
        side: route(from, to, partial),
        key: 73,
        amount,
        price: minimum,
        now: SECOND,
        ..Action::grant(person(1))
    }
}

fn confirmation(a: Action) -> Action {
    Action {
        op: CONFIRM,
        side: 5,
        amount: a.price,
        price: 60 * SECOND,
        now: 2 * SECOND,
        ..a
    }
}

fn stage(d: &mut Data, a: Action) {
    apply(d, &a).unwrap();
    apply(d, &confirmation(a)).unwrap();
}

fn release(d: &mut Data, now: u64) {
    d.markets[0].last_tick_ns = now;
    on_tick(d, now).unwrap();
}

fn total(d: &Data) -> [u64; ASSETS] {
    let mut assets = d.swap.inventory;
    let m = &d.markets[0];
    assets[0] += m.treasury + m.vault;
    for id in 1..=m.count {
        let holds = d.swap.escrow(id);
        for (i, total) in assets.iter_mut().enumerate() {
            *total += balance(d, id, i as u8) + holds[i];
        }
    }
    assets
}

#[test]
fn quote_is_public_but_keys_choices_and_escrow_are_owner_scoped() {
    let d = &mut venue();
    assert!(std::mem::size_of::<State>() <= 12 * 1024);
    let initial = total(d);
    let q = quote(d, Principal::anonymous(), CASH, SOL, 10 * UNIT);
    assert_eq!(q.available, 0);
    assert!(q.received > 0);
    for invalid in [(0, 0), (2, 2), (4, 5), (255, 2)] {
        assert_eq!(quote(d, person(1), invalid.0, invalid.1, 100).code, 5);
    }
    let a = draft(CASH, SOL, true, 50 * UNIT, 1);
    let c = confirmation(a);
    apply(d, &a).unwrap();
    assert_eq!(balance(d, 1, CASH), 25 * UNIT);
    assert_eq!(apply(d, &a), Err(REPLAY));
    assert_eq!(apply(d, &Action { price: 2, ..a }), Err(10));
    assert_eq!(
        apply(
            d,
            &Action {
                who: person(2),
                ..c
            }
        ),
        Err(8)
    );
    assert_eq!(apply(d, &Action { side: 0, ..c }), Err(5));
    assert_eq!(apply(d, &Action { side: 26, ..c }), Err(5));
    apply(d, &c).unwrap();
    assert_eq!(apply(d, &c), Err(REPLAY));
    assert_eq!(apply(d, &Action { amount: 2, ..c }), Err(10));
    let view = read(d, person(1), c.now);
    assert_eq!(view.receipts[0].staged, 25 * UNIT);
    assert_eq!(view.escrow[0], 25 * UNIT);
    assert_eq!(value(d, 1), 25 * UNIT);
    assert!(read(d, person(2), c.now).receipts.is_empty());
    assert_eq!(total(d), initial);
    release(d, c.now);
    assert_eq!(staged(d, 1), 1);
    release(d, c.now + 1);
    assert_eq!(d.swap.tickets[0].status, PARTIAL);
    assert_eq!(staged(d, 1), 0);
    assert_eq!(total(d), initial);
    assert_eq!(
        apply(
            d,
            &Action {
                now: c.price + 1,
                ..c
            }
        ),
        Err(REPLAY)
    );
    assert_eq!(
        apply(
            d,
            &Action {
                who: person(2),
                ..a
            }
        ),
        Ok(())
    );
}

#[test]
fn t06_cancel_threshold_deadline_and_delayed_dispatch_are_distinct() {
    let a = draft(SOL, CASH, false, UNIT, 90 * UNIT);
    let c = confirmation(a);
    let d = &mut venue();
    let initial = total(d);
    stage(d, a);
    let cancel = Action {
        op: CANCEL,
        now: c.now + 3 * SECOND,
        ..a
    };
    assert_eq!(
        apply(
            d,
            &Action {
                now: cancel.now - 1,
                ..cancel
            }
        ),
        Err(9)
    );
    apply(d, &cancel).unwrap();
    assert_eq!(apply(d, &cancel), Err(REPLAY));
    release(d, c.price);
    assert_eq!(total(d), initial);
    assert_eq!(balance(d, 1, SOL), 2 * UNIT);
    let d = &mut venue();
    stage(d, a);
    d.markets[0].last_tick_ns = c.now + 1;
    on_tick(d, c.now).unwrap();
    assert_eq!(staged(d, 1), 1);
    d.markets[0].last_tick_ns = c.price;
    on_tick(d, c.now + 2).unwrap();
    assert_eq!(d.swap.tickets[0].status, EXPIRED);
    assert_eq!(apply(d, &cancel), Err(REPLAY));
    assert_eq!(total(d), initial);
    assert_eq!(balance(d, 1, SOL), 2 * UNIT);
}

#[test]
fn t08_net_only_budget_preserves_free_and_reserved_cash() {
    let d = &mut venue();
    let px = 100 * UNIT + UNIT / 10;
    d.markets[0].mark = px;
    d.markets[0].players[0].lp_cash = 20 * UNIT;
    d.swap.marks[0] = 100 * UNIT;
    let initial = total(d);
    let a = draft(SOL, ICP, false, 2 * UNIT, 2 * UNIT);
    stage(d, a);
    assert_eq!(value(d, 1), 2 * px);
    release(d, 3 * SECOND);
    assert_eq!(staged(d, 1), 1);
    d.swap.observed[0] = 4 * SECOND;
    release(d, 4 * SECOND);
    assert_eq!(d.swap.tickets[0].reason, FLOOR);
    assert_eq!(balance(d, 1, SOL), 2 * UNIT);
    assert_eq!(balance(d, 1, CASH), 25 * UNIT);
    assert_eq!(available(d, 1, CASH), 5 * UNIT);
    assert_eq!(d.markets[0].treasury + d.markets[0].vault, 0);
    assert_eq!(total(d), initial);

    let b = Action {
        key: 74,
        ..draft(SOL, ICP, true, 2 * UNIT, UNIT)
    };
    stage(d, b);
    release(d, 5 * SECOND);
    let r = d.swap.tickets[1];
    let net = 2 * px - fee(2 * px, 100);
    assert_eq!(net, 19_999_980_000);
    assert!(r.received < 2 * UNIT && r.received >= UNIT);
    assert_eq!(r.received * 100 + r.buy_fee + r.residual_cash, net);
    assert_eq!(balance(d, 1, CASH), 25 * UNIT + r.residual_cash);
    assert!(available(d, 1, CASH) >= 5 * UNIT);
    assert_eq!(total(d), initial);
}

#[test]
fn t09_both_prices_at_limits_can_still_fail_proportional_floor() {
    let d = &mut venue();
    let a = draft(SOL, ICP, true, UNIT, 1);
    apply(d, &a).unwrap();
    apply(
        d,
        &Action {
            amount: 95 * UNIT / 10,
            ..confirmation(a)
        },
    )
    .unwrap();
    d.markets[0].mark = 95 * UNIT;
    d.swap.marks[0] = 105 * UNIT / 10;
    d.swap.observed[0] = 3 * SECOND;
    release(d, 4 * SECOND);
    assert_eq!(d.swap.tickets[0].reason, FLOOR);
    assert_eq!(balance(d, 1, SOL), 2 * UNIT);
    assert_eq!(balance(d, 1, ICP), 0);
}

#[test]
fn t04_empty_destination_never_sells_and_fok_never_clamps() {
    for (stock, partial, need, expected) in [
        (0, true, 1, DECLINED),
        (UNIT, false, 1, DECLINED),
        (UNIT, true, UNIT + 1, DECLINED),
        (UNIT, true, UNIT - UNIT / 100, PARTIAL),
    ] {
        let d = &mut venue();
        d.swap.inventory[ICP as usize] = stock;
        let initial = total(d);
        stage(d, draft(SOL, ICP, partial, 2 * UNIT, need));
        d.swap.observed[0] = 3 * SECOND;
        release(d, 4 * SECOND);
        let r = d.swap.tickets[0];
        assert_eq!(r.status, expected);
        if expected == DECLINED {
            assert_eq!(balance(d, 1, SOL), 2 * UNIT);
            assert_eq!(r.consumed + r.received + r.buy_fee + r.sell_fee, 0);
        } else {
            assert_eq!(balance(d, 1, ICP), 99_800_199);
            assert!(r.consumed < UNIT);
        }
        assert_eq!(total(d), initial);
    }
    let d = &mut venue();
    let a = draft(CASH, SOL, false, 26 * UNIT, 1);
    apply(d, &a).unwrap();
    assert_eq!(apply(d, &confirmation(a)), Err(6));
    assert_eq!(balance(d, 1, CASH), 25 * UNIT);
}

#[test]
fn leg_caps_and_fee_ceiling_precede_settlement() {
    for (sell, buy, expected) in [
        (95 * UNIT - 1, 10 * UNIT, SLIPPAGE),
        (100 * UNIT, 105 * UNIT / 10 + 1, SLIPPAGE),
        (100 * UNIT, 10 * UNIT, FEE),
    ] {
        let d = &mut venue();
        let initial = total(d);
        d.markets[0].players[0].level = 1;
        stage(d, draft(SOL, ICP, false, 2 * UNIT, 1));
        d.markets[0].mark = sell;
        d.swap.marks[0] = buy;
        d.swap.observed[0] = 3 * SECOND;
        d.markets[0].players[0].level = 0;
        release(d, 4 * SECOND);
        assert_eq!(d.swap.tickets[0].reason, expected);
        assert_eq!(balance(d, 1, SOL), 2 * UNIT);
        assert_eq!(total(d), initial);
    }
}

#[test]
fn queue_priority_starts_at_consent_and_cannot_be_bought_by_a_draft() {
    let d = &mut venue();
    let a = draft(SOL, ICP, true, UNIT, UNIT - UNIT / 100);
    let b = Action {
        who: person(2),
        ..a
    };
    d.swap.inventory[ICP as usize] = UNIT;
    let initial = total(d);
    for action in [a, b, confirmation(b), confirmation(a)] {
        apply(d, &action).unwrap();
    }
    d.swap.observed[0] = 3 * SECOND;
    release(d, 4 * SECOND);
    assert_eq!(balance(d, 1, ICP), 0);
    assert_eq!(balance(d, 2, ICP), 99_800_199);
    assert_eq!(total(d), initial);
}

#[test]
fn all_routes_conserve_every_asset_independently_under_extreme_quotes() {
    for from in 0..ASSETS as u8 {
        for to in 0..ASSETS as u8 {
            if from == to {
                continue;
            }
            let d = &mut venue();
            d.swap.balances[0] = [25 * UNIT, UNIT, UNIT];
            let qty = balance(d, 1, from);
            let huge = quote(d, person(1), from, to, u64::MAX);
            assert!(huge.exhausted);
            let initial = total(d);
            let q = quote(d, person(1), from, to, qty);
            assert!(q.received > 0);
            stage(d, draft(from, to, true, qty, 1));
            d.swap.observed.fill(3 * SECOND);
            release(d, 4 * SECOND);
            assert_eq!(total(d), initial);
            let r = d.swap.tickets[0];
            assert_eq!(r.received, q.received);
            assert_eq!(r.consumed, q.consumed);
            assert_eq!(
                r.sell_fee + r.buy_fee,
                d.markets[0].treasury + d.markets[0].vault
            );
            assert!(r.consumed <= qty);
            if from != CASH && to != CASH {
                let fresh = gross(r.consumed, r.price_from) - r.sell_fee;
                let less = gross(r.consumed - 1, r.price_from);
                let spent = gross(r.received, r.price_to) + r.buy_fee;
                assert_eq!(spent + r.residual_cash, fresh);
                assert!(less - fee(less, 100) < spent);
            }
        }
    }
}

#[test]
fn exact_fee_inversion_matches_independent_atom_walk() {
    let mut inv = State::default().inventory;
    inv[ICP as usize] = 4000;
    for rate in [60, 70, 80, 90, 100] {
        for px in [
            UNIT,
            UNIT + 1,
            UNIT * 3 / 2,
            101 * UNIT + 500_001,
            100_000 * UNIT,
        ] {
            for budget in [1, 27, 998, 999, 1000, 1001, 1002, 10_000, 100_000_000] {
                let r = Receipt {
                    route: route(CASH, ICP, true),
                    staged: budget,
                    amount: budget,
                    price_to: px,
                    ..Default::default()
                };
                let expected = (1..=4000)
                    .rev()
                    .find(|&q| {
                        let g = gross(q, px);
                        g + fee(g, rate) <= budget
                    })
                    .unwrap_or(0);
                assert_eq!(plan(&inv, &r, rate).map_or(0, |p| p.received), expected);
            }
        }
    }
}

#[test]
fn t06_cancel_exits_a_later_unfinished_fetch_at_exactly_fifteen_seconds() {
    let a = draft(SOL, CASH, false, UNIT, 90 * UNIT);
    let d = &mut venue();
    stage(d, a);
    let created = confirmation(a).now;
    let fetch = Action {
        op: 90,
        key: 1,
        extra: 1,
        now: created + SECOND,
        ..Action::grant(person(3))
    };
    crate::oracle::apply(d, &fetch).unwrap();
    let cancel = Action {
        op: CANCEL,
        now: created + 15 * SECOND,
        ..a
    };
    assert_eq!(
        apply(
            d,
            &Action {
                now: cancel.now - 1,
                ..cancel
            }
        ),
        Err(9)
    );
    apply(d, &cancel).unwrap();
    assert_eq!(balance(d, 1, SOL), 2 * UNIT);
}

#[test]
fn reference_eth_to_icp_thin_depth_does_not_spend_prior_cash() {
    // Same prices and gross depth as the reference PocketIC trace.
    // The reference bought 199_800_199 atoms and reduced existing cash by
    // 1_999_991 atoms. The guarded version can only spend 1_998_000_000.
    let d = &mut venue();
    const ETH: u8 = 3;
    d.swap.balances[0][1] = UNIT;
    d.swap.marks[1] = 100 * UNIT;
    d.swap.inventory[ICP as usize] = 2 * UNIT;
    let initial = total(d);
    let a = draft(ETH, ICP, true, UNIT / 2, UNIT);
    let q = quote(d, person(1), ETH, ICP, UNIT / 2);
    assert_eq!((q.consumed, q.received), (20_000_000, 199_600_399));
    stage(d, a);
    d.swap.observed.fill(3 * SECOND);
    release(d, 4 * SECOND);
    let r = d.swap.tickets[0];
    assert_eq!(r.status, PARTIAL);
    assert_eq!((r.consumed, r.received), (q.consumed, q.received));
    assert_eq!(r.sell_fee, 2_000_000);
    assert_eq!(r.buy_fee, 1_996_003);
    assert_eq!(r.residual_cash, 7);
    assert_eq!(balance(d, 1, CASH), 25 * UNIT + 7);
    assert_eq!(total(d), initial);
}

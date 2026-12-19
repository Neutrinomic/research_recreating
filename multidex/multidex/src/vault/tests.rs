use super::*;

fn owner(i: u8) -> Principal {
    Principal::from_slice(&[i, 1])
}

fn fund(d: &mut Data) {
    d.markets[0].count = 2;
    for i in [0, 1] {
        let p = &mut d.markets[0].players[i];
        p.owner = owner(i as u8 + 1);
        p.cash = 3000 * UNIT;
        p.sol = 10 * UNIT;
    }
}

fn action(op: u8, key: u64, now: u64, amount: u64, price: u64, extra: u64) -> Action {
    Action {
        op,
        key,
        now,
        amount,
        price,
        extra,
        ..Action::grant(owner(1))
    }
}

fn tick(d: &mut Data, dispatch: u64, now: u64, mark: u64) {
    d.markets[0].last_tick_ns = now;
    d.markets[0].mark = mark * UNIT;
    on_tick(d, dispatch).unwrap();
}

fn totals(d: &Data) -> (u64, u64) {
    let m = &d.markets[0];
    let cash: u64 = m.players.iter().map(|p| p.cash).sum();
    let sol: u64 = m.players.iter().map(|p| p.sol).sum();
    assert_eq!(
        d.vault.accounts.iter().map(|p| p.shares).sum::<u64>(),
        d.vault.supply
    );
    (
        cash + m.vault + m.treasury + d.insurance.cash,
        sol + d.vault.sol + d.vault.treasury_sol,
    )
}

#[test]
fn bounded_storage() {
    assert!(std::mem::size_of::<State>() <= 12 * 1024);
}

#[test]
fn both_legs_stay_in_wallet_until_a_later_dispatch() {
    let mut d = Data::default();
    fund(&mut d);
    d.markets[0].vault = 5 * UNIT;
    let start = totals(&d);
    let r = action(DEPOSIT, 1, 10 * SECOND, 800 * UNIT, 2 * UNIT, 1000 * UNIT);
    apply(&mut d, &r).unwrap();
    assert_eq!(free(&d.markets[0], 1, 0), 2200 * UNIT);
    assert_eq!(free(&d.markets[0], 1, 1), 8 * UNIT);
    assert_eq!(apply(&mut d, &r), Err(REPLAY));
    assert_eq!(apply(&mut d, &Action { extra: 1, ..r }), Err(10));
    assert_eq!(apply(&mut d, &Action { key: 2, ..r }), Err(7));
    assert!(view(&d, owner(2)).requests.is_empty());
    assert_eq!(view(&d, owner(1)).requests[0].status, STAGED);
    tick(&mut d, r.now, r.now + SECOND, 100);
    assert_eq!(d.vault.supply, 0);
    assert_eq!(d.markets[0].players[0].cash, 3000 * UNIT);
    tick(&mut d, r.now + 1, r.now + 2 * SECOND, 100);
    let v = view(&d, owner(1));
    assert_eq!(v.requests[0].status, MINTED);
    assert_eq!(
        (v.cash, v.sol, v.value),
        (800 * UNIT, 2 * UNIT, 1000 * UNIT)
    );
    assert_eq!(v.cost_basis, 1000 * UNIT);
    assert_eq!(d.markets[0].treasury, 5 * UNIT);
    assert_eq!(d.markets[0].players[0].lp_cash, 0);
    assert_eq!(d.markets[0].players[0].lp_sol, 0);
    assert_eq!(apply(&mut d, &r), Err(REPLAY));
    assert_eq!(totals(&d), start);

    let burn = action(REDEEM, 2, r.now + 3 * SECOND, 1000 * UNIT, 0, 996 * UNIT);
    apply(&mut d, &burn).unwrap();
    let v = view(&d, owner(1));
    assert_eq!(
        (v.max_shares, v.held_shares, v.value),
        (0, 1000 * UNIT, 1000 * UNIT)
    );
    assert_eq!(apply(&mut d, &Action { key: 3, ..burn }), Err(7));
    tick(&mut d, burn.now + 1, burn.now + 1, 100);
    let v = view(&d, owner(1));
    assert_eq!((v.supply, v.cost_basis, v.nav, v.value), (0, 0, 0, 0));
    assert_eq!(v.requests[0].status, REDEEMED);
    assert_eq!(v.requests[0].cash, 79_680_000_000);
    assert_eq!(v.requests[0].sol, 199_200_000);
    assert_eq!(d.vault.treasury_sol, 800_000);
    assert_eq!(d.markets[0].treasury, 820_000_000);
    assert_eq!(apply(&mut d, &burn), Err(REPLAY));
    assert_eq!(totals(&d), start);
}

#[test]
fn expiry_is_inclusive_and_cancel_cannot_double_release() {
    let mut d = Data::default();
    fund(&mut d);
    let r = action(DEPOSIT, 1, SECOND, 1000 * UNIT, 0, UNIT);
    apply(&mut d, &r).unwrap();
    let cancel = action(CANCEL, 1, 4 * SECOND, 0, 0, 0);
    assert_eq!(
        apply(
            &mut d,
            &Action {
                now: cancel.now - 1,
                ..cancel
            }
        ),
        Err(9)
    );
    assert_eq!(
        apply(
            &mut d,
            &Action {
                who: owner(2),
                ..cancel
            }
        ),
        Err(8)
    );
    apply(&mut d, &cancel).unwrap();
    assert_eq!(apply(&mut d, &cancel), Err(REPLAY));
    assert_eq!(free(&d.markets[0], 1, 0), 3000 * UNIT);
    apply(
        &mut d,
        &Action {
            key: 2,
            now: 5 * SECOND,
            ..r
        },
    )
    .unwrap();
    tick(&mut d, 6 * SECOND, 305 * SECOND, 100);
    let v = view(&d, owner(1));
    assert_eq!(
        (v.requests[0].status, v.requests[1].status),
        (EXPIRED, CANCELLED)
    );
    assert_eq!(v.shares, 0);
    assert_eq!(free(&d.markets[0], 1, 0), 3000 * UNIT);
    assert_eq!(
        apply(
            &mut d,
            &Action {
                key: 2,
                now: 306 * SECOND,
                ..cancel
            }
        ),
        Err(REPLAY)
    );
}

#[test]
fn settlement_minimum_and_zero_nav_leave_all_funds_intact() {
    let mut d = Data::default();
    fund(&mut d);
    let r = action(DEPOSIT, 1, SECOND, 1000 * UNIT, UNIT, 1100 * UNIT);
    apply(&mut d, &r).unwrap();
    tick(&mut d, 2 * SECOND, 2 * SECOND, 99);
    let v = view(&d, owner(1));
    assert_eq!((v.requests[0].status, v.requests[0].reason), (REJECTED, 5));
    assert_eq!((v.supply, v.cash, v.sol, v.cost_basis), (0, 0, 0, 0));
    assert_eq!(free(&d.markets[0], 1, 0), 3000 * UNIT);
    assert_eq!(free(&d.markets[0], 1, 1), 10 * UNIT);
    apply(
        &mut d,
        &Action {
            key: 2,
            now: 3 * SECOND,
            extra: UNIT,
            ..r
        },
    )
    .unwrap();
    tick(&mut d, 4 * SECOND, 4 * SECOND, 100);
    apply(&mut d, &action(DEPOSIT, 3, 5 * SECOND, 0, UNIT, UNIT)).unwrap();
    d.insurance.arrears = 1100 * UNIT;
    tick(&mut d, 6 * SECOND, 6 * SECOND, 100);
    let v = view(&d, owner(1));
    assert_eq!((v.requests[0].status, v.requests[0].reason), (REJECTED, 17));
    assert_eq!(
        (v.supply, v.cash, v.sol, v.cost_basis),
        (1100 * UNIT, 1000 * UNIT, UNIT, 1100 * UNIT)
    );
    assert_eq!(free(&d.markets[0], 1, 1), 9 * UNIT);
}

#[test]
fn exit_and_deposit_are_independent_slots_and_price_in_acceptance_order() {
    let mut d = Data::default();
    fund(&mut d);
    let before = totals(&d);
    apply(&mut d, &action(DEPOSIT, 1, SECOND, 1000 * UNIT, 0, UNIT)).unwrap();
    tick(&mut d, 2 * SECOND, 2 * SECOND, 100);
    apply(&mut d, &action(REDEEM, 2, 3 * SECOND, 1000 * UNIT, 0, UNIT)).unwrap();
    apply(&mut d, &action(DEPOSIT, 3, 3 * SECOND, 0, UNIT, UNIT)).unwrap();
    assert_eq!(view(&d, owner(1)).requests.len(), 3);
    tick(&mut d, 4 * SECOND, 4 * SECOND, 100);
    let v = view(&d, owner(1));
    // Full redemption accepted first, so the second request must pass the
    // genesis minimum again. A fixed deposit-first pass would mint instead.
    assert_eq!(v.requests[1].status, REDEEMED);
    assert_eq!((v.requests[0].status, v.requests[0].reason), (REJECTED, 5));
    assert_eq!((v.supply, v.held_shares), (0, 0));
    assert_eq!(totals(&d), before);
}

#[test]
fn keys_survive_receipt_rollover_and_refuse_changed_intent() {
    let mut d = Data::default();
    fund(&mut d);
    for key in 1..=12 {
        let t = key * 5 * SECOND;
        apply(&mut d, &action(DEPOSIT, key, t, 1000 * UNIT, 0, UNIT)).unwrap();
        apply(&mut d, &action(CANCEL, key, t + 3 * SECOND, 0, 0, 0)).unwrap();
    }
    let v = view(&d, owner(1));
    assert_eq!(
        (v.next_key, v.requests.len(), v.requests[0].key),
        (13, 8, 12)
    );
    assert_eq!(
        apply(&mut d, &action(DEPOSIT, 1, SECOND, 1000 * UNIT, 0, UNIT)),
        Err(10)
    );
    assert_eq!(
        apply(&mut d, &action(DEPOSIT, 12, SECOND, 1000 * UNIT, 0, UNIT)),
        Err(REPLAY)
    );
    assert_eq!(
        apply(
            &mut d,
            &action(DEPOSIT, 12, SECOND, 1000 * UNIT, 0, 2 * UNIT)
        ),
        Err(10)
    );
}

#[test]
fn midpoint_cap_equal_and_one_atom_over_with_original_fee_rounding() {
    let p = Pool {
        cash: 700 * UNIT,
        sol_value: 300 * UNIT,
        assets: 1000 * UNIT,
        nav: 1000 * UNIT,
        supply: 1000 * UNIT,
    };
    // 900 / 1200 = 75%. The next atom worsens weight strictly past cap.
    assert!(p.mint(200 * UNIT, 0, false).is_ok());
    assert_eq!(p.mint(200 * UNIT + 1, 0, false), Err(14));
    assert!(p.multiplier(true, 200 * UNIT, 200 * UNIT) < p.multiplier(true, 0, 0));
    let p = Pool {
        cash: 850 * UNIT,
        sol_value: 150 * UNIT,
        ..p
    };
    assert_eq!(p.multiplier(false, 0, 0), 99_600_000);
    let p = Pool {
        cash: 875 * UNIT,
        sol_value: 125 * UNIT,
        ..p
    };
    assert_eq!(p.multiplier(false, 0, 0), UNIT);
    assert!(p.multiplier(false, 100 * UNIT, 100 * UNIT) < UNIT);
    let p = Pool {
        cash: 1100 * UNIT,
        sol_value: 0,
        assets: 1100 * UNIT,
        nav: 1100 * UNIT,
        ..p
    };
    assert!(p.mint(0, 500 * UNIT, false).is_ok());
    assert_eq!(p.mint(0, 500 * UNIT + 1, false), Err(14));
    assert_eq!(p.mint(0, 9 * UNIT, false), Err(5));
    assert!(p.mint(0, 9 * UNIT, true).is_ok());
    assert_eq!(p.mint(0, 1, true), Err(5));
}

#[test]
fn arrears_payout_preserves_integer_floor_across_full_range() {
    for h in 1..=15u64 {
        for nav in 1..=h {
            for burn in 1..=17 {
                let p = Pool {
                    cash: h,
                    sol_value: 0,
                    assets: h,
                    nav,
                    supply: 17,
                };
                let expected = 73 * burn * nav * 9960 / (17 * h * 10_000);
                assert_eq!(p.payout(73, burn), Ok(expected));
            }
        }
    }
    let hi = u64::MAX;
    let mut p = Pool {
        cash: hi,
        sol_value: 0,
        assets: hi,
        nav: hi,
        supply: hi,
    };
    assert_eq!(p.payout(hi, hi), Ok((hi as u128 * 9960 / 10_000) as u64));
    p.nav = hi / 2;
    assert_eq!(p.payout(hi, hi), Ok((p.nav as u128 * 9960 / 10_000) as u64));
    p.nav = 0;
    assert_eq!(p.payout(hi, hi), Err(17));
}

#[test]
fn vault_pricing_matches_pinned_motoko_math() {
    // The fixture driver calls the original arithmetic modules directly.
    // These comparisons do not assume loans can be taken from this LP vault.
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../reference/economics.json");
    let fixtures: serde_json::Value =
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let atoms = |x: &serde_json::Value| x.as_str().unwrap().parse::<u64>().unwrap();
    assert_eq!(
        fixtures["revision"],
        "087d668bfece20ccdc0646e284c55848b8d407ec"
    );
    assert_eq!(atoms(&fixtures["unit"]), UNIT);

    let deposits = fixtures["deposit"].as_array().unwrap();
    assert_eq!(deposits.len(), 5);
    for f in deposits {
        let factor =
            pricing::fee_multiplier(atoms(&f["weight"]) as u128, atoms(&f["target"]) as u128);
        let effective = ratio(atoms(&f["value"]), factor, UNIT).unwrap();
        let shares =
            pricing::mint_amount(effective, atoms(&f["supply"]), atoms(&f["nav"])).unwrap();
        let actual = serde_json::json!({"multiplier":factor.to_string(), "effective":effective.to_string(), "minted":shares.to_string()});
        assert_eq!(actual, f["expected"], "deposit {:?}", f["name"]);
    }

    let exits = fixtures["vault"].as_array().unwrap();
    assert_eq!(exits.len(), 6);
    for f in exits {
        assert_eq!(f["keepBps"], 9960);
        let pool = Pool {
            cash: atoms(&f["held"]),
            sol_value: 0,
            assets: atoms(&f["held"]),
            nav: atoms(&f["nav"]),
            supply: atoms(&f["supply"]),
        };
        let (balance, lock, total) = (
            atoms(&f["balance"]),
            atoms(&f["lock"]),
            atoms(&f["totalLocked"]),
        );
        let (cap, liquid) = pool.liquidity(balance, lock, total);
        let payout = pool.payout(pool.cash, cap).unwrap();
        let after = pool.lock_after_exit(balance, lock, total, cap);
        let actual = serde_json::json!({"capLp":cap.to_string(),"capUsd":liquid.to_string(),
            "payoutAtCap":payout.to_string(),"lockAfterExit":after.to_string()});
        assert_eq!(actual, f["expected"], "redemption {:?}", f["name"]);
    }
}

use super::*;

fn user(i: u8) -> Principal {
    Principal::from_slice(&[i, 1])
}
fn pool() -> Market {
    amm::empty(amm::price_at(0).unwrap(), 60, 3000).unwrap()
}
fn cmd(op: u8, id: u64) -> Command {
    Command {
        op,
        id,
        ..Command::default()
    }
}
fn mint(lower: i32, upper: i32, desired: [u64; 2]) -> Command {
    Command {
        lower,
        upper,
        desired,
        liquidity: 1,
        ..cmd(MINT, 0)
    }
}
fn run(p: &mut Portfolio, m: &mut Market, who: u8, c: Command) -> Effects {
    p.apply(m, user(who), c, 10, |_| false).unwrap()
}
fn denied(p: &mut Portfolio, m: &mut Market, who: u8, c: Command, code: u8) {
    let before = (*p, *m);
    assert_eq!(p.apply(m, user(who), c, 10, |_| false), Err(code));
    assert_eq!((*p, *m), before);
}

#[test]
fn rechain_round_trip_preserves_full_width_terms() {
    use cdk_rsx_rechain::block;
    let c = Command {
        liquidity: u128::MAX,
        other: user(1),
        order: 122,
        ..cmd(REDUCE, 1)
    };
    assert_eq!(
        block::decode::<Command>(&block::encode(&c).unwrap()).unwrap(),
        c
    );
    let t = Ticket {
        id: 12,
        order: 10,
        generation: 123,
        owner: user(1),
    };
    assert_eq!(
        block::decode::<Ticket>(&block::encode(&t).unwrap()).unwrap(),
        t
    );
}

#[test]
fn a5_mint_ceil_refund_and_burn_floor() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    let request = mint(-60, 60, [3000, 4000]);
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            liquidity: 1_001_551,
            ..request
        },
        SLIPPAGE,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            lower: -61,
            ..request
        },
        INVALID,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            upper: -60,
            ..request
        },
        INVALID,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            desired: [1, 0],
            ..request
        },
        INVALID,
    );
    let effect = run(&mut p, &mut m, 1, request);
    assert_eq!(
        (effect.id, effect.debit, effect.inventory_in, effect.payouts),
        (1, [3000, 4000], [3000, 3000], [0, 1000])
    );
    assert_eq!(p.get(1).unwrap().liquidity, 1_001_550);
    assert_eq!(m.active, 1_001_550);
    assert_eq!(
        p.preview(&m, 1).unwrap(),
        Preview {
            principal: [2999, 2999],
            income: [0; 2]
        }
    );
    let mut whole = p;
    let mut original = m;
    let exit = Command {
        liquidity: 1_001_550,
        ..cmd(REDUCE, 1)
    };
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            minimum: [3000, 0],
            ..exit
        },
        SLIPPAGE,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            liquidity: 1_001_551,
            ..exit
        },
        INVALID,
    );
    denied(&mut p, &mut m, 2, exit, POLICY);
    let full = run(&mut whole, &mut original, 1, exit);
    assert_eq!(full.inventory_out, [2999, 2999]);
    assert_eq!(full.inventory_out, full.payouts);
    assert_eq!(whole.get(1), None);
    for _ in 0..2 {
        let half = run(
            &mut p,
            &mut m,
            1,
            Command {
                liquidity: 500_775,
                ..exit
            },
        );
        assert_eq!(half.payouts, [1499, 1499]);
    }
    assert!(p.get(1).is_none());
    assert_eq!(m, pool());
    assert_eq!(p.preview(&m, 1), Err(NOT_FOUND));
}

#[test]
fn a4_fee_realization_does_not_tax_principal_or_repeat_income() {
    let mut p = Portfolio::empty();
    let mut m = amm::initial();
    // Model the fixture's exact seed as a test ID. Using 2996 on both
    // sides in mint creates a different liquidity amount.
    p.positions[0] = Position {
        id: 1,
        owner: user(1),
        lower: -60,
        upper: 60,
        liquidity: 1_000_000,
        ..Position::default()
    };
    p.highest_id = 1;
    p.ranges[0] = Range {
        lower: -60,
        upper: 60,
        liquidity: 1_000_000,
        ..Range::default()
    };
    let fill = amm::quote(m, true, 3015).unwrap();
    assert_eq!(fill.fee, 10);
    m = fill.next;
    let expected = Preview {
        principal: [5999, 0],
        income: [8, 0],
    };
    assert_eq!(p.preview(&m, 1), Ok(expected));
    assert_eq!(p.protocol, [0; 2]);
    let mut whole = p;
    let mut fresh = m;
    let exit = Command {
        liquidity: 1_000_000,
        ..cmd(REDUCE, 1)
    };
    assert_eq!(run(&mut whole, &mut fresh, 1, exit).payouts, [6007, 0]);
    assert_eq!(whole.protocol, [1, 0]);
    let first = run(&mut p, &mut m, 1, cmd(CLAIM, 1));
    assert_eq!(first.payouts, [8, 0]);
    assert_eq!(p.protocol, [1, 0]);
    assert_eq!(run(&mut p, &mut m, 1, cmd(CLAIM, 1)).payouts, [0, 0]);
    assert_eq!(run(&mut p, &mut m, 1, exit).payouts, [5999, 0]);
    assert_eq!(p.protocol, [1, 0]);
    let discharge = Command {
        other: user(8),
        ..cmd(DISCHARGE, 0)
    };
    let paid = run(&mut p, &mut m, 9, discharge);
    assert_eq!(
        (paid.beneficiary, paid.inventory_out, paid.payouts),
        (user(8), [1, 0], [1, 0])
    );
    assert_eq!(run(&mut p, &mut m, 9, discharge).payouts, [0, 0]);
}

#[test]
fn adjacent_ranges_and_shared_ticks_survive_independent_exits() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    // Equal amounts for these mirrored price intervals give equal liquidity.
    run(&mut p, &mut m, 1, mint(-60, 0, [0, 3000]));
    run(&mut p, &mut m, 2, mint(0, 60, [3000, 0]));
    let l = p.get(1).unwrap().liquidity;
    assert_eq!(p.get(2).unwrap().liquidity, l);
    assert_eq!(m.active, l);
    let shared = m.ticks().iter().find(|t| t.id == 0).unwrap();
    assert_eq!((shared.gross, shared.net), (2 * l, 0));
    run(
        &mut p,
        &mut m,
        1,
        Command {
            liquidity: l,
            ..cmd(REDUCE, 1)
        },
    );
    let retained = m.ticks().iter().find(|t| t.id == 0).unwrap();
    assert_eq!((retained.gross, retained.net), (l, l as i128));
    assert_eq!(m.active, l);
    run(
        &mut p,
        &mut m,
        2,
        Command {
            liquidity: l,
            ..cmd(REDUCE, 2)
        },
    );
    assert!(m.ticks().is_empty());
}

#[test]
fn new_liquidity_cannot_claim_old_fees_and_increase_preserves_old_earnings() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    run(&mut p, &mut m, 1, mint(-60, 60, [9000, 9000]));
    m = amm::quote(m, true, 4000).unwrap().next;
    let first = p.preview(&m, 1).unwrap().income;
    assert!(first[0] > 0 && first[1] == 0);
    run(&mut p, &mut m, 2, mint(-60, 60, [4000, 4000]));
    assert_eq!(p.preview(&m, 2).unwrap().income, [0; 2]);
    assert_eq!(p.preview(&m, 1).unwrap().income, first);
    let increase = Command {
        desired: [3000, 3000],
        liquidity: 1,
        ..cmd(INCREASE, 1)
    };
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            lower: -120,
            upper: 60,
            ..increase
        },
        CONFLICT,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            desired: [1, 0],
            ..increase
        },
        INVALID,
    );
    run(&mut p, &mut m, 1, increase);
    assert_eq!(p.get(1).unwrap().owed, first);
    assert_eq!(run(&mut p, &mut m, 1, cmd(CLAIM, 1)).payouts, first);
    assert_eq!(p.preview(&m, 1).unwrap().income, [0; 2]);
    assert_eq!(p.preview(&m, 2).unwrap().income, [0; 2]);
    assert_eq!(
        m.active,
        p.get(1).unwrap().liquidity + p.get(2).unwrap().liquidity
    );
}

#[test]
fn a_claiming_sibling_cannot_round_away_another_ids_share() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    for owner in [1, 2] {
        run(&mut p, &mut m, owner, mint(-60, 60, [3_000, 3_000]));
    }
    let mut paid = 0;
    for _ in 0..12 {
        let swap = amm::quote(m, true, 100).unwrap();
        assert_eq!(swap.fee, 1);
        m = swap.next;
        paid += run(&mut p, &mut m, 1, cmd(CLAIM, 1)).payouts[0];
    }
    assert_eq!(paid, 0);
    assert_eq!(run(&mut p, &mut m, 2, cmd(CLAIM, 2)).payouts, [4, 0]);
    assert_eq!(p.protocol, [1, 0]);
}

#[test]
fn impossible_delta_is_zero_but_a_real_wrap_keeps_accrual() {
    let mut m = pool();
    let old = [0, 0, u64::MAX - 4, u64::MAX];
    let new = [0, 0, 3, 0];
    m.growth0 = new;
    assert_eq!(growth_start(&m, 0, old, new), new);
    m.wraps[0] = 1;
    assert_eq!(growth_start(&m, 0, old, new), old);
    assert_eq!(amm::earned(old, new, 1), Some(8));
}

#[test]
fn spender_can_only_transfer_and_version_binds_after_revocation() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    run(&mut p, &mut m, 1, mint(-60, 60, [9000, 9000]));
    m = amm::quote(m, true, 3000).unwrap().next;
    let entitlement = p.preview(&m, 1).unwrap();
    assert!(entitlement.income[0] > 0);
    let approve = Command {
        other: user(2),
        ..cmd(APPROVE, 1)
    };
    run(&mut p, &mut m, 1, approve);
    let transfer = Command {
        other: user(3),
        order: 1,
        ..cmd(TRANSFER, 1)
    };
    denied(&mut p, &mut m, 2, cmd(CLAIM, 1), POLICY);
    denied(
        &mut p,
        &mut m,
        2,
        Command {
            liquidity: 1,
            ..cmd(REDUCE, 1)
        },
        POLICY,
    );
    denied(&mut p, &mut m, 4, transfer, POLICY);
    for blocked in [1, 2, 3] {
        assert_eq!(
            p.apply(&mut m, user(2), transfer, 10, |x| x == user(blocked)),
            Err(POLICY)
        );
    }
    run(&mut p, &mut m, 1, cmd(APPROVE, 1));
    denied(&mut p, &mut m, 2, transfer, POLICY);
    run(&mut p, &mut m, 1, approve);
    denied(&mut p, &mut m, 2, transfer, CONFLICT);
    let changed = run(
        &mut p,
        &mut m,
        2,
        Command {
            order: 3,
            ..transfer
        },
    );
    assert_eq!(changed.beneficiary, user(3));
    assert_eq!(p.get(1).unwrap().approved, Principal::anonymous());
    assert_eq!(p.page(Some(user(1)), 0, 10), vec![]);
    assert_eq!(p.page(Some(user(3)), 0, 10), vec![p.get(1).unwrap()]);
    denied(&mut p, &mut m, 1, cmd(CLAIM, 1), POLICY);
    assert_eq!(
        run(&mut p, &mut m, 3, cmd(CLAIM, 1)).payouts,
        entitlement.income
    );
}

#[test]
fn recycled_slots_never_recycle_an_id_or_break_paging() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    let c = mint(-60, 60, [3000, 3000]);
    for _ in 0..SLOTS {
        run(&mut p, &mut m, 1, c);
    }
    denied(&mut p, &mut m, 1, c, BUSY);
    let liquidity = p.get(1).unwrap().liquidity;
    run(
        &mut p,
        &mut m,
        1,
        Command {
            liquidity,
            ..cmd(REDUCE, 1)
        },
    );
    assert_eq!(run(&mut p, &mut m, 1, c).id, 65);
    assert_eq!(p.page(None, 0, u8::MAX).len(), 32);
    let tail = p.page(None, 62, 3);
    assert_eq!(tail.iter().map(|p| p.id).collect::<Vec<_>>(), [63, 64, 65]);
    assert!(p.get(1).is_none());
}

fn upper() -> (Portfolio, Market) {
    let mut m = pool();
    let mut p = Portfolio::empty();
    run(&mut p, &mut m, 1, mint(60, 180, [6000, 0]));
    let action = Command {
        limit: 120,
        ..cmd(PLACE, 1)
    };
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            limit: 60,
            ..action
        },
        INVALID,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            limit: 181,
            ..action
        },
        INVALID,
    );
    let order = run(&mut p, &mut m, 1, action);
    assert_eq!((order.order, order.state), (1, RESTING));
    (p, m)
}

fn order(op: u8, id: u64, order: u64) -> Command {
    Command {
        order,
        ..cmd(op, id)
    }
}
fn execute(t: Ticket) -> Command {
    Command {
        liquidity: t.generation.into(),
        ..order(EXECUTE, t.id, t.order)
    }
}

#[test]
fn a6_interior_does_not_fill_then_bounce_cancel_and_ignore_stale_exit() {
    let (mut p, mut m) = upper();
    let cancel = order(CANCEL, 1, 1);
    denied(&mut p, &mut m, 2, cancel, POLICY);
    denied(&mut p, &mut m, 1, Command { order: 2, ..cancel }, LOCKED);
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            limit: 100,
            ..cmd(PLACE, 1)
        },
        LOCKED,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            liquidity: 1,
            ..cmd(REDUCE, 1)
        },
        LOCKED,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            desired: [10, 0],
            ..cmd(INCREASE, 1)
        },
        LOCKED,
    );
    run(
        &mut p,
        &mut m,
        1,
        Command {
            other: user(2),
            ..cmd(APPROVE, 1)
        },
    );
    denied(
        &mut p,
        &mut m,
        2,
        Command {
            other: user(3),
            ..order(TRANSFER, 1, 1)
        },
        LOCKED,
    );
    p.after_trade(120, |_| false);
    assert_eq!(p.get(1).unwrap().state, RESTING);
    let fill = amm::quote(m, false, 20_000).unwrap();
    m = fill.next;
    assert!(m.tick >= 180);
    p.after_trade(m.tick, |x| x == user(1));
    assert_eq!(p.next_order(), None);
    p.after_trade(m.tick, |_| false);
    assert_eq!(p.next_order(), Some((1, 1)));
    denied(&mut p, &mut m, 1, cancel, LOCKED);
    let ticket = p.begin(500).unwrap();
    assert_eq!(p.get(1).unwrap().state, EXECUTING);
    let income = p.preview(&m, 1).unwrap().income;
    assert!(income[1] > 0);
    assert_eq!(run(&mut p, &mut m, 1, cmd(CLAIM, 1)).payouts, income);
    m = amm::quote(m, true, 10).unwrap().next;
    assert_eq!(m.tick, 179);
    p.after_trade(m.tick, |_| false);
    let before = m;
    let bounced = run(&mut p, &mut m, 1, execute(ticket));
    assert_eq!((bounced.payouts, bounced.state), ([0; 2], RESTING));
    assert_eq!(m, before);
    denied(&mut p, &mut m, 1, execute(ticket), CONFLICT);
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            minimum: [1000, 0],
            ..cancel
        },
        SLIPPAGE,
    );
    let expected = p.preview(&m, 1).unwrap();
    let result = run(&mut p, &mut m, 1, cancel);
    assert_eq!(result.state, CANCELED);
    assert_eq!(
        result.payouts,
        std::array::from_fn(|i| expected.principal[i] + expected.income[i])
    );
    assert_eq!(p.get(1), None);
    assert_eq!(m.active, 0);
    assert!(m.ticks().is_empty());
    denied(&mut p, &mut m, 1, execute(ticket), NOT_FOUND);
    denied(&mut p, &mut m, 1, cancel, NOT_FOUND);
}

#[test]
fn lower_converts_strictly_below_far_boundary_and_executes_once() {
    let mut m = pool();
    let mut p = Portfolio::empty();
    run(&mut p, &mut m, 1, mint(-180, -60, [0, 6000]));
    let place = Command {
        limit: -180,
        ..cmd(PLACE, 1)
    };
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            limit: -60,
            ..place
        },
        INVALID,
    );
    run(&mut p, &mut m, 1, place);
    p.after_trade(-180, |_| false);
    assert_eq!(p.next_order(), None);
    m = amm::quote(m, true, 20_000).unwrap().next;
    p.after_trade(m.tick, |_| false);
    let c = order(EXECUTE, 1, 1);
    assert_eq!(p.apply(&mut m, user(1), c, 10, |_| true), Err(POLICY));
    let paid = run(&mut p, &mut m, 1, c);
    assert_eq!(paid.state, FILLED);
    assert!(paid.payouts[0] > 6000);
    assert_eq!(paid.payouts[1], 0);
    assert!(p.get(1).is_none());
    denied(&mut p, &mut m, 1, c, NOT_FOUND);
}

#[test]
fn watchdog_rejects_stale_generations_and_releases_failed_locks() {
    let (mut p, mut m) = upper();
    m = amm::quote(m, false, 20_000).unwrap().next;
    p.after_trade(m.tick, |_| false);
    let one = p.begin(0).unwrap();
    let t1 = p.get(1).unwrap().retry_at;
    assert_eq!(t1, 9_000_000_000);
    assert_eq!(p.begin(t1 - 1), Err(BUSY));
    let two = p.begin(t1).unwrap();
    assert_ne!(one.generation, two.generation);
    assert_eq!(p.fail(one), Err(CONFLICT));
    denied(&mut p, &mut m, 1, execute(one), CONFLICT);
    let t2 = p.get(1).unwrap().retry_at;
    assert_eq!(t2 - t1, 18_000_000_000);
    assert_eq!(p.begin(t2 - 1), Err(BUSY));
    let three = p.begin(t2).unwrap();
    let mut failed = p;
    failed.fail(three).unwrap();
    assert_eq!(failed.get(1).unwrap().state, FAILED);
    let t3 = p.get(1).unwrap().retry_at;
    assert_eq!(t3 - t2, 35_000_000_000);
    assert_eq!(p.begin(t3 - 1), Err(BUSY));
    assert_eq!(p.begin(t3).unwrap().generation, 0);
    assert_eq!(p.get(1).unwrap().state, FAILED);
    assert!(p.next_order().is_none());
    denied(&mut p, &mut m, 1, execute(three), CONFLICT);
    let left = p.get(1).unwrap().liquidity;
    assert!(
        run(
            &mut p,
            &mut m,
            1,
            Command {
                liquidity: left,
                ..cmd(REDUCE, 1)
            }
        )
        .payouts[1]
            > 0
    );
}

#[test]
fn simultaneous_limit_keys_remain_distinct_and_disable_does_not_burn() {
    let (mut p, mut m) = upper();
    run(&mut p, &mut m, 2, mint(60, 180, [6000, 0]));
    run(
        &mut p,
        &mut m,
        2,
        Command {
            limit: 120,
            ..cmd(PLACE, 2)
        },
    );
    m = amm::quote(m, false, 30_000).unwrap().next;
    p.after_trade(m.tick, |_| false);
    assert_eq!(p.next_order(), Some((2, 2)));
    denied(&mut p, &mut m, 1, order(EXECUTE, 1, 1), CONFLICT);
    let t = p.begin(10).unwrap();
    let unchanged = m;
    p.set_orders_enabled(false);
    assert_eq!(m, unchanged);
    assert_eq!(p.next_order(), None);
    for id in [1, 2] {
        assert_eq!(p.get(id).unwrap().state, DISABLED);
        assert!(p.get(id).unwrap().liquidity > 0);
    }
    denied(&mut p, &mut m, 2, execute(t), CONFLICT);
    let new = Command {
        limit: 100,
        ..cmd(PLACE, 2)
    };
    denied(&mut p, &mut m, 2, new, POLICY);
    p.set_orders_enabled(true);
    let second = run(&mut p, &mut m, 2, new);
    assert_eq!(second.order, 3);
    denied(&mut p, &mut m, 2, order(CANCEL, 2, 2), LOCKED);
}

#[test]
fn invalid_command_fields_cannot_change_semantics_or_anonymously_take_funds() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    let c = mint(-60, 60, [9000, 9000]);
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            other: user(2),
            ..c
        },
        INVALID,
    );
    denied(&mut p, &mut m, 1, Command { order: 99, ..c }, INVALID);
    assert_eq!(
        p.apply(&mut m, Principal::anonymous(), c, 0, |_| false),
        Err(POLICY)
    );
    run(&mut p, &mut m, 1, c);
    denied(&mut p, &mut m, 1, cmd(TRANSFER, 1), POLICY);
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            other: Principal::management_canister(),
            ..cmd(TRANSFER, 1)
        },
        POLICY,
    );
    denied(
        &mut p,
        &mut m,
        1,
        Command {
            liquidity: 10,
            ..cmd(CLAIM, 1)
        },
        INVALID,
    );
}

fn apply_inventory(inventory: &mut [u64; 2], e: Effects) {
    for (i, balance) in inventory.iter_mut().enumerate() {
        assert_eq!(
            e.debit[i] + e.inventory_out[i],
            e.inventory_in[i] + e.payouts[i]
        );
        *balance = balance
            .checked_add(e.inventory_in[i])
            .unwrap()
            .checked_sub(e.inventory_out[i])
            .unwrap();
    }
}

fn verify_all_claims(mut p: Portfolio, mut m: Market, mut inventory: [u64; 2]) {
    // Reconstruct tick ownership independently of the swap table. Then
    // actually liquidate each position against the same snapshot.
    let mut ticks = std::collections::BTreeMap::<i32, (u128, i128)>::new();
    let live = p.page(None, 0, 32);
    let mut active = 0;
    for position in &live {
        let l = position.liquidity;
        if (position.lower..position.upper).contains(&m.tick) {
            active += l;
        }
        let lower = ticks.entry(position.lower).or_default();
        lower.0 += l;
        lower.1 += l as i128;
        let upper = ticks.entry(position.upper).or_default();
        upper.0 += l;
        upper.1 -= l as i128;
    }
    assert_eq!(m.active, active);
    assert_eq!(m.ticks().len(), ticks.len());
    for tick in m.ticks() {
        assert_eq!(ticks[&tick.id], (tick.gross, tick.net));
    }
    for position in live {
        let c = Command {
            liquidity: position.liquidity,
            ..cmd(REDUCE, position.id)
        };
        let exit = p.apply(&mut m, position.owner, c, 1, |_| false).unwrap();
        apply_inventory(&mut inventory, exit);
    }
    let discharge = Command {
        other: user(8),
        ..cmd(DISCHARGE, 0)
    };
    apply_inventory(&mut inventory, run(&mut p, &mut m, 9, discharge));
    assert_eq!(m.active, 0);
    assert!(m.ticks().is_empty());
}

#[test]
fn overlaid_ranges_remain_funded_through_256_mixed_steps() {
    let mut p = Portfolio::empty();
    let mut m = pool();
    let mut inventory = [0; 2];
    let bounds = [
        (-60, 60),
        (-180, -60),
        (60, 180),
        (-600, 600),
        (-60, 60),
        (-300, -180),
    ];
    for (i, (a, b)) in bounds.into_iter().enumerate() {
        let e = run(&mut p, &mut m, i as u8 + 1, mint(a, b, [10_000; 2]));
        apply_inventory(&mut inventory, e);
    }
    let mut seed = 0x4071_b4e2_4671_u64;
    let mut completed = 0;
    for i in 0..256 {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let id = (seed >> 32) % 6 + 1;
        let left = seed >> 63 != 0;
        if let Some(fill) = amm::quote(m, left, 100 + (seed % 16_384)) {
            m = fill.next;
            inventory[usize::from(!left)] += fill.used;
            let out = usize::from(left);
            inventory[out] = inventory[out].checked_sub(fill.gross).unwrap();
            completed += 1;
        }
        let c = if i % 13 == 0 {
            Some(Command {
                desired: [1500; 2],
                liquidity: 1,
                ..cmd(INCREASE, id)
            })
        } else if i % 7 == 0 {
            Some(Command {
                liquidity: p.get(id).unwrap().liquidity / 10,
                ..cmd(REDUCE, id)
            })
        } else if i % 3 == 0 {
            Some(cmd(CLAIM, id))
        } else {
            None
        };
        if let Some(c) = c {
            let effect = run(&mut p, &mut m, id as u8, c);
            apply_inventory(&mut inventory, effect);
        }
        verify_all_claims(p, m, inventory);
    }
    assert!(completed > 128);
}

#[test]
fn batch_income_counts_each_live_id_once_and_preserves_input_order() {
    let mut m = pool();
    let mut p = Portfolio::empty();
    for i in [1, 2] {
        run(&mut p, &mut m, i, mint(-60, 60, [9000, 9000]));
    }
    m = amm::quote(m, false, 6000).unwrap().next;
    let before = p;
    let one = p.preview(&m, 1).unwrap().income;
    let two = p.preview(&m, 2).unwrap().income;
    assert!(one[1] > 0 && two[1] > 0);
    let batch = p.batch_income(&m, &[2, 2, 99, 1, 1]).unwrap();
    assert_eq!(batch.rows, vec![(2, two), (99, [0; 2]), (1, one)]);
    assert_eq!(batch.totals, [0, one[1] + two[1]]);
    assert_eq!(p.batch_income(&m, &[1; SLOTS + 1]), Err(INVALID));
    assert_eq!(p, before);
}

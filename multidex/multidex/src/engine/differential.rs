//! Execution checks using the reference implementation and independent ledgers.
//! None of these tests relies on the operator-facing gateway or a simulated UI.
use super::*;

fn owner(id: u8) -> Principal {
    Principal::from_slice(&[id, 1])
}

fn order(id: u8, key: u64, now: u64) -> Action {
    Action {
        op: PLACE,
        key,
        amount: UNIT,
        price: 100 * UNIT,
        now,
        ..Action::grant(owner(id))
    }
}

fn accept(state: &mut Box<Data>, action: Action) {
    *state = decide(state, &action).expect("accepted action");
}

fn funded_players(n: u8) -> Box<Data> {
    let mut state = Box::new(Data::default());
    for id in 1..=n {
        accept(&mut state, Action::grant(owner(id)));
    }
    state
}

#[test]
fn receipts_are_private_canonical_and_survive_cancel() {
    let mut state = funded_players(2);
    let intent = Action {
        extra: 10 * SECOND,
        ..order(1, 7, SECOND)
    };
    accept(&mut state, intent);
    // A second principal has its own request namespace, even with the same key.
    accept(
        &mut state,
        Action {
            who: owner(2),
            ..intent
        },
    );
    let mut ids = Vec::new();
    for id in 1..=2 {
        let s = snapshot(&state, OPEN, owner(id), 2 * SECOND);
        assert!(s.book.is_empty());
        assert_eq!(s.orders.len(), 1);
        assert_eq!(s.orders[0].key, 7);
        assert_eq!(s.orders[0].deadline_ns, intent.extra);
        assert_eq!(s.held_cash, 100 * UNIT + UNIT / 10);
        ids.push(s.orders[0].id);
    }
    assert_ne!(ids[0], ids[1]);
    let anonymous = snapshot(&state, OPEN, Principal::anonymous(), 2 * SECOND);
    assert!(!anonymous.member);
    assert!(anonymous.orders.is_empty());
    assert_eq!((anonymous.held_cash, anonymous.cash), (0, 0));

    let cancellation = Action {
        op: CANCEL,
        key: ids[0],
        now: 4 * SECOND,
        ..Action::grant(owner(1))
    };
    let other = Action {
        who: owner(2),
        ..cancellation
    };
    assert_eq!(decide(&state, &other).err(), Some(8));
    let early = Action {
        now: cancellation.now - 1,
        ..cancellation
    };
    assert_eq!(decide(&state, &early).err(), Some(9));
    accept(&mut state, cancellation);
    assert_eq!(decide(&state, &cancellation).err(), Some(REPLAY));
    // A receipt reflects the original intent even after the absolute cutoff.
    let retry = Action {
        now: 12 * SECOND,
        ..intent
    };
    assert_eq!(decide(&state, &retry).err(), Some(REPLAY));
    for changed in [
        Action {
            amount: UNIT + 1,
            ..retry
        },
        Action {
            price: 99 * UNIT,
            ..retry
        },
        Action { side: 1, ..retry },
        Action { extra: 0, ..retry },
        Action {
            op: WITHDRAW,
            ..retry
        },
    ] {
        assert_eq!(decide(&state, &changed).err(), Some(10));
    }
    let s = snapshot(&state, OPEN, owner(1), 4 * SECOND);
    assert_eq!(
        (s.cash, s.held_cash, s.orders[0].status),
        (GRANT_SIZE, 0, CANCELED)
    );
    assert_eq!(
        snapshot(&state, OPEN, owner(2), 4 * SECOND).orders[0].status,
        STAGED
    );
}

#[test]
fn dispatch_must_follow_placement_and_execution_must_precede_deadline() {
    let submitted = 20 * SECOND;
    let deadline = submitted + 5 * SECOND;
    for (dispatch, apply, status) in [
        (submitted - 1, submitted + SECOND, STAGED),
        (submitted, submitted + SECOND, STAGED),
        (submitted + 1, deadline - 1, FILLED),
        (submitted + 1, deadline, EXPIRED),
        (submitted + 1, deadline + 1, EXPIRED),
    ] {
        let mut state = funded_players(1);
        accept(
            &mut state,
            Action {
                extra: deadline,
                ..order(1, 1, submitted)
            },
        );
        tick(&mut state, OPEN, apply, dispatch, 100 * UNIT).unwrap();
        let m = &state.markets[0];
        let t = &m.orders[0];
        assert_eq!(t.status, status, "dispatch={dispatch} application={apply}");
        assert_eq!(m.fills, u64::from(status == FILLED));
        assert_eq!(
            held(m, 1, 0),
            if status == STAGED {
                100 * UNIT + UNIT / 10
            } else {
                0
            }
        );
        if status != FILLED {
            assert_eq!((m.players[0].cash, m.players[0].sol), (GRANT_SIZE, 0));
        }
    }
}

#[test]
fn expiring_maker_cannot_trade_at_cutoff_even_before_cleanup_runs() {
    let mut state = funded_players(2);
    accept(
        &mut state,
        Action {
            op: DEPOSIT,
            side: 1,
            amount: UNIT,
            key: 1,
            ..Action::grant(owner(1))
        },
    );
    let deadline = 6 * SECOND;
    accept(
        &mut state,
        Action {
            side: 1,
            extra: deadline,
            ..order(1, 2, SECOND)
        },
    );
    tick(&mut state, OPEN, 2 * SECOND, 2 * SECOND, 99 * UNIT).unwrap();
    assert_eq!(state.markets[0].orders[0].status, RESTING);
    accept(&mut state, order(2, 1, 3 * SECOND));
    tick(&mut state, OPEN, deadline, 4 * SECOND, 101 * UNIT).unwrap();
    let m = &state.markets[0];
    assert_eq!(m.fills, 0);
    assert_eq!((m.orders[0].status, m.orders[1].status), (EXPIRED, RESTING));
    assert_eq!(m.players[0].sol, UNIT);
}

#[test]
fn admission_and_holds_round_up_independently() {
    let mut state = funded_players(1);
    // 0.1 × 99.99999999 is 0.1 atom short of 10. The reference
    // rounds admission up, then reserves a separately rounded fee.
    let intent = Action {
        amount: UNIT / 10,
        price: 100 * UNIT - 1,
        ..order(1, 1, SECOND)
    };
    let below = Action {
        price: 100 * UNIT - 10,
        ..intent
    };
    assert_eq!(decide(&state, &below).err(), Some(5));
    accept(&mut state, intent);
    assert_eq!(held(&state.markets[0], 1, 0), 10 * UNIT + UNIT / 100);
    accept(
        &mut state,
        Action {
            price: 100 * UNIT + 1,
            key: 2,
            ..intent
        },
    );
    assert_eq!(
        held(&state.markets[0], 1, 0),
        20 * UNIT + 2 * (UNIT / 100) + 2
    );
}

fn atoms(value: &serde_json::Value) -> u64 {
    value.as_str().unwrap().parse().unwrap()
}

fn run_reference_case(case: &serde_json::Value) -> serde_json::Value {
    use serde_json::json;
    let mut m = fresh(0);
    // Upstream feeds resting rows straight to the matching module. Duplicate
    // this precondition and remove synthetic dealer depth on both sides.
    m.dealer_cash = 0;
    m.dealer_sol = 0;
    for (id, role) in [(1, "maker"), (2, "taker")] {
        assert_eq!(register(&mut m, owner(id)).unwrap(), id);
        let wallet = &case[role];
        let p = &mut m.players[id as usize - 1];
        p.cash = atoms(&wallet["cash"]);
        p.sol = atoms(&wallet["sol"]);
        p.level = wallet["level"].as_u64().unwrap().try_into().unwrap();
    }
    let side = match case["side"].as_str().unwrap() {
        "buy" => 0,
        "sell" => 1,
        _ => panic!("unknown side"),
    };
    let book = case["book"].as_array().unwrap();
    for (i, row) in book.iter().enumerate() {
        m.orders[i] = Ticket {
            owner: 1,
            key: i as u64 + 1,
            side: 1 - side,
            quantity: atoms(&row["quantity"]),
            price: atoms(&row["price"]),
            status: RESTING,
            created_ns: SECOND,
            ..Ticket::default()
        };
    }
    m.tickets = book.len().try_into().unwrap();
    let taker = Action {
        side,
        amount: atoms(&case["quantity"]),
        price: atoms(&case["price"]),
        ..order(2, 1, 2 * SECOND)
    };
    if case["kind"] == "limit" {
        place(&mut m, 2, &taker, 0).unwrap();
    } else {
        // These are matching vectors, not public admission tests. The Motoko
        // engine accepts both a book-relative band and an absolute bound.
        // Translate those to the effective absolute price consumed by RSX.
        // This includes zero slippage and tight-wallet inputs that the APIs
        // would refuse at staging. Exercise the admission guards separately.
        let slip = atoms(&case["slippage"]);
        let prices = book.iter().map(|row| atoms(&row["price"]));
        let price = if side == 0 {
            let best = prices.min().unwrap();
            taker
                .price
                .min((u128::from(best) * u128::from(UNIT + slip) / u128::from(UNIT)) as u64)
        } else {
            let best = prices.max().unwrap();
            taker
                .price
                .max((u128::from(best) * u128::from(UNIT - slip)).div_ceil(u128::from(UNIT)) as u64)
        };
        m.orders[book.len()] = Ticket {
            kind: match case["kind"].as_str().unwrap() {
                "market" => 1,
                "fok" => 2,
                _ => panic!("unsupported reference kind"),
            },
            owner: 2,
            key: taker.key,
            side,
            quantity: taker.amount,
            price,
            status: STAGED,
            created_ns: taker.now,
            ..Ticket::default()
        };
        m.tickets += 1;
    }
    release(&mut m, 3 * SECOND, 3 * SECOND);
    let incoming = m.orders[book.len()];
    let makers = &m.orders[..book.len()];
    let remaining: Vec<_> = makers
        .iter()
        .map(|t| {
            if t.status == RESTING {
                t.quantity - t.filled
            } else {
                0
            }
            .to_string()
        })
        .collect();
    let wallet = |p: Player, fee: u64| json!({"cash":p.cash.to_string(),"sol":p.sol.to_string(),"fee":fee.to_string()});
    let trades: Vec<_> = m.trades[..m.fills as usize]
        .iter()
        .map(|t| {
            assert_eq!((t.buyer, t.seller), if side == 0 { (2, 1) } else { (1, 2) });
            json!({"price":t.price.to_string(),"quantity":t.quantity.to_string()})
        })
        .collect();
    json!({
        "maker":wallet(m.players[0],makers.iter().map(|t|t.fee).sum()),
        "taker":wallet(m.players[1],incoming.fee),
        "vault":m.vault.to_string(),
        "treasury":m.treasury.to_string(),
        "filled":incoming.filled.to_string(),
        "remaining":(incoming.quantity-incoming.filled).to_string(),
        "book":remaining,
        "trades":trades,
    })
}

#[test]
fn matching_agrees_with_pinned_motoko_engine() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../reference/economics.json");
    let fixtures: serde_json::Value =
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(
        fixtures["revision"],
        "087d668bfece20ccdc0646e284c55848b8d407ec"
    );
    assert_eq!(atoms(&fixtures["unit"]), UNIT);
    let mut count = 0;
    for case in fixtures["spot"].as_array().unwrap() {
        assert_eq!(
            run_reference_case(case),
            case["expected"],
            "case {:?}",
            case["name"]
        );
        count += 1;
    }
    assert_eq!(count, 21, "unexpected number of reference spot scenarios");
}

fn verify_ledger(m: &Market, external: [i128; 2]) {
    let mut totals = [
        (m.dealer_cash + m.treasury + m.vault) as i128,
        m.dealer_sol as i128,
    ];
    let mut fees = 0;
    let mut locks = [[0u64; 2]; SEATS];
    for t in &m.orders[..m.tickets as usize] {
        assert!(t.filled <= t.quantity);
        assert_eq!(t.filled == t.quantity, t.status == FILLED);
        fees += t.fee;
        if t.status == STAGED {
            assert_eq!(t.filled, 0);
            let budget = if t.side == 0 {
                let notional = (t.quantity as u128 * t.price as u128).div_ceil(100_000_000);
                (notional + (notional * 100).div_ceil(100_000)) as u64
            } else {
                t.quantity
            };
            locks[t.owner as usize - 1][t.side as usize] += budget;
        }
    }
    assert_eq!(fees, m.vault + m.treasury);
    for (index, p) in m.players[..m.count as usize].iter().enumerate() {
        for (asset, balance) in [p.cash, p.sol].into_iter().enumerate() {
            let locked = locks[index][asset];
            assert!(locked <= balance);
            assert_eq!(free(m, index as u8 + 1, asset as u8), balance - locked);
            totals[asset] += i128::from(balance);
        }
    }
    assert_eq!(totals, external);
}

#[test]
fn mixed_paths_conserve_cash_and_sol_and_never_spend_other_holds() {
    // Reproducible across hosts, including the failing action index and seed.
    let mut total_fills = 0;
    let mut refused = 0;
    let mut expired_count = 0;
    for seed in 1u64..=16 {
        let mut random = seed;
        let mut sample = |range| {
            random = random.wrapping_mul(6364136223846793005).wrapping_add(1);
            (random >> 32) % range
        };
        let mut state = funded_players(4);
        let mut external = [
            (state.markets[0].dealer_cash + 4 * GRANT_SIZE) as i128,
            state.markets[0].dealer_sol as i128,
        ];
        for k in 1..=256 {
            let id = 1 + sample(4u64) as u8;
            let now = k * SECOND;
            let mut action = order(id, k, now);
            action.side = sample(2) as u8;
            action.amount = UNIT / 8 + sample(UNIT);
            action.price = 98 * UNIT + sample(4 * UNIT);
            match sample(10) {
                0 | 1 => action.op = TICK,
                2 => action.op = DEPOSIT,
                3 => action.op = WITHDRAW,
                4 => {
                    action.op = CANCEL;
                    action.key = 1 + sample(u64::from(state.markets[0].tickets).max(1));
                }
                5 | 6 => action.extra = now + (1 + sample(8)) * SECOND,
                _ => {}
            }
            if action.op != PLACE {
                if action.op != TICK {
                    action.price = 0;
                }
                if matches!(action.op, CANCEL | TICK) {
                    action.side = 0;
                    action.amount = 0;
                }
                if action.op == TICK {
                    action.key = 0;
                }
            }
            match decide(&state, &action) {
                Ok(next) => {
                    if matches!(action.op, DEPOSIT | WITHDRAW) {
                        let sign = if action.op == DEPOSIT { 1 } else { -1 };
                        external[action.side as usize] += sign * i128::from(action.amount);
                    }
                    if matches!(action.op, PLACE | DEPOSIT | WITHDRAW) {
                        assert_eq!(
                            decide(&next, &action).err(),
                            Some(REPLAY),
                            "seed {seed}, action {k}"
                        );
                    }
                    let before = &state.markets[0];
                    let after = &next.markets[0];
                    for (i, t) in before.orders[..before.tickets as usize].iter().enumerate() {
                        assert!(after.orders[i].filled >= t.filled);
                        if t.deadline_ns != 0 && now >= t.deadline_ns {
                            assert_eq!(
                                after.orders[i].filled, t.filled,
                                "late fill at seed {seed}, action {k}"
                            );
                        }
                    }
                    state = next;
                }
                Err(5 | 6 | 7 | 8 | 9 | 16 | REPLAY) => refused += 1,
                Err(code) => panic!("seed {seed}, action {k}: unexpected refusal {code}"),
            }
            verify_ledger(&state.markets[0], external);
        }
        let m = &state.markets[0];
        expired_count += m.orders.iter().filter(|t| t.status == EXPIRED).count();
        total_fills += m.fills;
    }
    assert!(total_fills > 100 && refused > 100 && expired_count > 100);
    eprintln!(
        "4096 generated actions, {total_fills} fills, {refused} refusals or repeats, {expired_count} expiries"
    );
}

#[test]
fn failed_fok_preserves_depth_and_ioc_remainder_never_rests() {
    let mut state = funded_players(2);
    let intent = Action {
        op: FOK,
        amount: 2 * UNIT,
        price: 101 * UNIT,
        extra: 8 * SECOND,
        ..order(1, 1, SECOND)
    };
    accept(&mut state, intent);
    assert_eq!(held(&state.markets[0], 1, 0), 20_220_200_000);
    assert_eq!(
        decide(
            &state,
            &Action {
                op: MARKET,
                ..intent
            }
        )
        .err(),
        Some(10)
    );
    assert_eq!(
        decide(
            &state,
            &Action {
                op: PLACE,
                ..intent
            }
        )
        .err(),
        Some(10)
    );
    accept(
        &mut state,
        Action {
            op: MARKET,
            who: owner(2),
            ..intent
        },
    );
    tick(&mut state, OPEN, 2 * SECOND, 2 * SECOND, 100 * UNIT).unwrap();
    let m = &state.markets[0];
    assert_eq!((m.fills, m.trades[0].buyer), (1, 2));
    assert_eq!((m.players[0].cash, m.players[0].sol), (GRANT_SIZE, 0));
    assert_eq!(
        (m.players[1].cash, m.players[1].sol),
        (1499 * UNIT / 10, UNIT)
    );
    assert_eq!(
        (m.orders[0].status, m.orders[0].filled, m.orders[0].fee),
        (CANCELED, 0, 0)
    );
    assert_eq!((m.orders[1].status, m.orders[1].filled), (CANCELED, UNIT));
    assert_eq!(held(m, 1, 0) + held(m, 2, 0), 0);
    assert_eq!(decide(&state, &intent).err(), Some(REPLAY));
    tick(&mut state, OPEN, 3 * SECOND, 3 * SECOND, 100 * UNIT).unwrap();
    assert_eq!(state.markets[0].fills, 1);
}

#[test]
fn binding_market_bounds_and_exact_fill_at_cap() {
    let mut state = funded_players(1);
    let base = Action {
        op: FOK,
        extra: 9 * SECOND,
        ..order(1, 1, SECOND)
    };
    for price in [99 * UNIT, 101 * UNIT - 1, 125 * UNIT + 1, u64::MAX] {
        assert_eq!(decide(&state, &Action { price, ..base }).err(), Some(5));
    }
    accept(
        &mut state,
        Action {
            price: 101 * UNIT,
            ..base
        },
    );
    tick(&mut state, OPEN, 2 * SECOND, 2 * SECOND, 101 * UNIT + 1).unwrap();
    assert_eq!(state.markets[0].fills, 0);
    accept(
        &mut state,
        Action {
            price: 103 * UNIT,
            key: 2,
            now: 3 * SECOND,
            ..base
        },
    );
    tick(&mut state, OPEN, 4 * SECOND, 4 * SECOND, 103 * UNIT).unwrap();
    let m = &state.markets[0];
    assert_eq!(
        (m.fills, m.trades[0].price, m.orders[1].status),
        (1, 103 * UNIT, FILLED)
    );
    for price in [
        103 * UNIT + 1,
        103 * UNIT * 99 / 100 + 1,
        103 * UNIT * 75 / 100 - 1,
    ] {
        let sell = Action {
            price,
            side: 1,
            key: 3,
            now: 5 * SECOND,
            ..base
        };
        assert_eq!(decide(&state, &sell).err(), Some(5));
    }
    accept(
        &mut state,
        Action {
            price: 103 * UNIT * 75 / 100,
            side: 1,
            key: 3,
            now: 5 * SECOND,
            ..base
        },
    );
    tick(
        &mut state,
        OPEN,
        6 * SECOND,
        6 * SECOND,
        103 * UNIT * 75 / 100 - 1,
    )
    .unwrap();
    let m = &state.markets[0];
    assert_eq!((m.fills, m.players[0].sol, held(m, 1, 1)), (1, UNIT, 0));
}

#[test]
fn fok_rolls_back_first_maker_when_last_slice_has_zero_gross() {
    // MULTIDEX T-02, a valid 20 SOL fill followed by one atomic unit with
    // sub-atom notional. This is a matcher test below the public price floor.
    let mut m = fresh(0);
    for id in 1..=3 {
        register(&mut m, owner(id)).unwrap();
    }
    m.dealer_sol = 0;
    m.dealer_cash = 0;
    m.players[0].sol = 20 * UNIT;
    m.players[1].sol = 1;
    m.players[2].cash = 20 * UNIT;
    m.orders[0] = Ticket {
        owner: 1,
        side: 1,
        price: UNIT / 2,
        quantity: 20 * UNIT,
        status: RESTING,
        ..Ticket::default()
    };
    m.orders[1] = Ticket {
        owner: 2,
        side: 1,
        price: 51 * UNIT / 100,
        quantity: 1,
        status: RESTING,
        ..Ticket::default()
    };
    m.orders[2] = Ticket {
        owner: 3,
        side: 0,
        kind: 2,
        price: 51 * UNIT / 100,
        quantity: 20 * UNIT + 1,
        status: STAGED,
        ..Ticket::default()
    };
    m.tickets = 3;
    release(&mut m, SECOND, SECOND);
    assert_eq!((m.fills, m.vault, m.treasury, m.volume[0]), (0, 0, 0, 0));
    assert_eq!(
        (m.orders[0].status, m.orders[1].status, m.orders[2].status),
        (RESTING, RESTING, CANCELED)
    );
    assert_eq!(
        (m.players[0].sol, m.players[1].sol, m.players[2].cash),
        (20 * UNIT, 1, 20 * UNIT)
    );
    assert_eq!(held(&m, 3, 0), 0);
    // Control: an explicitly partial order can take the first real slice.
    m.orders[3] = Ticket {
        kind: 1,
        status: STAGED,
        ..m.orders[2]
    };
    m.tickets += 1;
    release(&mut m, 2 * SECOND, 2 * SECOND);
    assert_eq!(
        (m.fills, m.orders[3].filled, m.orders[3].status),
        (1, 20 * UNIT, CANCELED)
    );
}

#[test]
fn post_only_is_immediately_cancellable_while_a_fetch_locks_ordinary_orders() {
    let mut state = funded_players(1);
    let at = 10 * SECOND;
    accept(&mut state, order(1, 1, at));
    let post = Action {
        op: POST,
        ..order(1, 2, at)
    };
    accept(&mut state, post);
    assert_eq!(
        decide(&state, &Action { op: PLACE, ..post }).err(),
        Some(10)
    );
    // An unsettled oracle fetch has a strictly later dispatch than both.
    accept(
        &mut state,
        Action {
            op: 90,
            key: 1,
            extra: 1,
            now: at + 1,
            ..Action::grant(owner(3))
        },
    );
    let cancel = Action {
        op: CANCEL,
        key: 2,
        now: at + 2,
        ..Action::grant(owner(1))
    };
    accept(&mut state, cancel);
    let ordinary = Action { key: 1, ..cancel };
    for age in [3 * SECOND - 1, 3 * SECOND, 15 * SECOND - 1] {
        assert_eq!(
            decide(
                &state,
                &Action {
                    now: at + age,
                    ..ordinary
                }
            )
            .err(),
            Some(9)
        );
    }
    assert_eq!(held(&state.markets[0], 1, 0), 100 * UNIT + UNIT / 10);
    accept(
        &mut state,
        Action {
            now: at + 15 * SECOND,
            ..ordinary
        },
    );
    let m = &state.markets[0];
    assert_eq!(
        (held(m, 1, 0), m.fills, m.players[0].cash),
        (0, 0, GRANT_SIZE)
    );
}

#[test]
fn post_only_preserves_dealer_lot_and_only_fills_as_maker() {
    let mut state = funded_players(2);
    let first = Action {
        op: POST,
        ..order(1, 1, SECOND)
    };
    accept(&mut state, first);
    accept(&mut state, order(2, 1, SECOND));
    tick(&mut state, OPEN, 2 * SECOND, 2 * SECOND, 100 * UNIT).unwrap();
    let m = &state.markets[0];
    assert_eq!((m.fills, m.trades[0].buyer), (1, 2));
    assert_eq!(
        (m.orders[0].status, m.orders[0].fee, held(m, 1, 0)),
        (CANCELED, 0, 0)
    );
    // A non-crossing PO rests, and a later sweep pays the maker rate.
    accept(
        &mut state,
        Action {
            op: POST,
            price: 99 * UNIT,
            ..order(1, 2, 3 * SECOND)
        },
    );
    tick(&mut state, OPEN, 4 * SECOND, 4 * SECOND, 100 * UNIT).unwrap();
    assert_eq!(state.markets[0].orders[2].status, RESTING);
    tick(&mut state, OPEN, 5 * SECOND, 5 * SECOND, 99 * UNIT).unwrap();
    let filled = state.markets[0].orders[2];
    assert_eq!(
        (filled.status, filled.filled, filled.fee),
        (FILLED, UNIT, 4_950_000)
    );
}

#[test]
fn post_only_requires_one_funded_atom_and_cannot_take_its_own_quote() {
    for (seller, sol, expected) in [(1, 1, CANCELED), (2, 1, CANCELED), (2, 0, RESTING)] {
        let mut m = fresh(0);
        m.dealer_cash = 0;
        m.dealer_sol = 0;
        for id in 1..=2 {
            register(&mut m, owner(id)).unwrap();
        }
        m.players[0].cash = GRANT_SIZE;
        m.players[seller - 1].sol = sol;
        m.orders[0] = Ticket {
            owner: seller as u8,
            side: 1,
            price: 100 * UNIT,
            quantity: UNIT,
            status: RESTING,
            ..Ticket::default()
        };
        m.tickets = 1;
        place(
            &mut m,
            1,
            &Action {
                op: POST,
                ..order(1, 1, SECOND)
            },
            0,
        )
        .unwrap();
        release(&mut m, 2 * SECOND, 2 * SECOND);
        assert_eq!(
            (m.orders[1].status, m.fills, m.players[0].cash),
            (expected, 0, GRANT_SIZE)
        );
        if expected == CANCELED {
            assert_eq!(m.orders[0].status, RESTING);
        }
    }
}

#[test]
fn same_timestamp_ranked_release_is_independent_of_levels_and_respects_cancellation() {
    for first in [1u8, 2] {
        for high in [1u8, 2] {
            for cancel_first in [false, true] {
                let mut m = fresh(1);
                m.phase = 1;
                for id in [1, 2, 3] {
                    register(&mut m, owner(id)).unwrap();
                    m.players[id as usize - 1].cash = GRANT_SIZE;
                }
                // Synthetic labels make this test fail if any future handler
                // consults earned levels for ranked priority or fees.
                m.players[high as usize - 1].level = 4;
                for id in [first, 3 - first, 3] {
                    let submitted = if id == 3 { 5 * SECOND } else { SECOND };
                    place(&mut m, id, &order(id, 1, submitted), 0).unwrap();
                }
                if cancel_first {
                    cancel(
                        &mut m,
                        first,
                        &Action {
                            op: CANCEL,
                            key: 1,
                            now: 4 * SECOND,
                            ..Action::grant(owner(first))
                        },
                    )
                    .unwrap();
                }
                release(&mut m, 6 * SECOND, 5 * SECOND);
                let winner = if cancel_first { 3 - first } else { first };
                assert_eq!((m.fills, m.trades[0].buyer), (1, winner));
                assert_eq!(m.orders[usize::from(cancel_first)].fee, UNIT / 10);
                assert_eq!(m.orders[2].status, STAGED);
                if !cancel_first {
                    assert_eq!(m.orders[1].status, RESTING);
                }
            }
        }
    }
}

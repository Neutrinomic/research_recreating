//! Exercise the private V1 action bytes through the real owners. The high
//! halves carry rule and dispatch evidence, never a second user-supplied key.
use super::*;

const BTC: u128 = 100_000_000;
const CASH: u128 = 1_000_000;
const RULE: u128 = 1 << 64;
const NAME: &str = "Staged replacement";

fn bo() -> Principal {
    Principal::from_slice(&[22, 1])
}

fn configure_prices(epoch: u64) {
    root::with(|app| {
        let publishers = std::array::from_fn(|i| Principal::from_slice(&[70 + i as u8, 2]));
        assert_eq!(app.prices().configure(epoch, publishers)?, 0);
        Ok(())
    });
}

fn install() {
    root::install(()).unwrap();
    configure_prices(1);
}

fn configure(mut send: impl FnMut(Action)) {
    for asset in 0..5 {
        send(Action {
            asset,
            peer: Principal::from_slice(&[40 + asset, 1]),
            minter: Principal::from_slice(&[60 + asset, 1]),
            ..base(1, 0, 1)
        });
    }
}

fn credit(who: Principal, asset: u8, index: u64, amount: u128) -> Action {
    Action {
        who,
        asset,
        index,
        amount,
        ..base(9, index, 1)
    }
}

fn bid(key: u64, seconds: u64) -> Action {
    Action {
        side: 0,
        price: 10 * PRICE,
        ..order(key, seconds)
    }
}

fn park(key: u64, seconds: u64) -> Action {
    Action {
        op: 33,
        index: 1,
        extra: (seconds + 15) * SECOND,
        ..bid(key, seconds)
    }
}

fn change(old: u64, id: u64, key: u64, seconds: u64) -> Action {
    Action {
        op: 42,
        index: old,
        target_amount: RULE | u128::from(id),
        target_price: 1,
        price: 11 * PRICE,
        extra: (seconds + 15) * SECOND,
        ..bid(key, seconds)
    }
}

fn immediate(old: u64, key: u64, seconds: u64) -> Action {
    Action {
        op: 41,
        target_amount: 0,
        extra: 60 * SECOND,
        ..change(old, 1, key, seconds)
    }
}

fn dispatch(a: Action) -> u8 {
    root::with(|app| app.venue().dispatch(app.history(), a, a.when))
}

fn accept(a: Action) {
    let code = match a.op {
        pool::CREATE => root::with(|app| app.venue().create_named(app.history(), a, NAME)),
        // Only the price driver can submit a prepared mark.
        30 => dispatch(a),
        _ => runtime::submit(&a),
    };
    assert_eq!(code, 0, "op {}, key {}", a.op, a.key);
}

fn rebind() {
    root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
}

fn mark(who: Principal, key: u64, round: u64, at: u64, now: u64) -> Action {
    Action {
        who,
        asset: 1,
        index: 1,
        extra: round,
        side: 1,
        price: 10 * PRICE,
        amount: at.into(),
        target_amount: at.into(),
        target_price: (now * SECOND).into(),
        ..base(30, key, now)
    }
}

fn stage(who: Principal, key: u64) -> Mem::Stage {
    root::read(|app| Ok(app.venue().memory.read()?.staged(who, key).unwrap()))
}

fn check(a: Action, code: u8, sequence: u64, revision: u64) {
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        let owner = d.economy.seat(a.who).unwrap();
        assert_eq!(
            d.stage_replacements[&(owner, a.key)],
            Mem::StageReplacement {
                code,
                rule: 1,
                old_key: a.index,
                parent_id: a.target_amount as u64,
                waiting: a.op <= 43,
                asset: a.asset,
                side: a.side,
                amount: a.amount,
                price: a.price,
                epoch: a.target_price as u64,
                deadline_ns: a.extra,
                extended: a.op == 43 || a.op == 45,
                sequence,
                revision,
                when_ns: a.when,
            }
        );
        let outcome = v.stage_replacement(a.who, a.key)?.unwrap();
        assert_eq!(
            (outcome.key, outcome.code, outcome.cancelled, outcome.parked),
            (a.key, code, true, code == 0)
        );
        assert!(v.replacement_receipt(a.who, a.key)?.is_none());
        if code == 0 {
            let s = d.staged(a.who, a.key).unwrap();
            assert_eq!(
                (s.sequence, s.created_ns, s.deadline_ns),
                (sequence, a.when, a.extra)
            );
        } else {
            assert!(d.staged(a.who, a.key).is_none());
        }
        Ok(())
    });
}

#[derive(PartialEq)]
struct Image {
    venue: Snapshot,
    other: maker::Control,
    movements: [u64; 5],
    rows: Vec<((u8, u64), Mem::Stage)>,
    keys: Vec<((u8, u64), u64)>,
    totals: [u64; 16],
    head: u64,
    count: u8,
    limits: u8,
    pending: Vec<Mem::OpenStage>,
    closed: Vec<((u8, u64), Mem::Closed)>,
    by_id: Vec<((u8, u64), u64)>,
    fills: Vec<(u64, Mem::Print)>,
    pools: Vec<(u64, Mem::Pool)>,
    pool_keys: Vec<((u8, u64), Mem::PoolMove)>,
    cash: u128,
    rights: u16,
    immediate: Vec<((u8, u64), Mem::Replacement)>,
    decisions: Vec<((u8, u64), Mem::StageReplacement)>,
    counts: [u32; 27],
    guard_revision: u64,
    guard_receipts: Vec<((u8, u64), Mem::GuardReceipt)>,
}

fn image() -> Image {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        assert!(d.archive.check_shape(&d.economy));
        Ok(Image {
            venue,
            other: v.control(bo())?,
            movements: core::array::from_fn(|i| v.movement(i)),
            rows: d.stages.iter().map(|(&k, &r)| (k, r)).collect(),
            keys: d.stage_keys.iter().map(|(&k, &r)| (k, r)).collect(),
            totals: d.stage_totals,
            head: d.stage_head,
            count: d.stage_count,
            limits: d.waiting_limits,
            pending: d.pending.to_vec(),
            closed: d.archive.tickets.iter().map(|(&k, &r)| (k, r)).collect(),
            by_id: d.archive.by_id.iter().map(|(&k, &r)| (k, r)).collect(),
            fills: d.archive.fills.iter().map(|(&k, &r)| (k, r)).collect(),
            pools: d.pools.iter().map(|(&k, &r)| (k, r)).collect(),
            pool_keys: d.pool_keys.iter().map(|(&k, &r)| (k, r)).collect(),
            cash: d.pool_cash,
            rights: d.funded_pools,
            immediate: d.replacements.iter().map(|(&k, &r)| (k, r)).collect(),
            decisions: d.stage_replacements.iter().map(|(&k, &r)| (k, r)).collect(),
            counts: d.stage_replacement_counts,
            guard_revision: d.guard_revision,
            guard_receipts: d.guard_receipts.iter().map(|(&k, &r)| (k, r)).collect(),
        })
    })
}

// Balance vector from verification/stagedreplace. Include an independent
// order at the same numeric key to exercise seat-scoped private identities.
fn model(mut send: impl FnMut(Action)) {
    configure(&mut send);
    send(credit(trader(), 0, 1, 30_501_000));
    send(credit(bo(), 0, 2, 20 * CASH));
    send(Action {
        amount: 500_000,
        extra: 120 * SECOND,
        ..base(4, 4, 1)
    });
    send(pool::creation(trader(), 10, NAME, false, SECOND).unwrap());
    send(Action {
        index: 1,
        amount: 15 * CASH,
        ..base(38, 11, 1)
    });
    send(park(20, 2));
    send(Action {
        who: bo(),
        ..park(20, 3)
    });
}

fn cash(i: &Image, free: u128, held: u128) {
    let account = i.venue.economy.user(1);
    assert_eq!(
        (account.free[0], account.held[0], account.locked[0]),
        (free, held, 501_000)
    );
    assert_eq!((i.cash, i.rights), (15 * CASH, 1));
    assert_eq!(free + held + i.cash + account.locked[0], 30_501_000);
    let peer = i.venue.economy.user(2);
    assert_eq!((peer.free[0], peer.held[0]), (9_990_000, 10_010_000));
}

#[test]
fn commitment_and_active_dispatch_are_strict_and_successor_starts_at_the_tail() {
    install();
    model(accept);
    let before = image();
    let prefix = records();
    cash(&before, 4_990_000, 10_010_000);
    let a = change(20, 1, 21, 5);
    assert_eq!(
        runtime::submit(&Action {
            when: a.when - 1,
            ..a
        }),
        14
    );
    let flight = |dispatch: u64| Action {
        target_price: (u128::from(dispatch) << 64) | 1,
        ..a
    };
    // Feed the same pinned timing facts the price thunk records.
    assert_eq!(dispatch(flight(2 * SECOND + 1)), 14);
    assert!(image() == before);
    assert_eq!(records(), prefix);
    assert_eq!(dispatch(flight(2 * SECOND)), 0);
    let changed = image();
    check(a, 0, 3, before.venue.economy.revision + 1);
    cash(&changed, 3_989_000, 11_011_000);
    assert_eq!(changed.venue.positions, before.venue.positions);
    assert_eq!((changed.head, changed.count, changed.limits), (3, 2, 2));
    assert_eq!((changed.pending[0].owner, changed.pending[0].key), (2, 20));
    assert_eq!((changed.pending[1].owner, changed.pending[1].key), (1, 21));
    let old = stage(trader(), 20);
    assert_eq!((old.status, old.final_ns), (20, a.when));
    let new = stage(trader(), 21);
    assert_eq!(
        (new.status, new.ordinal, new.order_id, new.reserved),
        (17, 2, 0, 11_011_000)
    );
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            when: 8 * SECOND - 1,
            ..base(11, 21, 8)
        }),
        14
    );
    assert!(image() == changed);
    assert_eq!(records().len(), prefix.len() + 1);

    // A round after Bo but not after the successor only serves Bo.
    accept(mark(bo(), 20, 1, 4 * SECOND, 8));
    let peer = stage(bo(), 20);
    assert_eq!((peer.status, peer.order_id), (18, 1));
    let first = image();
    for at in [4 * SECOND, 5 * SECOND] {
        assert_eq!(dispatch(mark(trader(), 21, 2, at, 8)), 12);
        assert!(image() == first);
    }
    accept(mark(trader(), 21, 3, 5 * SECOND + 1, 8));
    assert_eq!(stage(trader(), 21).order_id, 2);
    assert_eq!(runtime::submit(&change(21, 3, 22, 9)), 13);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn active_flight_blocks_extended_fok_until_stall_and_ready_work_has_priority() {
    install();
    configure(accept);
    accept(credit(trader(), 0, 1, 25 * CASH));
    accept(Action {
        op: 34,
        extra: 40 * SECOND,
        ..park(20, 2)
    });
    let a = Action {
        op: 43,
        extra: 62 * SECOND,
        ..change(20, 1, 21, 17)
    };
    let pinned = Action {
        target_price: (u128::from(3 * SECOND) << 64) | 1,
        ..a
    };
    let before = image();
    assert_eq!(
        dispatch(Action {
            when: 17 * SECOND - 1,
            ..pinned
        }),
        14
    );
    // The real thunk must service a ready timeout before cancelling. At the
    // reducer boundary the active-flight veto itself ends at exactly 15 s.
    assert_eq!(runtime::submit(&a), 7);
    assert!(image() == before);
    assert_eq!(dispatch(pinned), 0);
    check(a, 0, 2, before.venue.economy.revision + 1);
    assert_eq!(stage(trader(), 20).status, 36);
    assert_eq!(stage(trader(), 21).status, 49);
    let next = change(21, 2, 22, 32);
    let full = image();
    assert_eq!(runtime::submit(&next), 7);
    assert!(image() == full);
    assert_eq!(
        root::with(|app| app.venue().service_stage(app.history(), next.when)),
        0
    );
    assert_eq!(image().venue.economy.user(1).free[0], 25 * CASH);
    assert_eq!(runtime::submit(&next), 13);
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn full_queue_retires_first_middle_last_before_append_and_refusal_shrinks_once() {
    install();
    configure(accept);
    accept(credit(trader(), 1, 1, 2 * BTC));
    let ticket = |key| Action {
        side: 1,
        amount: 1_000_000,
        ..park(key, 2)
    };
    let mut keys: Vec<u64> = (100..228).collect();
    for &key in &keys {
        accept(ticket(key));
    }
    assert_eq!(runtime::submit(&ticket(228)), 7);
    for (n, offset) in [127, 64, 0, 31].into_iter().enumerate() {
        let old = keys.remove(offset);
        let successor = 300 + n as u64;
        let a = Action {
            side: 1,
            amount: if n == 3 { 3 * BTC } else { 1_000_000 },
            ..change(old, stage(trader(), old).sequence, successor, 5)
        };
        let revision = snapshot().economy.revision;
        accept(a);
        let head = 129 + n.min(2) as u64;
        if n == 3 {
            check(a, 6, 0, revision + 1);
        } else {
            keys.push(successor);
            check(a, 0, head, revision + 1);
        }
        let current = image();
        assert_eq!((current.head, current.totals[0]), (head, head));
        assert_eq!(
            (current.keys.len(), current.rows.len()),
            (head as usize, head as usize)
        );
        assert_eq!(
            (current.count as usize, current.limits as usize),
            (keys.len(), keys.len())
        );
        assert_eq!(
            current.pending[..keys.len()]
                .iter()
                .map(|p| p.key)
                .collect::<Vec<_>>(),
            keys
        );
        assert!(
            current.pending[keys.len()..]
                .iter()
                .all(|p| *p == Mem::OpenStage::default())
        );
        let user = current.venue.economy.user(1);
        let held = keys.len() as u128 * 1_000_000;
        assert_eq!((user.free[1], user.held[1]), (2 * BTC - held, held));
        assert_eq!(stage(trader(), old).status, 20);
        assert_eq!(runtime::submit(&a), engine::REPLAY);
        assert!(image() == current);
        rebind();
    }
    root::shutdown().unwrap();
}

#[test]
fn released_ask_requires_fresh_public_id_and_uses_only_unfilled_base() {
    install();
    configure(accept);
    accept(credit(trader(), 1, 1, 4 * BTC));
    accept(credit(bo(), 0, 2, 100 * CASH));
    accept(Action {
        who: bo(),
        ..bid(10, 2)
    });
    accept(Action {
        side: 1,
        amount: 3 * BTC,
        ..park(20, 3)
    });
    accept(mark(trader(), 20, 1, 4 * SECOND, 5));
    let parent = stage(trader(), 20);
    assert_eq!(
        (parent.sequence, parent.status, parent.order_id),
        (1, 18, 2)
    );
    let a = Action {
        op: 45,
        side: 1,
        amount: 2 * BTC,
        extra: 40 * SECOND,
        ..change(20, 2, 21, 7)
    };
    let released = image();
    assert_eq!(
        runtime::submit(&Action {
            op: 43,
            target_amount: RULE | 1,
            ..a
        }),
        13
    );
    assert_eq!(
        runtime::submit(&Action {
            target_amount: RULE | 1,
            ..a
        }),
        10
    );
    assert!(image() == released);

    // One more maker fill between review and approval. Two lots means two
    // full lots, of which only one remains reserved under the old order.
    accept(Action {
        who: bo(),
        ..bid(11, 7)
    });
    let before = image();
    let user = before.venue.economy.user(1);
    assert_eq!(
        (user.free[1], user.held[1], user.free[0]),
        (BTC, BTC, 19_985_000)
    );
    accept(a);
    check(a, 0, 2, before.venue.economy.revision + 1);
    let after = image();
    let user = after.venue.economy.user(1);
    assert_eq!(
        (user.free[1], user.held[1], user.free[0]),
        (0, 2 * BTC, 19_985_000)
    );
    assert_eq!(after.venue.positions.0, before.venue.positions.0);
    assert_eq!(stage(trader(), 20), parent);
    assert_eq!(stage(trader(), 21).reserved, 2 * BTC);
    assert_eq!(runtime::submit(&Action { key: 22, ..a }), 13);
    accept(base(11, 21, 10));
    assert_eq!(snapshot().economy.user(1).free[1], 2 * BTC);
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn refusal_replays_after_top_up_pause_expiry_and_epoch_rotation() {
    for code in [3, 5, 6, 12] {
        std::thread::spawn(move || {
            install();
            model(accept);
            // Pausing independently refunds waiters, so exercise the pause
            // refusal on an ordinary resting parent.
            let a = if code == 3 {
                accept(base(11, 20, 5));
                accept(bid(22, 5));
                accept(Action {
                    side: 1,
                    ..base(2, 0, 6)
                });
                Action {
                    op: 44,
                    ..change(22, 1, 21, 7)
                }
            } else {
                let a = change(20, 1, 21, 5);
                match code {
                    5 => Action { price: 0, ..a },
                    6 => Action {
                        price: 22 * PRICE,
                        ..a
                    },
                    _ => Action { extra: a.when, ..a },
                }
            };
            let before = image();
            accept(a);
            let revision = before.venue.economy.revision + 1;
            check(a, code, 0, revision);
            let after = image();
            assert_eq!(after.head, before.head);
            assert_eq!(after.counts[code as usize], 1);
            assert_eq!(after.venue.economy.revision, revision);
            assert_eq!((after.cash, after.rights), (15 * CASH, 1));
            let user = after.venue.economy.user(1);
            assert_eq!(
                (user.free[0], user.held[0], user.locked[0]),
                (15 * CASH, 0, 501_000)
            );
            if code == 3 {
                accept(base(2, 0, 8));
            } else {
                cash(&after, 15 * CASH, 0);
            }
            accept(Action {
                index: 1,
                amount: 15 * CASH,
                ..base(39, 12, 9)
            });
            assert_eq!(snapshot().economy.user(1).free[0], 30 * CASH);
            configure_prices(2);
            let final_state = image();
            let bytes = records();
            let later = Action {
                when: 90 * SECOND,
                ..a
            };
            assert_eq!(runtime::submit(&later), engine::REPLAY);
            assert_eq!(
                runtime::submit(&Action {
                    target_price: 2,
                    ..later
                }),
                10
            );
            assert_eq!(
                runtime::submit(&Action {
                    price: 12 * PRICE,
                    ..later
                }),
                10
            );
            assert!(image() == final_state);
            assert_eq!(records(), bytes);
            check(a, code, 0, revision);
            rebind();
            root::shutdown().unwrap();
        })
        .join()
        .unwrap();
    }
}

#[test]
fn invalid_rule_foreign_keys_phase_epoch_and_deadline_never_consume_parent() {
    install();
    configure(accept);
    accept(credit(trader(), 0, 1, 25 * CASH));
    accept(credit(bo(), 0, 2, 25 * CASH));
    accept(Action {
        op: 29,
        ..park(20, 2)
    });
    let before = image();
    let a = change(20, 1, 21, 5);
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
                who: Principal::management_canister(),
                ..a
            },
            1,
        ),
        (
            Action {
                who: Principal::from_slice(&[99, 1]),
                ..a
            },
            4,
        ),
        (Action { who: bo(), ..a }, 8),
        (Action { index: 999, ..a }, 8),
        (Action { index: 0, ..a }, 5),
        (Action { key: 0, ..a }, 5),
        (Action { when: 0, ..a }, 5),
        (
            Action {
                target_amount: 1,
                ..a
            },
            5,
        ),
        (
            Action {
                target_amount: 2 * RULE + 1,
                ..a
            },
            5,
        ),
        (
            Action {
                target_amount: RULE,
                ..a
            },
            5,
        ),
        (
            Action {
                target_amount: RULE + 2,
                ..a
            },
            10,
        ),
        (
            Action {
                target_price: 0,
                ..a
            },
            10,
        ),
        (
            Action {
                target_price: (u128::from(a.when + 1) << 64) | 1,
                ..a
            },
            5,
        ),
        (
            Action {
                op: 44,
                target_price: RULE | 1,
                ..a
            },
            5,
        ),
        (Action { minter: bo(), ..a }, 5),
        (Action { peer: bo(), ..a }, 5),
        (Action { asset: 0, ..a }, 5),
        (Action { asset: 5, ..a }, 5),
        (Action { asset: 2, ..a }, 10),
        (Action { side: 1, ..a }, 10),
        (Action { side: 2, ..a }, 5),
        (Action { op: 44, ..a }, 13),
        (
            Action {
                when: 17 * SECOND,
                ..a
            },
            13,
        ),
    ] {
        assert_eq!(
            dispatch(bad),
            code,
            "op {} rule/id {}",
            bad.op,
            bad.target_amount
        );
    }
    assert_eq!(
        runtime::submit(&Action {
            target_price: 2,
            ..a
        }),
        10
    );
    assert!(image() == before);
    // Expiry is its own record. The rejected replacement cannot take key 21.
    assert_eq!(
        runtime::submit(&Action {
            when: 17 * SECOND,
            ..a
        }),
        13
    );
    assert_eq!(stage(trader(), 20).status, 5);
    assert!(image().decisions.is_empty());
    accept(bid(21, 17));
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn both_outcomes_bind_the_terms_and_reserve_both_swap_key_positions() {
    install();
    model(accept);
    accept(Action {
        op: 36,
        ..order(15, 4)
    });
    let a = change(20, 1, 21, 5);
    let initial = image();
    for key in [1, 4, 10, 11, 15, 20] {
        assert_eq!(runtime::submit(&Action { key, ..a }), 10, "key {key}");
    }
    assert!(image() == initial);
    accept(a);
    let b = Action {
        price: 22 * PRICE,
        ..change(21, 3, 22, 8)
    };
    accept(b);
    let after = image();
    root::read(|app| {
        let v = app.venue();
        for key in [a.key, b.key] {
            assert!(v.stage_replacement(bo(), key)?.is_none());
        }
        Ok(())
    });
    check(a, 0, 3, after.venue.economy.revision - 1);
    check(b, 6, 0, after.venue.economy.revision);
    let prefix = records();
    for action in [a, b] {
        let late = Action {
            when: 90 * SECOND,
            ..action
        };
        assert_eq!(runtime::submit(&late), engine::REPLAY);
        for changed in [
            Action { op: 43, ..late },
            Action { op: 44, ..late },
            Action { index: 99, ..late },
            Action { asset: 2, ..late },
            Action { side: 1, ..late },
            Action {
                amount: 2 * BTC,
                ..late
            },
            Action {
                price: 9 * PRICE,
                ..late
            },
            Action {
                extra: 91 * SECOND,
                ..late
            },
            Action {
                target_amount: RULE + 9,
                ..late
            },
            Action {
                target_price: 2,
                ..late
            },
        ] {
            assert_eq!(runtime::submit(&changed), 10);
        }
        let key = action.key;
        // Even a byte-identical standalone stage cannot claim the successor.
        assert_eq!(
            runtime::submit(&Action {
                op: 33,
                index: 1,
                target_price: 0,
                target_amount: 0,
                ..late
            }),
            10
        );
        assert_eq!(runtime::submit(&immediate(80, key, 90)), 10);
        for op in [
            3, 4, 9, 10, 12, 13, 14, 16, 18, 27, 28, 29, 33, 34, 35, 36, 38, 39, 40,
        ] {
            let other = Action {
                op,
                index: 80,
                extra: 99 * SECOND,
                ..order(key, 90)
            };
            assert_eq!(dispatch(other), 10, "op {op}, key {key}");
            if matches!(op, 18 | 28) {
                assert_eq!(
                    dispatch(Action {
                        key: 80,
                        index: key,
                        ..other
                    }),
                    10
                );
            }
        }
        let create = pool::creation(trader(), key, NAME, false, 90 * SECOND).unwrap();
        assert_eq!(
            root::with(|app| app.venue().create_named(app.history(), create, NAME)),
            10
        );
    }
    assert!(image() == after);
    assert_eq!(records(), prefix);
    // Owner namespace and block index are independent of request keys.
    accept(Action {
        who: bo(),
        price: PRICE,
        ..bid(21, 9)
    });
    accept(Action {
        index: 22,
        amount: 1,
        ..base(9, 80, 9)
    });
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn maker_refusal_rolls_back_both_outcomes_and_replay_cannot_trigger_a_due_lease() {
    install();
    model(accept);
    accept(Action {
        side: 1,
        extra: 5,
        ..base(23, 0, 4)
    });
    let before = image();
    assert_eq!(before.venue.control.cutoff_ns, 9 * SECOND);
    let bytes = records();
    let a = change(20, 1, 21, 9);
    for action in [
        a,
        Action {
            price: 22 * PRICE,
            ..a
        },
    ] {
        assert_eq!(dispatch(action), 12);
        assert!(image() == before);
        assert_eq!(records(), bytes);
    }
    let accepted = change(20, 1, 21, 8);
    accept(accepted);
    let after = image();
    assert_eq!(after.venue.control.cutoff_ns, 13 * SECOND);
    let late = Action {
        when: 13 * SECOND,
        ..accepted
    };
    assert_eq!(runtime::submit(&late), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            amount: 2 * BTC,
            ..late
        }),
        10
    );
    assert!(image() == after);
    assert_eq!(
        root::with(|app| app.venue().sweep(app.history(), late.when)),
        0
    );
    let expired = image();
    assert_eq!(expired.venue.control.fired_ns, late.when);
    assert_eq!(stage(trader(), 21).status, 22);
    cash(&expired, 15 * CASH, 0);
    assert_eq!(runtime::submit(&late), engine::REPLAY);
    assert!(image() == expired);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn journal_refusal_cannot_publish_the_cancellation_alone_or_the_new_hold() {
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 7;
    root::install_with_history(&chains).unwrap();
    configure_prices(1);
    configure(accept);
    accept(credit(trader(), 0, 1, 15 * CASH));
    accept(park(20, 2));
    let before = image();
    let bytes = records();
    assert_eq!(bytes.len(), 7);
    let a = change(20, 1, 21, 5);
    for action in [
        a,
        Action {
            price: 22 * PRICE,
            ..a
        },
    ] {
        assert_eq!(runtime::submit(&action), 251);
        assert!(image() == before);
        assert_eq!(records(), bytes);
    }
    root::shutdown().unwrap();
}

#[test]
fn replacement_consumes_only_surplus_after_recovery_and_funded_pool_rights() {
    install();
    model(accept);
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        let rights = u64::from(d.funded_pools);
        assert_eq!((rights, d.waiting_limits), (1, 2));
        for remaining in 0..=history::RECOVERY_RESERVE + rights + 1 {
            let used = history::MAX_RECORDS - remaining + rights;
            for op in 42..=45 {
                let a = Action {
                    op,
                    ..change(20, 1, 21, 5)
                };
                assert_eq!(
                    history::admit(used, &d.economy, &a, 0, d.waiting_limits),
                    remaining > history::RECOVERY_RESERVE + rights
                );
            }
            assert_eq!(
                pool::admit(
                    &d,
                    &Action {
                        index: 1,
                        amount: 15 * CASH,
                        ..base(39, 12, 9)
                    },
                    remaining
                ),
                remaining >= rights
            );
            assert_eq!(
                history::admit(used, &d.economy, &base(31, 20, 5), 0, d.waiting_limits),
                remaining > rights
            );
        }
        Ok(())
    });
    root::shutdown().unwrap();
}

#[test]
fn immediate_and_staged_share_a_history_and_replay_through_all_three_owners() {
    install();
    let mut prefixes = Vec::new();
    let mut step = |a: Action| {
        accept(a);
        prefixes.push(image());
    };
    model(&mut step);
    step(Action {
        side: 1,
        extra: 45,
        ..base(23, 0, 4)
    });
    let parked = change(20, 1, 21, 5);
    step(parked);
    step(Action {
        who: bo(),
        ..base(11, 20, 6)
    });
    step(Action {
        who: bo(),
        ..bid(30, 6)
    });
    let legacy = Action {
        who: bo(),
        ..immediate(30, 21, 7)
    };
    step(legacy);
    // Alice's waiting 21 and Bo's public 21 are independent. Bo may use a
    // previous immediate replacement as the parent of a staged replacement.
    let from_legacy = Action {
        who: bo(),
        op: 44,
        ..change(21, 2, 31, 8)
    };
    step(from_legacy);
    let refused = Action {
        price: 22 * PRICE,
        ..change(21, 3, 22, 9)
    };
    step(refused);
    step(mark(bo(), 31, 1, 10 * SECOND, 11));
    // A released staged limit in turn supports an immediate replacement.
    step(Action {
        who: bo(),
        ..immediate(31, 32, 12)
    });
    step(Action {
        who: bo(),
        ..base(11, 32, 13)
    });
    step(Action {
        index: 1,
        amount: 15 * CASH,
        ..base(39, 12, 14)
    });
    let bytes = records();
    assert_eq!(bytes.len(), prefixes.len());
    for a in [parked, legacy, from_legacy, refused] {
        let wire = block::encode(&a).unwrap();
        assert_eq!(bytes.iter().filter(|b| **b == wire).count(), 1);
        assert_eq!(
            runtime::submit(&Action {
                when: 100 * SECOND,
                ..a
            }),
            engine::REPLAY
        );
    }
    let final_image = prefixes.last().unwrap();
    assert_eq!(
        (final_image.immediate.len(), final_image.decisions.len()),
        (2, 3)
    );
    rebind();
    assert!(image() == *final_image);
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        // No publisher, timer or original journal is available on replay.
        root::install(()).unwrap();
        for (i, (body, expected)) in bytes.iter().zip(prefixes).enumerate() {
            let a = block::decode::<Action>(body).unwrap();
            assert_eq!(block::encode(&a).unwrap(), *body);
            root::with(|app| {
                let v = app.venue();
                let reserve = v.service.reserve.view(v.access()).reducer();
                let maker = v.service.maker.view(v.access()).reducer();
                let label = (a.op == pool::CREATE).then_some(NAME);
                let venue = pool::Witness(pure(v.memory, pool::with_name, reducer::apply), label);
                let tree = (venue, (reserve, maker));
                cdk_rsx_store::reducer::dispatch(&a, &tree)?.unwrap();
                Ok(())
            });
            assert!(image() == expected, "replayed prefix {}", i + 1);
        }
        assert!(records().is_empty());
        root::shutdown().unwrap();
    })
    .join()
    .unwrap();
}

#[test]
fn packed_book_releases_one_slot_and_archived_parent_stays_cancelled() {
    install();
    configure(accept);
    accept(credit(trader(), 0, 1, 15 * CASH));
    accept(credit(bo(), 0, 2, 200 * CASH));
    accept(bid(20, 2));
    for key in 100..227 {
        accept(Action {
            who: bo(),
            price: PRICE,
            ..bid(key, 2)
        });
    }
    let a = Action {
        op: 44,
        ..change(20, 1, 21, 3)
    };
    let before = image();
    assert_eq!(before.venue.positions.0, 128);
    accept(a);
    let pending = image();
    assert_eq!((pending.count, pending.head), (1, 1));
    assert_eq!(pending.venue.positions, before.venue.positions);
    assert_eq!(
        runtime::submit(&Action {
            who: bo(),
            price: PRICE,
            ..bid(227, 3)
        }),
        7
    );
    assert!(image() == pending);
    accept(mark(trader(), 21, 1, 4 * SECOND, 5));
    let released = image();
    assert_eq!(stage(trader(), 21).order_id, 129);
    assert_eq!((released.count, released.venue.positions.0), (0, 129));
    assert_eq!(released.venue.positions.2[0], 2);
    let archived = released.closed.iter().find(|r| r.0 == (1, 20)).unwrap().1;
    assert_eq!((archived.id, archived.status), (1, 3));
    assert_eq!(
        runtime::submit(&Action {
            key: 22,
            when: 6 * SECOND,
            ..a
        }),
        13
    );
    assert_eq!(
        runtime::submit(&Action {
            when: 6 * SECOND,
            ..a
        }),
        engine::REPLAY
    );
    assert!(image() == released);
    accept(Action {
        op: 44,
        ..change(21, 129, 22, 6)
    });
    assert_eq!(stage(trader(), 22).sequence, 2);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn rebind_checks_receipt_links_policy_counts_and_the_recorded_watermark() {
    use super::super::stage_replace::{consistent, matches_record};
    use Mem::StageReplacement as Row;
    install();
    model(accept);
    let a = change(20, 1, 21, 5);
    let b = Action {
        price: 22 * PRICE,
        ..change(21, 3, 22, 8)
    };
    accept(a);
    accept(b);
    let before = image();
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let retired = v.service.retired.borrow();
        let valid = |d: &Mem::Data| consistent(d, &retired).is_some();
        let id = (1, 21);
        let row = d.stage_replacements[&id];
        let refused = d.stage_replacements[&(1, 22)];
        assert!(valid(&d));
        assert!(matches_record(&d, &a, row.revision));
        assert!(matches_record(&d, &b, refused.revision));
        for change in [
            Action {
                target_price: (u128::from(2 * SECOND + 1) << 64) | 1,
                ..a
            },
            Action { op: 43, ..a },
            Action { op: 44, ..a },
            Action {
                target_amount: RULE | 2,
                ..a
            },
            Action {
                when: 6 * SECOND,
                ..a
            },
            Action { index: 21, ..a },
        ] {
            assert!(!matches_record(&d, &change, row.revision));
        }
        assert!(!matches_record(&d, &a, refused.revision));
        for bad in [
            Row { rule: 0, ..row },
            Row { code: 251, ..row },
            Row {
                parent_id: 2,
                ..row
            },
            Row {
                waiting: false,
                ..row
            },
            Row { old_key: 21, ..row },
            Row { asset: 2, ..row },
            Row { side: 1, ..row },
            Row {
                amount: 2 * BTC,
                ..row
            },
            Row { price: 0, ..row },
            Row { epoch: 2, ..row },
            Row {
                deadline_ns: a.extra + 1,
                ..row
            },
            Row {
                extended: true,
                ..row
            },
            Row { sequence: 2, ..row },
            Row {
                revision: refused.revision,
                ..row
            },
            Row {
                when_ns: a.when + 1,
                ..row
            },
        ] {
            d.stage_replacements.insert(id, bad);
            assert!(!valid(&d), "{bad:?}");
        }
        d.stage_replacements.remove(&id);
        assert!(!valid(&d));
        d.stage_replacements.insert(id, row);
        d.stage_replacements.insert(
            (1, 22),
            Row {
                sequence: 3,
                ..refused
            },
        );
        assert!(!valid(&d));
        d.stage_replacements.insert((1, 22), refused);
        d.stage_replacement_counts[6] += 1;
        assert!(!valid(&d));
        d.stage_replacement_counts[6] -= 1;
        assert!(valid(&d));
        Ok(())
    });
    rebind();
    assert!(image() == before);
    root::shutdown().unwrap();
}

#[test]
fn ready_market_isolated_across_native_scales_then_reset_and_final_fill() {
    install();
    configure(accept);
    accept(credit(trader(), 0, 1, 50 * CASH));
    accept(credit(bo(), 0, 2, 20 * CASH));
    accept(credit(bo(), 1, 3, BTC));
    let unit = |asset: u8| 10u128.pow(crate::state::DECIMALS[asset as usize].into());
    let replace = |asset: u8| {
        let id = u64::from(asset);
        Action {
            asset,
            amount: unit(asset),
            op: 44,
            ..change(10 + id, id, 20 + id, 18)
        }
    };
    for asset in 1..=4 {
        accept(Action {
            asset,
            amount: unit(asset),
            ..bid(10 + u64::from(asset), 2)
        });
    }
    accept(Action {
        op: 35,
        who: bo(),
        extra: 60 * SECOND,
        ..park(40, 3)
    });
    let original = image();
    assert_eq!(runtime::submit(&replace(1)), 7);
    assert!(image() == original);
    // A soft wake on ckBTC does not stop ckETH, ICP or ckSOL. All four
    // use one whole native unit despite their different decimal scales.
    for asset in 2..=4 {
        let a = replace(asset);
        accept(a);
        assert_eq!(stage(trader(), a.key).reserved, 11_011_000);
    }
    let busy = image();
    let user = busy.venue.economy.user(1);
    assert_eq!(
        (busy.head, busy.count, user.free[0], user.held[0]),
        (4, 4, 6_957_000, 43_043_000)
    );
    assert_eq!(runtime::submit(&replace(1)), 7);
    configure_prices(2);
    assert_eq!(runtime::submit(&replace(2)), engine::REPLAY);
    assert!(image() == busy);
    assert_eq!(runtime::submit(&replace(1)), 10);
    let reset = image();
    assert_eq!((reset.head, reset.count, reset.decisions.len()), (4, 0, 3));
    assert_eq!(reset.venue.economy.user(1).held[0], 10_010_000);
    assert_eq!(reset.venue.economy.user(2).free[0], 20 * CASH);
    for key in 22..=24 {
        assert_eq!(stage(trader(), key).status, 24);
    }
    // The failed stale epoch approval above left both keys available.
    let a = Action {
        target_price: 2,
        when: 19 * SECOND,
        ..replace(1)
    };
    accept(a);
    check(a, 0, 5, reset.venue.economy.revision + 1);
    accept(Action {
        who: bo(),
        price: 11 * PRICE,
        ..order(41, 20)
    });
    assert_eq!(snapshot().economy.user(1).free[1], 0);
    accept(Action {
        index: 2,
        ..mark(trader(), 21, 1, 20 * SECOND, 21)
    });
    let filled = image();
    assert_eq!(stage(trader(), 21).order_id, 6);
    let user = filled.venue.economy.user(1);
    assert_eq!(
        (user.free[1], user.held[0], user.free[0]),
        (BTC, 0, 38_989_000)
    );
    assert_eq!(
        runtime::submit(&Action {
            target_price: 2,
            op: 44,
            ..change(21, 6, 31, 22)
        }),
        13
    );
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    assert!(image() == filled);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn released_ask_requires_consistent_maker_and_taker_gross_before_replacement() {
    for extended in [false, true] {
        std::thread::spawn(move || {
            install();
            configure(accept);
            accept(credit(trader(), 1, 1, 4 * BTC));
            accept(credit(bo(), 0, 2, 100 * CASH));
            accept(Action {
                op: if extended { 35 } else { 33 },
                side: 1,
                amount: 3 * BTC,
                extra: (if extended { 33 } else { 18 }) * SECOND,
                ..park(20, 3)
            });
            accept(mark(trader(), 20, 1, 4 * SECOND, 5));
            let original = stage(trader(), 20);
            assert_eq!((original.order_id, original.gross, original.fee), (1, 0, 0));
            accept(Action {
                who: bo(),
                ..bid(11, 6)
            });
            let a = Action {
                op: 44,
                side: 1,
                amount: 2 * BTC,
                ..change(20, 1, 21, 7)
            };
            let insert = |s| {
                root::with(|app| {
                    app.venue().memory.write()?.stages.insert((1, 20), s);
                    Ok(())
                })
            };
            // A one-atom mismatch in the initial gross would imply the
            // maker fee exceeds the limit on the remaining proceeds.
            insert(Mem::Stage {
                gross: 1,
                ..original
            });
            let corrupt = image();
            assert_eq!(runtime::submit(&a), 251);
            assert!(image() == corrupt);
            insert(original);
            let revision = image().venue.economy.revision;
            accept(a);
            check(a, 0, 2, revision + 1);
            rebind();
            root::shutdown().unwrap();
        })
        .join()
        .unwrap();
    }
}

//! D-06. The API can return an existing ticket. The recorded action
//! itself must never overwrite that ticket, including after compaction.
use super::*;

fn close(key: u64) -> Action {
    Action {
        op: 36,
        ..order(key, 3)
    }
}

fn accept(a: Action) {
    assert_eq!(runtime::submit(&a), 0, "op {}, key {}", a.op, a.key);
}

#[derive(PartialEq)]
struct Image {
    venue: Snapshot,
    cash_stamp: u64,
    counts: [u16; 16],
    seals: Vec<((u8, u64), Mem::Seal)>,
    stages: Vec<((u8, u64), Mem::Stage)>,
    archived: Vec<((u8, u64), Mem::Closed)>,
}

fn image() -> Image {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        assert!(d.archive.check_shape(&d.economy));
        Ok(Image {
            venue,
            cash_stamp: v.movement(0),
            counts: d.seal_counts,
            seals: d.seals.iter().map(|(&k, &row)| (k, row)).collect(),
            stages: d.stages.iter().map(|(&k, &row)| (k, row)).collect(),
            archived: d
                .archive
                .tickets
                .iter()
                .map(|(&k, &row)| (k, row))
                .collect(),
        })
    })
}

fn rebind() {
    root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
}

#[test]
fn full_book_races_preserve_the_other_owner_and_the_withdrawal_lock() {
    // Match Admission.tla. Bo's order 135 and Alice's request use the
    // same numeric key. Alice has 1 ckUSDC in an unrelated payout.
    for schedule in [b"PSV", b"PVS", b"SVP", b"SPV", b"VPS", b"VSP"] {
        std::thread::spawn(move || {
            root::install(()).unwrap();
            let bo = Principal::from_slice(&[22, 1]);
            for asset in 0..=1 {
                accept(Action {
                    asset,
                    peer: Principal::from_slice(&[40 + asset, 1]),
                    minter: Principal::from_slice(&[60 + asset, 1]),
                    ..base(1, 0, 1)
                });
            }
            for (who, index) in [(trader(), 1), (bo, 2)] {
                accept(Action {
                    who,
                    index,
                    amount: 2_000_000_000,
                    ..base(9, 1000, 1)
                });
            }
            accept(Action {
                amount: 999_000,
                extra: 60 * SECOND,
                ..base(4, 1001, 1)
            });
            let bid = Action {
                side: 0,
                price: 10 * PRICE,
                ..order(135, 2)
            };
            for key in 1..=256 {
                accept(Action {
                    who: bo,
                    key,
                    op: if key <= 128 { 12 } else { 10 },
                    ..bid
                });
            }
            let seal = Action { op: 36, ..bid };
            let vacate = Action {
                who: bo,
                ..base(11, 129, 2)
            };
            let initial = image();
            assert_eq!(initial.venue.positions.0, 256);
            assert_eq!(initial.venue.economy.user(2).held[0], 1_281_280_000);
            let mut placed = false;
            let mut sealed = false;
            let mut vacancy = false;
            for step in schedule {
                match step {
                    b'V' => {
                        accept(vacate);
                        vacancy = true;
                    }
                    b'S' => {
                        assert_eq!(runtime::submit(&seal), if placed { 10 } else { 0 });
                        sealed = !placed;
                    }
                    b'P' => {
                        let expected = if sealed {
                            10
                        } else if vacancy {
                            0
                        } else {
                            7
                        };
                        assert_eq!(runtime::submit(&bid), expected);
                        placed = expected == 0;
                    }
                    _ => unreachable!(),
                }
                let now = image();
                let d = &now.venue.economy;
                let held = u128::from(placed) * 10_010_000;
                let alice = d.user(1);
                assert_eq!(
                    (alice.free[0], alice.held[0], alice.locked[0]),
                    (1_999_000_000 - held, held, 1_000_000)
                );
                assert_eq!(d.user(2).held[0], (128 - u128::from(vacancy)) * 10_010_000);
                assert!(d.transfers == initial.venue.economy.transfers);
                assert_eq!(now.venue.positions.0, 256 + u64::from(placed));
                assert_eq!(now.seals.len(), usize::from(sealed));
                assert_eq!(now.cash_stamp, initial.cash_stamp);
                assert_eq!(now.venue.control, initial.venue.control);
                assert_eq!(
                    d.revision,
                    initial.venue.economy.revision
                        + u64::from(vacancy)
                        + u64::from(sealed || placed)
                );
            }
            assert_eq!(placed, schedule == b"VPS");
            assert_ne!(sealed, placed);
            let saved = image();
            assert_eq!(
                runtime::submit(&bid),
                if sealed { 10 } else { engine::REPLAY }
            );
            assert_eq!(
                runtime::submit(&seal),
                if sealed { engine::REPLAY } else { 10 }
            );
            assert_eq!(runtime::submit(&Action { who: bo, ..bid }), engine::REPLAY);
            assert_eq!(runtime::submit(&Action { who: bo, ..seal }), 10);
            rebind();
            assert!(image() == saved);
            root::shutdown().unwrap();
        })
        .join()
        .unwrap();
    }
}

#[test]
fn sealed_and_legacy_actions_replay_every_recorded_prefix() {
    root::install(()).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a: Action| {
        if a.op == 24 {
            assert_eq!(
                root::with(|app| app.venue().sweep(app.history(), a.when)),
                0
            );
        } else {
            accept(a);
        }
        checkpoints.push(image());
    };
    setup_with(&mut step);
    step(order(2, 2));
    let before = image();
    let mut expected = before.venue.economy.clone();
    expected.revision += 1;
    // The owner can close a stale key without processing the due
    // lease. The separate sweep, not this closure, owns that refund.
    let expired = Action {
        index: 3,
        when: 8 * SECOND,
        extra: 4 * SECOND,
        ..close(u64::MAX)
    };
    step(expired);
    let sealed = image();
    assert!(sealed.venue.economy == expected);
    assert_eq!(sealed.venue.deadline, before.venue.deadline);
    assert_eq!(sealed.venue.control, before.venue.control);
    assert_eq!(
        sealed.seals,
        vec![(
            (1, u64::MAX),
            Mem::Seal {
                asset: 1,
                side: 1,
                kind: 3,
                amount: 100_000_000,
                price: 100 * PRICE,
                deadline_ns: 4 * SECOND,
                revision: expected.revision
            }
        )]
    );
    step(Action {
        who: Principal::management_canister(),
        index: 1,
        ..base(24, 0, 8)
    });
    step(Action {
        side: 1,
        ..base(2, 0, 9)
    });
    step(Action {
        index: 2,
        when: 10 * SECOND,
        ..close(3)
    });
    rebind();
    assert!(image() == *checkpoints.last().unwrap());
    let bytes = records();
    assert_eq!(bytes.len(), checkpoints.len());
    assert_eq!(bytes[5], block::encode(&expired).unwrap());
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        root::install(()).unwrap();
        for (i, (payload, expected)) in bytes.iter().zip(checkpoints).enumerate() {
            let a = block::decode::<Action>(payload).unwrap();
            root::with(|app| {
                let v = app.venue();
                let reserve = v.service.reserve.view(v.access()).reducer();
                let maker = v.service.maker.view(v.access()).reducer();
                let tree = (v.reducer(), (reserve, maker));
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

fn configure_other_market() {
    accept(Action {
        asset: 3,
        peer: Principal::from_slice(&[43, 1]),
        minter: Principal::from_slice(&[63, 1]),
        ..base(1, 0, 1)
    });
}

fn pair(sell: u64, buy: u64) -> Action {
    Action {
        when: 3 * SECOND,
        ..crate::spot::route::partial::action(
            trader(),
            1,
            3,
            sell,
            buy,
            100_000_000,
            200 * PRICE,
            100 * PRICE,
            25_000_000,
            150_000_000,
            6 * SECOND,
        )
    }
}

fn staged(op: u8, key: u64) -> Action {
    Action {
        op,
        index: 1,
        extra: if op >= 34 { 23 * SECOND } else { 10 * SECOND },
        ..order(key, 3)
    }
}

// Bypass only the price-selection thunk, so a missing publisher cannot
// mask a stage key collision or reset an existing private request.
fn dispatch(a: Action) -> u8 {
    root::with(|app| app.venue().dispatch(app.history(), a, a.when))
}

#[test]
fn all_key_consumers_observe_the_same_closure() {
    root::install(()).unwrap();
    setup();
    configure_other_market();
    let a = close(77);
    accept(a);
    let sealed = image();
    let bytes = records();
    for q in [
        Action { asset: 3, ..a },
        Action { side: 0, ..a },
        Action {
            amount: a.amount + 1,
            ..a
        },
        Action {
            price: a.price + 1,
            ..a
        },
        Action { index: 3, ..a },
        Action { extra: 99, ..a },
    ] {
        assert_eq!(runtime::submit(&q), 10);
    }
    for op in [10, 12, 13, 14] {
        assert_eq!(runtime::submit(&Action { op, ..a }), 10);
    }
    for op in [3, 4, 9, 16] {
        let q = Action {
            asset: 1,
            amount: 10_000,
            index: 91,
            extra: if op == 9 { 0 } else { 100 * SECOND },
            ..base(op, 77, 3)
        };
        assert_eq!(runtime::submit(&q), 10);
    }
    for op in [29, 33, 34, 35] {
        assert_eq!(dispatch(staged(op, 77)), 10);
    }
    let direct = Action {
        op: 27,
        index: 1,
        target_amount: 99_900_000,
        extra: 30 * SECOND,
        ..order(77, 3)
    };
    assert_eq!(runtime::submit(&direct), 10);
    for (sell, buy) in [(77, 78), (78, 77)] {
        assert_eq!(runtime::submit(&pair(sell, buy)), 10);
        let exact = Action {
            op: 18,
            index: buy,
            side: 3,
            target_amount: 50_000_000,
            target_price: 95 * PRICE,
            extra: 5 * SECOND,
            ..order(sell, 3)
        };
        assert_eq!(runtime::submit(&exact), 10);
    }
    assert!(image() == sealed);
    assert_eq!(records(), bytes);
    // An ICRC block index is not a second customer key.
    accept(Action {
        asset: 1,
        amount: 10_000,
        index: 77,
        ..base(9, 78, 3)
    });
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    assert_eq!(runtime::submit(&close(78)), 10);
    root::shutdown().unwrap();
}

#[test]
fn occupied_archived_and_retired_keys_cannot_be_sealed() {
    root::install(()).unwrap();
    setup();
    configure_other_market();
    accept(pair(2, 3));
    accept(order(4, 3));
    let live = image();
    for key in [1, 2, 3, 4] {
        assert_eq!(runtime::submit(&close(key)), 10);
    }
    assert!(image() == live);
    accept(base(11, 4, 3));
    accept(close(5));
    for key in 100..=225 {
        accept(Action {
            op: 12,
            ..order(key, 3)
        });
    }
    let archived = image();
    assert_eq!(archived.archived.len(), 128);
    for key in [2, 3, 4, 100] {
        assert_eq!(runtime::submit(&close(key)), 10);
    }
    assert_eq!(runtime::submit(&order(5, 3)), 10);
    assert!(image() == archived);
    assert_eq!(dispatch(staged(35, 6)), 0);
    let waiting = image();
    assert_eq!(runtime::submit(&close(6)), 10);
    assert!(image() == waiting);
    assert_eq!(dispatch(base(31, 6, 6)), 0);
    assert_eq!(
        runtime::submit(&Action {
            when: 6 * SECOND,
            ..close(6)
        }),
        10
    );
    // Populate ordinary capacity, then reuse the customer's exit slot.
    for key in 300..347 {
        accept(Action {
            amount: 1_000,
            extra: 90 * SECOND,
            ..base(3, key, 6)
        });
    }
    for key in [400, 401] {
        accept(Action {
            asset: 1,
            amount: 1_000,
            extra: 90 * SECOND,
            ..base(4, key, 6)
        });
        accept(base(15, key, 6));
    }
    rebind();
    assert!(root::read(|app| Ok(app
        .venue()
        .retired(trader(), 400)
        .is_some())));
    let current = image();
    for key in [300, 400, 401] {
        assert_eq!(
            runtime::submit(&Action {
                when: 6 * SECOND,
                ..close(key)
            }),
            10
        );
    }
    assert!(image() == current);
    root::shutdown().unwrap();
}

#[test]
fn bounded_closures_preserve_the_exit_budget_and_exact_replay() {
    root::install(()).unwrap();
    setup();
    let bo = Principal::from_slice(&[22, 1]);
    accept(Action {
        who: bo,
        amount: 1_000_000,
        index: 1,
        ..base(9, 1, 1)
    });
    let first = close(10);
    runtime::inspect(|d| {
        let permit = |remaining: u64, op| {
            history::admit(
                history::MAX_RECORDS - remaining,
                d,
                &Action { op, ..first },
                16,
                128,
            )
        };
        assert!(permit(1025, 36));
        for remaining in 0..=1024 {
            assert!(!permit(remaining, 36));
        }
        // Unaffected cancellation, withdrawal and payment completion paths.
        assert!(permit(1, 11) && permit(1024, 4) && permit(1, 6));
    });
    let before = image();
    for i in 0..128 {
        accept(Action {
            key: first.key + i,
            index: i % 4,
            ..first
        });
    }
    let full = image();
    assert_eq!(full.seals.len(), 128);
    assert_eq!(full.counts[0], 128);
    assert_eq!(
        full.venue.economy.revision,
        before.venue.economy.revision + 128
    );
    assert!(full.venue.economy.users == before.venue.economy.users);
    assert_eq!(full.venue.positions, before.venue.positions);
    assert_eq!(runtime::submit(&first), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            price: first.price + 1,
            ..first
        }),
        10
    );
    assert_eq!(runtime::submit(&close(138)), 7);
    assert!(full == image());
    accept(Action { who: bo, ..first });
    accept(order(138, 3));
    accept(base(11, 138, 4));
    accept(Action {
        asset: 1,
        amount: 500,
        extra: 60 * SECOND,
        ..base(4, 139, 4)
    });
    rebind();
    let after = image();
    assert_eq!(after.counts[..2], [128, 1]);
    assert_eq!(after.venue.economy.user(1).locked[1], 510);
    root::shutdown().unwrap();
}

#[test]
fn journal_refusal_and_invalid_terms_cannot_publish_a_closure() {
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 5;
    root::install_with_history(&chains).unwrap();
    setup();
    let before = image();
    let a = close(9);
    for (bad, expected) in [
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
                who: Principal::from_slice(&[34, 1]),
                ..a
            },
            8,
        ),
        (Action { asset: 0, ..a }, 2),
        (
            Action {
                asset: u8::MAX,
                ..a
            },
            2,
        ),
        (Action { when: 0, ..a }, 5),
        (Action { key: 0, ..a }, 5),
        (Action { index: 4, ..a }, 5),
        (Action { index: 256, ..a }, 5),
        (Action { side: 2, ..a }, 5),
        (Action { amount: 0, ..a }, 5),
        (Action { price: 0, ..a }, 5),
    ] {
        assert_eq!(runtime::submit(&bad), expected);
    }
    assert!(image() == before);
    accept(a);
    let sealed = image();
    let original = records();
    assert_eq!(original.len(), 5);
    assert_eq!(runtime::submit(&close(10)), 251);
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    assert!(image() == sealed);
    assert_eq!(records(), original);
    root::shutdown().unwrap();
}

#[test]
fn rebind_rejects_malformed_closures() {
    root::install(()).unwrap();
    setup();
    accept(order(2, 2));
    accept(close(3));
    let before = image();
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let retired = v.service.retired.borrow();
        let valid = |d: &Mem::Data| seal::consistent(d, &retired).is_some();
        let key = (1, 3);
        let row = d.seals[&key];
        assert!(valid(&d));
        for invalid in [
            Mem::Seal { kind: 4, ..row },
            Mem::Seal { revision: 0, ..row },
            Mem::Seal {
                revision: row.revision + 1,
                ..row
            },
            Mem::Seal { amount: 0, ..row },
        ] {
            d.seals.insert(key, invalid);
            assert!(!valid(&d));
        }
        d.seals.remove(&key);
        assert!(!valid(&d));
        // Zero owner or key, unallocated seat, funded transfer, live order.
        for bad in [(0, 3), (1, 0), (2, 3), (1, 1), (1, 2)] {
            d.seals.insert(bad, row);
            assert!(!valid(&d));
            d.seals.remove(&bad);
        }
        d.seals.insert(key, row);
        assert!(valid(&d));
        Ok(())
    });
    rebind();
    assert!(image() == before);
    root::shutdown().unwrap();
}

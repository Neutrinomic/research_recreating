//! R-10. A replacement has two economic substeps but one Rechain record.
//! Check the authoritative projection, including the case where the client
//! receives no result at all. The real Wire clients run in the KEEP rehearsal.
use super::*;

const BTC: u128 = 100_000_000;
const CASH: u128 = 1_000_000;
const NAME: &str = "R-10 collateral";

fn bo() -> Principal {
    Principal::from_slice(&[22, 1])
}

fn bid(who: Principal, key: u64) -> Action {
    Action {
        who,
        side: 0,
        price: 10 * PRICE,
        ..order(key, 3)
    }
}

fn change(old: u64, key: u64) -> Action {
    Action {
        op: 41,
        index: old,
        target_price: 1,
        price: 11 * PRICE,
        extra: 30 * SECOND,
        when: 10 * SECOND,
        ..bid(trader(), key)
    }
}

fn big() -> Action {
    Action {
        price: 10 * PRICE,
        amount: 2 * BTC,
        ..change(20, 21)
    }
}

fn accept(a: Action) {
    let code = if a.op == pool::CREATE {
        root::with(|app| app.venue().create_named(app.history(), a, NAME))
    } else {
        runtime::submit(&a)
    };
    assert_eq!(code, 0, "op {}, key {}", a.op, a.key);
}

fn rebind() {
    root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
}

fn dispatch(a: Action) -> u8 {
    root::with(|app| app.venue().dispatch(app.history(), a, a.when))
}

fn receipt(owner: u8, key: u64) -> Option<Mem::Replacement> {
    root::read(|app| {
        Ok(app
            .venue()
            .memory
            .read()?
            .replacements
            .get(&(owner, key))
            .copied())
    })
}

fn check_receipt(a: Action, code: u8, revision: u64) {
    let owner = runtime::inspect(|d| d.seat(a.who).unwrap());
    assert_eq!(
        receipt(owner, a.key),
        Some(Mem::Replacement {
            rule: 1,
            old_key: a.index,
            asset: a.asset,
            side: a.side,
            amount: a.amount,
            price: a.price,
            deadline_ns: a.extra,
            code,
            revision,
            when_ns: a.when,
        })
    );
}

#[derive(PartialEq)]
struct Image {
    venue: Snapshot,
    other: maker::Control,
    stamps: [u64; 5],
    pools: Vec<(u64, Mem::Pool)>,
    pool_keys: Vec<((u8, u64), Mem::PoolMove)>,
    cash: u128,
    rights: u16,
    decisions: Vec<((u8, u64), Mem::Replacement)>,
    archive: Vec<((u8, u64), Mem::Closed)>,
    by_id: Vec<((u8, u64), u64)>,
    fills: Vec<(u64, Mem::Print)>,
}

fn image() -> Image {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        assert!(d.archive.check_shape(&d.economy));
        assert!(replacement::consistent(&d, &v.service.retired.borrow()).is_some());
        Ok(Image {
            venue,
            other: v.control(bo())?,
            stamps: core::array::from_fn(|i| v.movement(i)),
            pools: d.pools.iter().map(|(&id, &p)| (id, p)).collect(),
            pool_keys: d.pool_keys.iter().map(|(&k, &r)| (k, r)).collect(),
            cash: d.pool_cash,
            rights: d.funded_pools,
            decisions: d.replacements.iter().map(|(&k, &r)| (k, r)).collect(),
            archive: d.archive.tickets.iter().map(|(&k, &r)| (k, r)).collect(),
            by_id: d.archive.by_id.iter().map(|(&k, &r)| (k, r)).collect(),
            fills: d.archive.fills.iter().map(|(&k, &r)| (k, r)).collect(),
        })
    })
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

fn deposit(who: Principal, index: u64, amount: u128) -> Action {
    Action {
        who,
        index,
        amount,
        ..base(9, index, 1)
    }
}

// Each cash atom of the bounded model is 1,000 ckUSDC ledger atoms.
// Bo has a linked legacy success under the same numeric keys. He deposits
// the last whole unit after funding the pool with all nine available.
fn model(mut send: impl FnMut(Action)) {
    configure(&mut send);
    send(deposit(trader(), 1, 30_501_000));
    send(deposit(bo(), 2, 19_111_000));
    for (who, amount) in [(trader(), 500_000), (bo(), 100_000)] {
        send(Action {
            who,
            amount,
            extra: 120 * SECOND,
            ..base(4, 4, 2)
        });
        send(bid(who, 20));
    }
    send(Action {
        who: bo(),
        ..base(11, 20, 3)
    });
    send(Action {
        index: 20,
        ..bid(bo(), 21)
    });
    for (who, index, amount) in [(trader(), 1, 15 * CASH), (bo(), 2, 9 * CASH)] {
        send(pool::creation(who, 10, NAME, false, 4 * SECOND).unwrap());
        send(Action {
            who,
            index,
            amount,
            ..base(38, 11, 4)
        });
    }
    send(Action {
        when: 5 * SECOND,
        ..deposit(bo(), 3, CASH)
    });
}

fn take() -> Action {
    Action {
        index: 1,
        amount: 15 * CASH,
        ..base(39, 12, 10)
    }
}

// The IC model changes tick policy on its KEEP branch. Native rebind
// preserves rule 1. Check all 24 arrival orders under that fixed rule,
// then exercise a real deadline change in a separate test.
#[test]
fn two_requests_one_key_and_a_full_pool_return_in_all_rebind_orders() {
    let mut cases = 0;
    for large in 0..4 {
        for small in 0..4 {
            for release in 0..4 {
                if large == small || large == release || small == release {
                    continue;
                }
                cases += 1;
                std::thread::spawn(move || {
                    root::install(()).unwrap();
                    model(accept);
                    let initial = image();
                    let revision = initial.venue.economy.revision;
                    let first = large.min(small);
                    let winner = if large < small { big() } else { change(20, 21) };
                    let code = if large < small && large < release {
                        6
                    } else {
                        0
                    };
                    for i in 0..4 {
                        if i == large || i == small {
                            let request = if i == large { big() } else { change(20, 21) };
                            assert_eq!(runtime::submit(&request), if i == first { 0 } else { 10 });
                        } else if i == release {
                            accept(take());
                        } else {
                            let before = image();
                            rebind();
                            assert!(image() == before);
                        }
                        let state = image();
                        let d = &state.venue.economy;
                        let held = if i < first {
                            10_010_000
                        } else if code == 6 {
                            0
                        } else if large < small {
                            20_020_000
                        } else {
                            11_011_000
                        };
                        let cash = if i < release { 15 * CASH } else { 30 * CASH };
                        let u = d.user(1);
                        assert_eq!(
                            (u.free[0], u.held[0], u.locked[0]),
                            (cash - held, held, 501_000)
                        );
                        let b = d.user(2);
                        assert_eq!(
                            (b.free[0], b.held[0], b.locked[0]),
                            (CASH, 10_010_000, 101_000)
                        );
                        assert_eq!(
                            (state.cash, state.rights),
                            if i < release {
                                (24 * CASH, 2)
                            } else {
                                (9 * CASH, 1)
                            }
                        );
                        assert_eq!(
                            d.revision,
                            revision + u64::from(i >= release) + u64::from(i >= first)
                        );
                        assert_eq!(records().len() as u64, d.revision);
                        assert_eq!(
                            state.venue.positions.0,
                            3 + u64::from(i >= first && code == 0)
                        );
                        assert!(initial.venue.economy.transfers == d.transfers);
                        assert_eq!(state.stamps, initial.stamps);
                        assert_eq!((d.vault, d.treasury), ([0; 5], [0; 5]));
                        assert_eq!(state.other, initial.other);
                        assert_eq!(state.decisions.len(), usize::from(i >= first));
                        if i >= first {
                            check_receipt(winner, code, revision + 1 + u64::from(first > release));
                        }
                    }
                    let before = image();
                    assert_eq!(runtime::submit(&winner), engine::REPLAY);
                    assert!(image() == before);
                    root::shutdown().unwrap();
                })
                .join()
                .unwrap();
            }
        }
    }
    assert_eq!(cases, 24);
}

#[test]
fn mixed_legacy_success_refusal_and_pool_bytes_rebuild_every_prefix() {
    root::install(()).unwrap();
    let mut prefixes = Vec::new();
    let mut step = |a: Action| {
        accept(a);
        prefixes.push(image());
    };
    model(&mut step);
    step(Action {
        side: 1,
        extra: 45,
        ..base(23, 0, 8)
    });
    step(big());
    step(take());
    step(Action {
        when: 11 * SECOND,
        ..bid(trader(), 22)
    });
    let success = Action {
        when: 12 * SECOND,
        ..change(22, 23)
    };
    step(success);
    step(base(11, 23, 13));
    step(Action {
        side: 1,
        ..base(2, 0, 14)
    });
    let bytes = records();
    assert_eq!(bytes.len(), prefixes.len());
    for action in [big(), success] {
        let body = block::encode(&action).unwrap();
        assert_eq!(bytes.iter().filter(|b| *b == &body).count(), 1);
    }
    rebind();
    assert!(image() == *prefixes.last().unwrap());
    root::shutdown().unwrap();
    std::thread::spawn(move || {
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
fn archived_partially_filled_parent_loses_priority_and_successor_keeps_its_link() {
    root::install(()).unwrap();
    configure(accept);
    let seller = Principal::from_slice(&[23, 1]);
    accept(deposit(trader(), 1, 50_501_000));
    accept(deposit(bo(), 2, 200 * CASH));
    accept(Action {
        asset: 1,
        ..deposit(seller, 1, 3 * BTC)
    });
    accept(Action {
        amount: 500_000,
        extra: 120 * SECOND,
        ..base(4, 4, 2)
    });
    accept(Action {
        amount: 2 * BTC,
        ..bid(trader(), 20)
    });
    accept(bid(bo(), 20));
    let ask = Action {
        who: seller,
        price: 10 * PRICE,
        ..order(3, 3)
    };
    accept(ask);
    for key in 100..225 {
        accept(Action {
            price: PRICE,
            ..bid(bo(), key)
        });
    }
    let before = image();
    assert_eq!(before.venue.positions.0, 128);
    let old = before.venue.economy.user(1);
    assert_eq!(
        (old.free[0], old.held[0], old.locked[0], old.free[1]),
        (29_985_000, 10_010_000, 501_000, BTC)
    );
    let replace = Action {
        price: 10 * PRICE,
        ..change(20, 21)
    };
    accept(replace);
    let after = image();
    check_receipt(replace, 0, before.venue.economy.revision + 1);
    assert_eq!((after.venue.positions.0, after.venue.positions.1), (129, 1));
    assert_eq!(after.venue.positions.2[0], 2);
    assert_eq!(after.venue.positions.2[126], 129);
    assert_eq!(after.venue.links[126], 20);
    assert_eq!(after.venue.economy.head_order(), 127);
    assert!(old == after.venue.economy.user(1));
    let parent = after.archive.iter().find(|r| r.0 == (1, 20)).unwrap().1;
    assert_eq!(
        (
            parent.id,
            parent.status,
            parent.filled,
            parent.gross,
            parent.fee
        ),
        (1, 3, BTC, 10 * CASH, 5_000)
    );
    assert_eq!(after.fills.len(), 1);
    assert_eq!(after.fills[0].1.maker_key, 20);
    // Bo entered after Alice's original bid but before her replacement.
    // The next two lots at their common price must reach Bo first.
    accept(Action {
        when: 11 * SECOND,
        key: 5,
        amount: 2 * BTC,
        ..ask
    });
    accept(Action {
        when: 11 * SECOND,
        price: PRICE,
        ..bid(bo(), 225)
    });
    rebind();
    let final_image = image();
    assert_eq!(
        (final_image.venue.positions.0, final_image.venue.positions.1),
        (131, 3)
    );
    let makers: Vec<_> = final_image
        .fills
        .iter()
        .map(|(id, p)| (*id, p.maker, p.maker_key))
        .collect();
    assert_eq!(makers, vec![(1, 1, 20), (2, 2, 20), (3, 1, 21)]);
    let successor = final_image
        .archive
        .iter()
        .find(|r| r.0 == (1, 21))
        .unwrap()
        .1;
    assert_eq!(
        (
            successor.id,
            successor.parent,
            successor.status,
            successor.filled,
            successor.fee
        ),
        (129, 20, 2, BTC, 5_000)
    );
    let d = &final_image.venue.economy;
    let u = d.user(1);
    assert_eq!(
        (u.free[0], u.held[0], u.locked[0], u.free[1]),
        (29_990_000, 0, 501_000, 2 * BTC)
    );
    assert_eq!((d.vault[0], d.treasury[0]), (22_500, 22_500));
    assert_eq!(runtime::submit(&replace), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            price: 9 * PRICE,
            ..replace
        }),
        10
    );
    assert!(image() == final_image);
    root::shutdown().unwrap();
}

#[test]
fn full_live_book_replacement_uses_parent_slot_only_on_commit() {
    root::install(()).unwrap();
    configure(accept);
    accept(deposit(trader(), 1, 15 * CASH));
    accept(deposit(bo(), 2, 2000 * CASH));
    accept(bid(trader(), 20));
    for key in 100..227 {
        accept(bid(bo(), key));
    }
    let original = image();
    assert_eq!(original.venue.economy.head_order(), 128);
    // A genuinely unadmitted request remains available to the customer.
    assert_eq!(runtime::submit(&bid(bo(), 227)), 7);
    assert!(image() == original);
    let first = change(20, 21);
    accept(first);
    check_receipt(first, 0, original.venue.economy.revision + 1);
    let a = image();
    assert_eq!(a.archive.len(), 1);
    assert_eq!((a.archive[0].1.status, a.archive[0].1.key), (3, 20));
    assert_eq!(
        (
            a.venue.positions.0,
            a.venue.positions.2[127],
            a.venue.links[127]
        ),
        (129, 129, 20)
    );
    assert_eq!(a.venue.economy.head_order(), 128);
    // Refusal must release just the second parent's hold without
    // publishing a speculative admission, compaction or successor ID.
    let second = Action {
        index: 21,
        key: 22,
        ..big()
    };
    accept(second);
    check_receipt(second, 6, a.venue.economy.revision + 1);
    let b = image();
    assert_eq!(b.venue.positions, a.venue.positions);
    assert_eq!(b.archive, a.archive);
    assert_eq!(b.fills, a.fills);
    assert_eq!(b.venue.economy.user(1).free[0], 15 * CASH);
    assert_eq!(b.venue.economy.user(2).held[0], 127 * 10_010_000);
    accept(Action {
        when: 11 * SECOND,
        ..bid(bo(), 227)
    });
    rebind();
    let done = image();
    assert_eq!(done.venue.positions.0, 130);
    assert_eq!(done.venue.economy.head_order(), 128);
    assert_eq!(runtime::submit(&first), engine::REPLAY);
    assert_eq!(runtime::submit(&second), engine::REPLAY);
    assert_eq!(runtime::submit(&bid(trader(), 22)), 10);
    assert!(image() == done);
    root::shutdown().unwrap();
}

#[test]
fn resumed_and_overdue_replays_preserve_the_exact_business_refusal() {
    for code in [3, 5, 6, 12] {
        std::thread::spawn(move || {
            root::install(()).unwrap();
            model(accept);
            if code == 3 {
                accept(Action {
                    side: 1,
                    ..base(2, 0, 6)
                });
            }
            let a = match code {
                5 => Action {
                    price: 0,
                    ..change(20, 21)
                },
                6 => big(),
                12 => Action {
                    extra: 10 * SECOND,
                    ..change(20, 21)
                },
                _ => change(20, 21),
            };
            let before = image();
            accept(a);
            let accepted = before.venue.economy.revision + 1;
            check_receipt(a, code, accepted);
            assert_eq!(image().venue.positions, before.venue.positions);
            if code == 3 {
                accept(base(2, 0, 10));
            }
            accept(take());
            // A fresh cash deposit or the end of a pause may make an
            // otherwise identical request affordable. Replaying is inert.
            let before = image();
            assert_eq!(before.venue.economy.user(1).free[0], 30 * CASH);
            assert_eq!(before.venue.economy.user(1).held[0], 0);
            let later = Action {
                when: 31 * SECOND,
                ..a
            };
            for different in [
                Action { index: 99, ..later },
                Action {
                    price: later.price + 1,
                    ..later
                },
                Action {
                    amount: later.amount + 1,
                    ..later
                },
                Action {
                    extra: later.extra + 1,
                    ..later
                },
            ] {
                assert_eq!(runtime::submit(&different), 10);
            }
            assert_eq!(runtime::submit(&later), engine::REPLAY);
            rebind();
            check_receipt(a, code, accepted);
            assert!(image() == before);
            root::shutdown().unwrap();
        })
        .join()
        .unwrap();
    }
}

#[test]
fn maker_refusal_cannot_leak_a_plan_and_duplicate_cannot_fire_a_due_lease() {
    root::install(()).unwrap();
    model(accept);
    accept(Action {
        side: 1,
        extra: 5,
        ..base(23, 0, 5)
    });
    let before = image();
    assert_eq!(before.venue.control.cutoff_ns, 10 * SECOND);
    let bytes = records();
    // The stale action bypasses only the scheduler preflight. The final
    // maker reducer refuses after the earlier reducers prepared plans.
    for a in [change(20, 21), big()] {
        assert_eq!(dispatch(a), 12);
        assert!(image() == before);
        assert_eq!(records(), bytes);
    }
    let a = Action {
        when: 9 * SECOND,
        ..change(20, 21)
    };
    accept(a);
    let after = image();
    assert_eq!(after.venue.control.cutoff_ns, 14 * SECOND);
    assert_eq!(
        after.venue.economy.revision,
        before.venue.economy.revision + 1
    );
    assert_eq!(
        runtime::submit(&Action {
            when: 14 * SECOND,
            ..a
        }),
        engine::REPLAY
    );
    assert_eq!(
        runtime::submit(&Action {
            when: 14 * SECOND,
            ..big()
        }),
        10
    );
    assert!(image() == after);
    assert_eq!(
        root::with(|app| app.venue().sweep(app.history(), 14 * SECOND)),
        0
    );
    let expired = image();
    assert_eq!(expired.venue.control.fired_ns, 14 * SECOND);
    assert_eq!(expired.venue.economy.user(1).free[0], 15 * CASH);
    check_receipt(a, 0, after.venue.economy.revision);
    assert_eq!(
        runtime::submit(&Action {
            when: 40 * SECOND,
            ..a
        }),
        engine::REPLAY
    );
    assert!(image() == expired);
    root::shutdown().unwrap();
}

#[test]
fn late_journal_refusal_rolls_back_both_replacement_outcomes() {
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 7;
    root::install_with_history(&chains).unwrap();
    configure(accept);
    accept(deposit(trader(), 1, 15 * CASH));
    accept(bid(trader(), 20));
    let before = image();
    let bytes = records();
    assert_eq!(bytes.len(), 7);
    for a in [big(), change(20, 21)] {
        assert_eq!(runtime::submit(&a), 251);
        assert!(image() == before);
        assert_eq!(records(), bytes);
    }
    root::shutdown().unwrap();
}

#[test]
fn refused_successor_owns_both_swap_legs_payments_stages_and_pool_keys() {
    root::install(()).unwrap();
    model(accept);
    accept(Action {
        op: 36,
        ..order(15, 6)
    });
    let original = image();
    for key in [1, 4, 10, 11, 15, 20] {
        assert_eq!(runtime::submit(&change(20, key)), 10);
    }
    assert!(image() == original);
    accept(big());
    let before = image();
    let prefix = records();
    // Simulate a delayed block claim from before the replacement.
    // These enter below the API and below the scheduler's key check.
    for op in [
        3, 4, 9, 10, 12, 13, 14, 16, 18, 27, 28, 29, 33, 34, 35, 36, 38, 39, 40,
    ] {
        let a = Action {
            op,
            index: 80,
            extra: 99 * SECOND,
            ..order(21, 10)
        };
        assert_eq!(dispatch(a), 10, "op {op}");
        if matches!(op, 18 | 28) {
            assert_eq!(
                dispatch(Action {
                    key: 80,
                    index: 21,
                    ..a
                }),
                10
            );
        }
    }
    let creation = pool::creation(trader(), 21, NAME, false, 10 * SECOND).unwrap();
    assert_eq!(
        root::with(|app| app.venue().create_named(app.history(), creation, NAME)),
        10
    );
    assert!(image() == before);
    assert_eq!(records(), prefix);
    root::read(|app| {
        let v = app.venue();
        let reply = v.replacement_receipt(trader(), 21)?.unwrap();
        assert_eq!(
            (reply.code, reply.placed, reply.cancelled, reply.old_key),
            (6, false, true, 20)
        );
        // Bo has a legacy order with the same numeric successor. Never
        // expose Alice's decision or infer a combined record for Bo.
        assert!(v.replacement_receipt(bo(), 21)?.is_none());
        Ok(())
    });
    // The block number is not a second order key.
    accept(Action {
        amount: 1,
        index: 21,
        ..base(9, 80, 10)
    });
    rebind();
    assert_eq!(image().venue.economy.user(1).free[0], 15 * CASH + 1);
    root::shutdown().unwrap();
}

#[test]
fn invalid_rule_foreign_closed_and_expired_parents_never_claim_a_key() {
    root::install(()).unwrap();
    model(accept);
    let a = change(20, 21);
    let before = image();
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
        (
            Action {
                who: bo(),
                key: 22,
                ..a
            },
            13,
        ),
        (Action { index: 999, ..a }, 8),
        (Action { index: 0, ..a }, 5),
        (Action { key: 0, ..a }, 5),
        (
            Action {
                target_price: 0,
                ..a
            },
            5,
        ),
        (
            Action {
                target_price: 2,
                ..a
            },
            5,
        ),
        (
            Action {
                target_price: 257,
                ..a
            },
            5,
        ),
        (
            Action {
                target_amount: 1,
                ..a
            },
            5,
        ),
        (Action { when: 0, ..a }, 5),
        (Action { minter: bo(), ..a }, 5),
        (Action { peer: bo(), ..a }, 5),
        (Action { asset: 0, ..a }, 5),
        (Action { asset: 5, ..a }, 5),
        (Action { asset: 2, ..a }, 10),
        (Action { side: 1, ..a }, 10),
        (Action { side: 2, ..a }, 5),
    ] {
        assert_eq!(dispatch(bad), code);
    }
    assert!(image() == before);
    accept(Action {
        extra: 11 * SECOND,
        ..a
    });
    let next = Action {
        when: 11 * SECOND,
        ..change(21, 22)
    };
    let live = image();
    assert_eq!(dispatch(next), 13);
    assert!(image() == live);
    // Normal delivery commits expiry separately. Neither path treats
    // expiration of a parent as a successful cancellation.
    assert_eq!(runtime::submit(&next), 13);
    let expired = image();
    assert_eq!(
        expired.venue.economy.revision,
        live.venue.economy.revision + 1
    );
    assert_eq!(expired.venue.economy.user(1).free[0], 15 * CASH);
    assert!(receipt(1, 22).is_none());
    accept(Action {
        when: 12 * SECOND,
        ..bid(trader(), 22)
    });
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn rebind_rejects_malformed_decisions_duplicate_parents_and_wrong_links() {
    root::install(()).unwrap();
    model(accept);
    accept(big());
    accept(take());
    accept(Action {
        when: 10 * SECOND,
        ..bid(trader(), 22)
    });
    let success = change(22, 23);
    accept(success);
    let before = image();
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let retired = v.service.retired.borrow();
        let valid = |d: &Mem::Data| replacement::consistent(d, &retired).is_some();
        let key = (1, 21);
        let row = d.replacements[&key];
        let placed = d.replacements[&(1, 23)];
        assert!(valid(&d));
        for bad in [
            Mem::Replacement { rule: 0, ..row },
            Mem::Replacement { revision: 0, ..row },
            Mem::Replacement {
                revision: placed.revision + 1,
                ..row
            },
            Mem::Replacement {
                revision: placed.revision,
                ..row
            },
            Mem::Replacement { when_ns: 0, ..row },
            Mem::Replacement { old_key: 0, ..row },
            Mem::Replacement { old_key: 99, ..row },
            Mem::Replacement { old_key: 22, ..row },
            Mem::Replacement { asset: 2, ..row },
            Mem::Replacement { side: 1, ..row },
            Mem::Replacement { code: 0, ..row },
            Mem::Replacement { code: 3, ..row },
            Mem::Replacement { code: 251, ..row },
        ] {
            d.replacements.insert(key, bad);
            assert!(!valid(&d), "{bad:?}");
        }
        d.replacements.remove(&key);
        assert!(!valid(&d));
        for bad in [
            (0, 21),
            (3, 21),
            (1, 0),
            (1, 1),
            (1, 4),
            (1, 10),
            (1, 11),
            (1, 20),
            (1, 22),
        ] {
            d.replacements.insert(bad, row);
            assert!(!valid(&d), "{bad:?}");
            d.replacements.remove(&bad);
        }
        d.replacements.insert(key, row);
        for bad in [
            Mem::Replacement {
                amount: placed.amount + 1,
                ..placed
            },
            Mem::Replacement {
                price: placed.price + 1,
                ..placed
            },
            Mem::Replacement {
                deadline_ns: placed.deadline_ns + 1,
                ..placed
            },
            Mem::Replacement { code: 6, ..placed },
        ] {
            d.replacements.insert((1, 23), bad);
            assert!(!valid(&d), "{bad:?}");
        }
        d.replacements.insert((1, 23), placed);
        let slot = d.economy.head_order() as usize - 1;
        d.replaced_key[slot] = 20;
        assert!(!valid(&d));
        d.replaced_key[slot] = 22;
        assert!(valid(&d));
        assert!(replacement::matches_record(&d, &big(), row.revision));
        for changed in [
            change(20, 21),
            Action {
                when: 11 * SECOND,
                ..big()
            },
            Action { who: bo(), ..big() },
        ] {
            assert!(!replacement::matches_record(&d, &changed, row.revision));
        }
        Ok(())
    });
    rebind();
    assert!(image() == before);
    root::shutdown().unwrap();
}

#[test]
fn replacing_cannot_consume_the_pool_return_or_recovery_budget() {
    root::install(()).unwrap();
    model(accept);
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        let rights = u64::from(d.funded_pools);
        assert_eq!(rights, 2);
        for remaining in 0..=history::RECOVERY_RESERVE + rights + 1 {
            let used = history::MAX_RECORDS - remaining + rights;
            for a in [change(20, 21), big()] {
                assert_eq!(
                    history::admit(used, &d.economy, &a, 0, 0),
                    remaining > history::RECOVERY_RESERVE + rights
                );
            }
            assert_eq!(pool::admit(&d, &take(), remaining), remaining >= rights);
            assert_eq!(
                history::admit(used, &d.economy, &base(11, 20, 10), 0, 0),
                remaining > rights
            );
        }
        Ok(())
    });
    root::shutdown().unwrap();
}

#[test]
fn ready_stage_has_priority_and_busy_does_not_consume_the_parent() {
    root::install(()).unwrap();
    configure(accept);
    accept(deposit(trader(), 1, 15 * CASH));
    accept(deposit(bo(), 2, 15 * CASH));
    accept(bid(trader(), 20));
    root::with(|app| {
        let publishers = std::array::from_fn(|i| Principal::from_slice(&[70 + i as u8, 2]));
        assert_eq!(app.prices().configure(1, publishers)?, 0);
        Ok(())
    });
    accept(Action {
        op: 35,
        index: 1,
        when: 5 * SECOND,
        extra: 25 * SECOND,
        ..bid(bo(), 20)
    });
    let a = Action {
        when: 20 * SECOND,
        ..change(20, 21)
    };
    let before = image();
    assert_eq!(runtime::submit(&a), 7);
    assert!(image() == before);
    assert_eq!(
        root::with(|app| app.venue().service_stage(app.history(), a.when)),
        0
    );
    assert_eq!(image().venue.economy.user(2).free[0], 15 * CASH);
    accept(a);
    check_receipt(a, 0, before.venue.economy.revision + 2);
    rebind();
    root::shutdown().unwrap();
}

#[test]
fn crossing_sell_uses_released_base_once_and_settles_at_the_rival_bid() {
    root::install(()).unwrap();
    configure(accept);
    accept(Action {
        asset: 1,
        ..deposit(trader(), 1, BTC)
    });
    accept(deposit(bo(), 2, 15 * CASH));
    accept(order(20, 3));
    accept(bid(bo(), 20));
    let before = image();
    let a = Action {
        side: 1,
        price: 9 * PRICE,
        extra: 0,
        ..change(20, 21)
    };
    accept(a);
    let after = image();
    check_receipt(a, 0, before.venue.economy.revision + 1);
    let d = &after.venue.economy;
    let u = d.user(1);
    let b = d.user(2);
    assert_eq!((u.free[0], u.held[1], u.free[1]), (9_990_000, 0, 0));
    assert_eq!((b.free[0], b.held[0], b.free[1]), (4_995_000, 0, BTC));
    assert_eq!((d.vault[0], d.treasury[0]), (7_500, 7_500));
    assert_eq!(after.stamps, before.stamps);
    assert_eq!(runtime::submit(&a), engine::REPLAY);
    assert_eq!(runtime::submit(&change(21, 22)), 13);
    rebind();
    assert!(image() == after);
    root::shutdown().unwrap();
}

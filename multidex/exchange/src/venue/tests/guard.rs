//! Exercise PriceAdmission.tla through the venue thunk and the complete
//! Rechain tree. Native callers start at the authenticated action boundary.
//! Controller and customer Wire checks run separately on the installed Wasm.
use super::super::guard::approve;
use super::*;

// 100 ckBTC makes a tick of E8 price worth exactly one atom of ckUSDC.
const LOT: u128 = 100 * 100_000_000;
const MARK: u128 = 1_001;
const WALLET: u128 = 15_000;

fn counterparty() -> Principal {
    Principal::from_slice(&[22, 1])
}

fn activate() -> Action {
    Action {
        who: Principal::from_slice(&[23, 1]),
        index: 1,
        ..base(46, 0, 21)
    }
}

fn accept(a: Action) {
    assert_eq!(runtime::submit(&a), 0, "op {}, key {}", a.op, a.key);
}

fn configure(epoch: u64) {
    root::with(|app| {
        let ids = std::array::from_fn(|i| Principal::from_slice(&[70 + i as u8, 2]));
        assert_eq!(app.prices().configure(epoch, ids)?, 0);
        Ok(())
    });
}

fn publish(asset: u8, round: u64, price: u128, second: u64) {
    root::with(|app| {
        app.prices()
            .test_publish(asset, 1, round, price, second * SECOND)?;
        assert!(app.prices().check()?);
        Ok(())
    });
}

fn seed(mut submit: impl FnMut(Action)) {
    configure(1);
    for asset in 0..5 {
        submit(Action {
            asset,
            peer: Principal::from_slice(&[40 + asset, 1]),
            minter: Principal::from_slice(&[60 + asset, 1]),
            ..base(1, 0, 1)
        });
    }
    for (index, who) in [(1, trader()), (2, counterparty())] {
        for (asset, amount) in [(0, WALLET), (1, 3 * LOT)] {
            submit(Action {
                asset,
                amount,
                who,
                index,
                ..base(9, index + u64::from(asset) * 2, 1)
            });
        }
    }
    // Use real reports for all rounds. Rounds 1 through 6 precede the
    // model's reviewed publication at 20s, accepted at 21s.
    for round in 1..=7 {
        publish(1, round, MARK, 3 * round - 1);
    }
    for asset in 2..=4 {
        publish(asset, 1, MARK, 20);
    }
}

fn install() {
    root::install(()).unwrap();
    seed(accept);
    accept(activate());
}

fn rebind() -> bool {
    root::read(|app| {
        Ok(app
            .venue()
            .rebuild(app.history(), Principal::anonymous())
            .is_ok())
    })
}

fn finish() {
    assert!(rebind());
    root::shutdown().unwrap();
}

fn parent(side: u8, waiting: bool) -> Action {
    // At 300 the 10-lot bid costs 3,003 atoms. Even a low, resting
    // opposite quote can be introduced while the parent is still waiting.
    Action {
        side,
        price: if side == 0 { 300 } else { 2_000 },
        amount: if side == 0 { 10 * LOT } else { 2 * LOT },
        op: if waiting { 33 } else { 10 },
        index: u64::from(waiting),
        extra: if waiting { 211 * SECOND } else { 0 },
        ..order(20, 196)
    }
}

fn opposite(side: u8, touch: u128) -> Action {
    Action {
        side: 1 - side,
        who: counterparty(),
        price: touch,
        amount: LOT,
        ..order(20, 197)
    }
}

fn change(op: u8, side: u8, price: u128, touch: u128) -> Action {
    let mut a = Action {
        op,
        index: 20,
        side,
        amount: LOT,
        price,
        target_amount: if op == 41 { 0 } else { 1 },
        extra: (if matches!(op, 43 | 45) { 240 } else { 215 }) * SECOND,
        ..order(21, 200)
    };
    approve(&mut a, 1, 7, MARK, touch);
    a
}

fn legacy(a: Action) -> Action {
    Action {
        target_amount: if a.op == 41 { 0 } else { (1 << 64) | 1 },
        target_price: 1,
        peer: Principal::anonymous(),
        minter: Principal::anonymous(),
        ..a
    }
}

fn evidence(touch: u128) -> Mem::GuardReceipt {
    Mem::GuardReceipt {
        epoch: 1,
        round: 7,
        mark: MARK,
        touch,
        observed_ns: 20 * SECOND,
        applied_ns: 21 * SECOND,
        source: 1,
    }
}

#[derive(PartialEq)]
struct Image {
    venue: Snapshot,
    movements: [u64; 5],
    other: maker::Control,
    activation: u64,
    evidence: Vec<((u8, u64), Mem::GuardReceipt)>,
    immediate: Vec<((u8, u64), Mem::Replacement)>,
    staged: Vec<((u8, u64), Mem::StageReplacement)>,
    counts: [[u32; 27]; 2],
    stages: Vec<((u8, u64), Mem::Stage)>,
    pending: Vec<Mem::OpenStage>,
    keys: Vec<((u8, u64), u64)>,
    totals: [u64; 16],
    queue: (u64, u8, u8),
}

fn image() -> Image {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        Ok(Image {
            venue,
            movements: core::array::from_fn(|i| v.movement(i)),
            other: v.control(counterparty())?,
            activation: d.guard_revision,
            evidence: d.guard_receipts.iter().map(|(&k, &r)| (k, r)).collect(),
            immediate: d.replacements.iter().map(|(&k, &r)| (k, r)).collect(),
            staged: d.stage_replacements.iter().map(|(&k, &r)| (k, r)).collect(),
            counts: [d.replacement_counts, d.stage_replacement_counts],
            stages: d.stages.iter().map(|(&k, &r)| (k, r)).collect(),
            pending: d.pending.to_vec(),
            keys: d.stage_keys.iter().map(|(&k, &r)| (k, r)).collect(),
            totals: d.stage_totals,
            queue: (d.stage_head, d.stage_count, d.waiting_limits),
        })
    })
}

fn unchanged(attempts: impl FnOnce()) {
    let before = image();
    let prefix = records();
    attempts();
    assert!(image() == before);
    assert_eq!(records(), prefix);
}

fn check_balance(held: u128, side: u8) {
    runtime::inspect(|d| {
        let u = d.user(1);
        let i = side as usize;
        let total = if i == 0 { WALLET } else { 3 * LOT };
        assert_eq!((u.free[i], u.held[i], u.locked[i]), (total - held, held, 0));
        assert_eq!(d.vault[0] + d.treasury[0], 0);
    });
}

#[test]
fn guarded_stages_match_the_model_at_exact_observation_age() {
    // No earlier clipping or rounding of the 1,001 E8 mark. The 100x
    // upper failure wins over both the collar and insufficient funds.
    for (side, p, touch, code, held) in [
        (0, 100_101, 11, 24, 0),
        (1, 10, 1_100, 25, 0),
        (0, 1_052, 1_000, 26, 0),
        (1, 950, 1_000, 26, 0),
        (0, 1_052, 1_052, 26, 0),
        (1, 950, 950, 26, 0),
        (0, 20_000, 0, 6, 0),
        (0, 1_001, 11, 0, 1_003),
        (0, 1_052, 0, 0, 1_054),
        (0, 1_051, 900, 0, 1_053),
        (1, 951, 1_100, 0, LOT),
    ] {
        std::thread::spawn(move || {
            install();
            accept(parent(side, true));
            if touch != 0 {
                accept(opposite(side, touch));
            }
            check_balance(if side == 0 { 3_003 } else { 2 * LOT }, side);
            let before = image();
            let a = change(42, side, p, touch);
            accept(a);
            let after = image();
            let revision = before.venue.economy.revision + 1;
            assert_eq!(after.venue.economy.revision, revision);
            assert_eq!(records().len() as u64, revision);
            assert_eq!(after.evidence, vec![((1, 21), evidence(touch))]);
            assert_eq!(after.staged.len(), 1);
            let row = after.staged[0].1;
            assert_eq!(
                (row.rule, row.code, row.revision, row.when_ns),
                (2, code, revision, a.when)
            );
            assert_eq!((row.old_key, row.price, row.amount), (20, p, LOT));
            assert_eq!(after.counts[1][usize::from(code)], 1);
            assert_eq!(after.venue.positions, before.venue.positions);
            assert_eq!(after.movements, before.movements);
            let old = after.stages.iter().find(|r| r.0 == (1, 20)).unwrap().1;
            assert_eq!((old.status, old.final_ns), (20, a.when));
            let successor = after.stages.iter().find(|r| r.0 == (1, 21));
            assert_eq!(successor.map(|r| r.1.reserved), (code == 0).then_some(held));
            assert_eq!(after.queue.1, u8::from(code == 0));
            check_balance(held, side);
            // Even expired approval and fresh, different valuation cannot
            // replace the original receipt or induce a second cancellation.
            publish(1, 8, 1_000, 200);
            unchanged(|| {
                for t in [201, 220] {
                    let again = Action {
                        when: t * SECOND,
                        ..a
                    };
                    assert_eq!(runtime::submit(&again), engine::REPLAY);
                    assert_eq!(runtime::submit(&legacy(again)), 10);
                    assert_eq!(
                        runtime::submit(&Action {
                            price: p + 1,
                            ..again
                        }),
                        10
                    );
                }
            });
            finish();
        })
        .join()
        .unwrap();
    }
}

#[test]
fn changed_approval_preserves_parent_and_key_before_cancellation() {
    install();
    accept(parent(0, false));
    let reviewed = change(44, 0, 1_052, 0);
    accept(opposite(0, 1_000));
    let approved = change(44, 0, 1_052, 1_000);
    unchanged(|| {
        for a in [reviewed, legacy(approved)] {
            assert_eq!(runtime::submit(&a), 23);
        }
        for (round, mark) in [(6, MARK), (7, MARK - 1)] {
            let mut other = approved;
            approve(&mut other, 1, round, mark, 1_000);
            assert_eq!(runtime::submit(&other), 23);
        }
        assert_eq!(
            runtime::submit(&Action {
                extra: approved.when,
                ..approved
            }),
            12
        );
    });
    check_balance(3_003, 0);
    accept(approved);
    let after = image();
    assert_eq!(after.staged[0].1.code, 26);
    assert_eq!(after.evidence[0].1, evidence(1_000));
    check_balance(0, 0);
    finish();
}

#[test]
fn activation_requires_four_accepted_marks_and_survives_rotation() {
    root::install(()).unwrap();
    configure(1);
    let active = activate();
    unchanged(|| {
        for asset in 1..=4 {
            assert_eq!(runtime::submit(&active), 22);
            publish(asset, 1, MARK, 20);
        }
        // The observation has arrived, but application is still in the future.
        assert_eq!(
            runtime::submit(&Action {
                when: 21 * SECOND - 1,
                ..active
            }),
            22
        );
        assert_eq!(runtime::submit(&Action { index: 2, ..active }), 22);
    });
    accept(active);
    assert_eq!(image().activation, 1);
    root::with(|app| {
        app.venue().memory.write()?.guard_revision = 0;
        Ok(())
    });
    assert!(!rebind());
    root::with(|app| {
        app.venue().memory.write()?.guard_revision = 1;
        Ok(())
    });
    configure(2);
    unchanged(|| {
        assert_eq!(runtime::submit(&active), engine::REPLAY);
        assert_eq!(runtime::submit(&order(30, 22)), 22);
    });
    finish();
}

#[test]
fn pending_jump_and_one_nanosecond_stale_cannot_reprice_a_replacement() {
    install();
    accept(parent(0, false));
    publish(1, 8, 2_500, 198);
    let m = root::read(|app| Ok(app.prices().mark(1, 200 * SECOND)?));
    assert_eq!((m.published, m.price, m.pending), (7, MARK, 2_500));
    let a = change(41, 0, 1_052, 0);
    unchanged(|| {
        let mut pending = a;
        approve(&mut pending, 1, 8, 2_500, 0);
        assert_eq!(runtime::submit(&pending), 23);
        let late = Action {
            when: a.when + 1,
            ..a
        };
        assert_eq!(runtime::submit(&late), 22);
        assert_eq!(runtime::submit(&Action { key: 30, ..late }), 22);
    });
    check_balance(3_003, 0);
    configure(2);
    unchanged(|| {
        let later = 201 * SECOND;
        assert_eq!(runtime::submit(&Action { when: later, ..a }), 22);
        // Original explicit terms still return the old decision.
        assert_eq!(
            runtime::submit(&Action {
                when: later,
                ..parent(0, false)
            }),
            engine::REPLAY
        );
        assert_eq!(
            runtime::submit(&Action {
                key: 21,
                when: later,
                ..parent(0, false)
            }),
            22
        );
    });
    accept(base(11, 20, 201));
    check_balance(0, 0);
    finish();
}

#[test]
fn an_expiring_opposite_quote_invalidates_review_and_only_releases_its_own_hold() {
    install();
    accept(parent(0, false));
    accept(Action {
        extra: 200 * SECOND,
        ..opposite(0, 1_052)
    });
    let old = change(45, 0, 1_052, 1_052);
    let before = records().len();
    assert_eq!(runtime::submit(&old), 23);
    let swept = records();
    assert_eq!(swept.len(), before + 1);
    assert_eq!(
        block::decode::<Action>(swept.last().unwrap()).unwrap().op,
        24
    );
    let after = image();
    assert!(after.evidence.is_empty() && after.staged.is_empty());
    assert_eq!(after.venue.economy.user(2).held[1], 0);
    check_balance(3_003, 0);
    accept(change(45, 0, 1_052, 0));
    check_balance(1_054, 0);
    assert_eq!(image().staged[0].1.code, 0);
    finish();
}

#[test]
fn guarded_immediate_decision_replays_exact_evidence_even_after_a_fill() {
    install();
    accept(parent(0, false));
    accept(opposite(0, 1_000));
    let a = Action {
        extra: 0,
        ..change(41, 0, 1_051, 1_000)
    };
    unchanged(|| {
        assert_eq!(runtime::submit(&legacy(a)), 23);
        assert_eq!(runtime::submit(&Action { extra: a.when, ..a }), 12);
    });
    accept(a);
    let after = image();
    assert_eq!(after.evidence, vec![((1, 21), evidence(1_000))]);
    assert_eq!(after.immediate.len(), 1);
    let row = after.immediate[0].1;
    assert_eq!((row.rule, row.code, row.price), (2, 0, 1_051));
    let d = &after.venue.economy;
    let buyer = d.user(1);
    let seller = d.user(2);
    assert_eq!(
        (buyer.free[0], buyer.held[0], buyer.free[1]),
        (13_999, 0, 4 * LOT)
    );
    assert_eq!(
        (seller.free[0], seller.held[1], seller.free[1]),
        (16_000, 0, 2 * LOT)
    );
    assert_eq!(
        buyer.free[0] + seller.free[0] + d.treasury[0] + d.vault[0],
        2 * WALLET
    );
    configure(2);
    unchanged(|| {
        let retry = Action {
            when: 300 * SECOND,
            ..a
        };
        assert_eq!(runtime::submit(&retry), engine::REPLAY);
        assert_eq!(runtime::submit(&legacy(retry)), 10);
        for (epoch, round, mark, touch) in [
            (2, 7, MARK, 1_000),
            (1, 8, MARK, 1_000),
            (1, 7, MARK + 1, 1_000),
            (1, 7, MARK, 0),
        ] {
            let mut other = retry;
            approve(&mut other, epoch, round, mark, touch);
            assert_eq!(runtime::submit(&other), 10);
        }
    });
    finish();
}

#[test]
fn journal_refusal_cannot_commit_a_guarded_cancellation_or_evidence() {
    let mut chains = history::config(Principal::anonymous());
    // Five ledgers, four credits, activation and the resting parent.
    chains[0].limits.max_local_records = 11;
    root::install_with_history(&chains).unwrap();
    seed(accept);
    accept(activate());
    accept(parent(0, false));
    assert_eq!(records().len(), 11);
    unchanged(|| {
        for op in [41, 44] {
            for p in [1_052, 20_000, 100_101] {
                assert_eq!(runtime::submit(&change(op, 0, p, 0)), 251);
            }
        }
    });
    check_balance(3_003, 0);
    finish();
}

#[test]
fn rebind_compares_complete_price_evidence_and_cutover_against_private_history() {
    install();
    accept(parent(0, false));
    accept(opposite(0, 1_000));
    accept(change(41, 0, 1_052, 1_000));
    check_balance(0, 0);
    let before = image();
    assert_eq!(before.immediate[0].1.code, 26);
    assert!(rebind());
    let saved = evidence(1_000);
    let id = (1, 21);
    let edit = |update: fn(&mut Mem::Data)| {
        root::with(|app| {
            let v = app.venue();
            let mut d = v.memory.write()?;
            update(&mut d);
            Ok(())
        })
    };
    for bad in [
        Mem::GuardReceipt { epoch: 2, ..saved },
        Mem::GuardReceipt { round: 6, ..saved },
        Mem::GuardReceipt { source: 2, ..saved },
        Mem::GuardReceipt {
            observed_ns: 20 * SECOND + 1,
            ..saved
        },
        Mem::GuardReceipt {
            applied_ns: 21 * SECOND + 1,
            ..saved
        },
        Mem::GuardReceipt {
            mark: 1_000,
            ..saved
        },
        Mem::GuardReceipt {
            touch: 999,
            ..saved
        },
    ] {
        root::with(|app| {
            app.venue().memory.write()?.guard_receipts.insert(id, bad);
            Ok(())
        });
        assert!(!rebind(), "changed evidence {bad:?}");
    }
    edit(|d| {
        d.guard_receipts.remove(&(1, 21));
    });
    assert!(!rebind());
    edit(|d| {
        d.guard_receipts.insert((1, 21), evidence(1_000));
        d.guard_receipts.insert((2, 21), evidence(1_000));
    });
    assert!(!rebind());
    edit(|d| {
        d.guard_receipts.remove(&(2, 21));
        d.guard_revision += 1;
    });
    assert!(!rebind());
    edit(|d| {
        d.guard_revision -= 1;
    });
    assert!(image() == before);
    finish();
}

#[test]
fn replay_original_actions_through_three_owners_without_live_prices() {
    root::install(()).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a| {
        accept(a);
        checkpoints.push(image());
    };
    seed(&mut step);
    // A legacy replacement predating activation keeps its rule and may be
    // the parent of a guarded stage. Its resting ticket has global ID 2.
    step(Action {
        when: 22 * SECOND,
        ..parent(0, false)
    });
    let old = legacy(Action {
        when: 23 * SECOND,
        extra: 0,
        ..change(41, 0, 300, 0)
    });
    step(old);
    step(Action {
        when: 24 * SECOND,
        ..activate()
    });
    step(Action {
        side: 1,
        extra: 30,
        ..base(23, 0, 195)
    });
    step(Action {
        key: 30,
        amount: LOT,
        ..parent(0, false)
    });
    let refusal = Action {
        key: 31,
        index: 30,
        ..change(41, 0, 100_101, 0)
    };
    step(refusal);
    let mut next = Action {
        index: 21,
        key: 22,
        target_amount: 2,
        ..change(44, 0, 1_052, 0)
    };
    approve(&mut next, 1, 7, MARK, 0);
    step(next);
    check_balance(1_054, 0);
    // The opposite quote arrives after authorization. The new mark would
    // now disallow a fresh bid at 1,052. Release uses the admitted terms.
    step(Action {
        when: 200 * SECOND,
        ..opposite(0, 1_000)
    });
    publish(1, 8, 1_000, 201);
    assert_eq!(
        root::with(|app| app.venue().service_stage(app.history(), 202 * SECOND)),
        0
    );
    let filled = image();
    let buyer = filled.venue.economy.user(1);
    assert_eq!(
        (buyer.free[0], buyer.held[0], buyer.free[1]),
        (13_999, 0, 4 * LOT)
    );
    assert_eq!(filled.evidence.len(), 2);
    assert_eq!(filled.counts[0][24], 1);
    assert_eq!(filled.counts[1][0], 1);
    checkpoints.push(filled);
    configure(2);
    unchanged(|| {
        for a in [old, refusal, next] {
            assert_eq!(
                runtime::submit(&Action {
                    when: 300 * SECOND,
                    ..a
                }),
                engine::REPLAY
            );
        }
    });
    let payloads = records();
    assert_eq!(payloads.len(), checkpoints.len());
    assert_eq!(
        payloads
            .iter()
            .filter(|b| **b == block::encode(&old).unwrap())
            .count(),
        1
    );
    finish();

    std::thread::spawn(move || {
        root::install(()).unwrap();
        for (i, (payload, expected)) in payloads.iter().zip(checkpoints).enumerate() {
            let a = block::decode::<Action>(payload).unwrap();
            assert_eq!(&block::encode(&a).unwrap(), payload);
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

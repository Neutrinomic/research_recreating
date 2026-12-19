//! TimeoutPolicy local wallet cases. The private op 30 carries the selection
//! made at service time. Replaying a record must never look up today's mark.
use super::*;

// AT is the acceptance time. The old hard deadline END is now the first
// possible stall decision, with five seconds left for an extended order.
const HARD: u64 = AT + 20 * SECOND;

fn extended(who: Principal, op: u8) -> Action {
    Action {
        op,
        extra: HARD,
        price: 12 * PRICE,
        ..buy(who)
    }
}

fn prior(who: Principal) -> Action {
    // A round dispatched in the acceptance tick is not a later round.
    Action {
        side: 3,
        amount: AT.into(),
        target_amount: (AT + 1).into(),
        target_price: (AT + 2).into(),
        price: 10 * PRICE,
        when: END,
        ..release(who)
    }
}

fn unavailable(who: Principal) -> Action {
    Action {
        who,
        asset: 1,
        index: 1,
        side: 5,
        ..base(30, 2, 26)
    }
}

fn rebuild() {
    root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
}

#[test]
fn extended_consent_is_bound_to_the_key_and_survives_keep_checks() {
    root::install(()).unwrap();
    fund(accept);
    let before = image();
    for (op, legacy) in [(34, 29), (35, 33)] {
        let a = extended(trader(), op);
        for extra in [AT, END - 1, END, AT + 60 * SECOND + 1, u64::MAX] {
            assert_eq!(submit(Action { extra, ..a }), 12);
        }
        assert_eq!(submit(Action { op: legacy, ..a }), 12);
    }
    assert!(image() == before);
    let bid = Action {
        extra: AT + 60 * SECOND,
        ..extended(trader(), 35)
    };
    let fok = Action {
        extra: END + 1,
        ..extended(other(), 34)
    };
    accept(bid);
    accept(fok);
    rebuild();
    let held = image();
    assert_eq!(
        (held.count, held.limits, held.venue.deadline),
        (2, 1, Some(END + 1))
    );
    assert_eq!(
        (receipt(trader(), 2).status, receipt(other(), 2).status),
        (49, 33)
    );
    for a in [bid, fok] {
        assert_eq!(submit(Action { when: a.extra, ..a }), engine::REPLAY);
        for op in [29, 33, 34, 35].into_iter().filter(|&op| op != a.op) {
            assert_eq!(submit(Action { op, ..a }), 10);
        }
        assert_eq!(
            submit(Action {
                extra: a.extra - 1,
                ..a
            }),
            10
        );
    }
    // A damaged policy cannot turn a long-lived hold into a legacy order
    // or vice versa, even if the timestamps and the pending index agree.
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        for owner in [1, 2] {
            let key = (owner, 2);
            let row = d.stages[&key];
            d.stages.insert(
                key,
                Mem::Stage {
                    status: row.status - 32,
                    ..row
                },
            );
            assert!(staging::consistent(&d).is_none());
            d.stages.insert(key, row);
        }
        assert!(staging::consistent(&d).is_some());
        Ok(())
    });
    assert!(image() == held);
    root::shutdown().unwrap();
}

#[test]
fn stall_wakes_the_worker_without_spending_an_empty_sweep_record() {
    root::install(()).unwrap();
    fund(accept);
    root::with(|app| {
        let publishers = std::array::from_fn(|i| Principal::from_slice(&[70 + i as u8, 2]));
        assert_eq!(app.prices().configure(1, publishers)?, 0);
        Ok(())
    });
    let bid = extended(trader(), 35);
    assert_eq!(runtime::submit(&bid), 0);
    let before = records();
    root::with(|app| {
        let v = app.venue();
        assert_eq!(v.wake_at(AT)?, Some(END));
        assert_eq!(v.deadline()?, Some(HARD));
        assert_eq!(v.service_stage(app.history(), END - 1)?, 0);
        assert_eq!(v.sweep(app.history(), END)?, 0);
        assert_eq!(v.wake_at(END)?, Some(END));
        Ok(())
    });
    assert_eq!(records(), before);
    let service = |now| root::with(|app| app.venue().service_stage(app.history(), now));
    assert_eq!(service(END), 0);
    let r = receipt(trader(), 2);
    assert_eq!(
        (r.status, r.source, r.order_id, r.mark, r.final_ns),
        (57, 5, 0, 0, END)
    );
    let refunded = image();
    assert_eq!(refunded.venue.economy.user(1).free[0], CASH);
    assert_eq!(refunded.venue.deadline, None);
    assert_eq!(service(END), 0);
    assert_eq!(service(HARD), 0);
    assert!(image() == refunded);
    let log = records();
    assert_eq!(log.len(), before.len() + 1);
    assert_eq!(block::decode::<Action>(log.last().unwrap()).unwrap().op, 30);
    rebuild();
    root::shutdown().unwrap();
}

#[test]
fn later_flight_seals_until_the_stall_but_hard_cutoff_refunds_at_equality() {
    root::install(()).unwrap();
    fund(accept);
    let before = snapshot();
    accept(extended(trader(), 35));
    accept(extended(other(), 34));
    let cancel = Action {
        index: AT + 1,
        ..base(31, 2, 26)
    };
    let pending = image();
    assert_eq!(
        submit(Action {
            when: END - 1,
            ..cancel
        }),
        14
    );
    assert_eq!(
        submit(Action {
            when: END - 1,
            ..prior(trader())
        }),
        12
    );
    assert!(image() == pending);
    accept(cancel);
    assert_eq!(receipt(trader(), 2).status, 52);
    assert_eq!(submit(prior(trader())), engine::REPLAY);
    for a in [release(other()), unavailable(other())] {
        assert_eq!(submit(Action { when: HARD, ..a }), 12);
    }
    accept(Action {
        who: Principal::management_canister(),
        when: HARD,
        ..base(24, 0, 0)
    });
    let r = receipt(other(), 2);
    assert_eq!((r.status, r.source, r.final_ns), (37, 0, HARD));
    assert!(snapshot().economy.users == before.economy.users);
    assert_eq!(image().count, 0);
    rebuild();
    root::shutdown().unwrap();
}

#[test]
fn timeout_fok_never_touches_depth_and_later_fresh_fok_is_all_or_nothing() {
    root::install(()).unwrap();
    fund(accept);
    for key in [2, 3] {
        accept(Action {
            price: 10 * PRICE,
            ..ask(key, 9)
        });
    }
    let makers = snapshot();
    let a = extended(trader(), 34);
    accept(a);
    accept(Action {
        amount: a.amount + 1,
        ..extended(other(), 34)
    });
    let wait = image();
    assert_eq!(
        submit(Action {
            when: END - 1,
            ..unavailable(trader())
        }),
        12
    );
    assert_eq!(submit(prior(trader())), 12);
    assert_eq!(submit(unavailable(other())), 7);
    assert!(image() == wait);
    accept(unavailable(trader()));
    let r = receipt(trader(), 2);
    assert_eq!((r.status, r.source, r.order_id, r.mark), (35, 5, 0, 0));
    assert_eq!(image().pending[0].owner, 2);
    let fresh = Action {
        when: END + 1,
        ..release(other())
    };
    assert_eq!(
        submit(Action {
            who: trader(),
            ..fresh
        }),
        engine::REPLAY
    );
    // Just one base atom short. Neither maker can be partially debited.
    accept(fresh);
    let r = receipt(other(), 2);
    assert_eq!(
        (r.status, r.source, r.order_id, r.gross, r.fee),
        (35, 1, 3, 0, 0)
    );
    let after = snapshot();
    assert!(after.economy.users == makers.economy.users);
    assert_eq!(
        (
            after.economy.working_occupancy(),
            after.economy.working_fills()
        ),
        (2, 0)
    );
    assert_eq!((after.economy.vault[0], after.economy.treasury[0]), (0, 0));
    rebuild();
    root::shutdown().unwrap();
}

#[test]
fn prior_round_requires_complete_ordered_evidence_and_age_at_decision() {
    root::install(()).unwrap();
    fund(accept);
    let birth = 200 * SECOND;
    let at = birth + 15 * SECOND;
    let at_age_limit = at - 180 * SECOND;
    accept(Action {
        when: birth,
        extra: at + SECOND,
        ..extended(trader(), 35)
    });
    let anchor = Action {
        when: at,
        side: 4,
        amount: birth.into(),
        target_amount: at_age_limit.into(),
        target_price: (birth + 1).into(),
        ..prior(trader())
    };
    let pending = image();
    let prefix = records();
    for bad in [
        Action { side: 2, ..anchor }, // same-tick dispatch is not fresh
        Action { side: 3, ..anchor }, // primary sample predates dispatch
        Action { side: 5, ..anchor }, // missing-reference refunds carry no mark
        Action {
            amount: (birth + 1).into(),
            ..anchor
        },
        Action {
            amount: 0,
            ..anchor
        },
        Action {
            target_price: (birth - 1).into(),
            ..anchor
        },
        Action {
            target_price: (at + 1).into(),
            ..anchor
        },
        Action {
            target_amount: (at_age_limit - 1).into(),
            ..anchor
        },
        Action {
            target_amount: (birth + 2).into(),
            ..anchor
        },
        Action {
            when: at + 1,
            ..anchor
        },
        Action { extra: 0, ..anchor },
        Action { price: 0, ..anchor },
        Action {
            price: u128::MAX,
            ..anchor
        },
    ] {
        assert_eq!(submit(bad), 12);
    }
    assert_eq!(submit(Action { index: 2, ..anchor }), 10);
    assert_eq!(
        submit(Action {
            target_price: u128::MAX,
            ..anchor
        }),
        5
    );
    assert_eq!(records(), prefix);
    assert!(image() == pending);
    accept(anchor);
    let r = receipt(trader(), 2);
    assert_eq!(
        (r.status, r.source, r.observed_ns, r.final_ns),
        (50, 4, at_age_limit, at)
    );
    assert_eq!(snapshot().economy.user(1).held[0], 20_420_400);
    rebuild();
    root::shutdown().unwrap();
}

#[test]
fn repriced_partial_replays_each_prefix_and_closes_in_the_last_journal_record() {
    // TimeoutPolicy "buy": two lots at 12, one ask at 10.15, mark 10.
    // Only the remaining 10.20 bid plus fees can be cancelled by its ID.
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 9;
    root::install_with_history(&chains).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a| {
        accept(a);
        checkpoints.push(image());
    };
    fund(&mut step);
    step(Action {
        price: 1_015_000_000,
        ..ask(2, 10)
    });
    let bid = extended(trader(), 35);
    step(bid);
    let held = snapshot();
    assert_eq!(held.economy.user(1).held[0], 24_024_000);
    let fallback = prior(trader());
    for op in [34, 35] {
        assert!(!history::admit(
            history::MAX_RECORDS - 1024,
            &held.economy,
            &Action { op, ..bid },
            0,
            1
        ));
    }
    assert!(history::admit(
        history::MAX_RECORDS - 2,
        &held.economy,
        &fallback,
        0,
        1
    ));
    step(fallback);
    let r = receipt(trader(), 2);
    assert_eq!(
        (r.status, r.source, r.order_id, r.price, r.mark),
        (50, 3, 2, 12 * PRICE, 10 * PRICE)
    );
    assert_eq!(
        (r.reserved, r.gross, r.fee),
        (24_024_000, 10_150_000, 10_150)
    );
    let live = snapshot();
    let d = &live.economy;
    let buyer = d.user(1);
    assert_eq!(
        (buyer.free[0], buyer.held[0], buyer.free[1]),
        (CASH - r.reserved + 3_653_650, 10_210_200, BTC)
    );
    assert_eq!(
        (d.user(3).free[0], d.user(3).free[1]),
        (10_144_925, 2 * BTC)
    );
    assert_eq!((d.vault[0], d.treasury[0]), (7_612, 7_613));
    assert_eq!(
        buyer.free[0] + buyer.held[0] + d.user(3).free[0] + d.vault[0] + d.treasury[0],
        CASH
    );
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        for bad in [
            Mem::Stage {
                mark: r.mark + 1,
                ..r
            },
            Mem::Stage {
                price: 1_020_000_000,
                ..r
            },
            Mem::Stage { source: 1, ..r },
            Mem::Stage { status: 18, ..r },
        ] {
            d.stages.insert((1, 2), bad);
            assert_eq!(d.released_key(trader(), r.order_id), Err(251));
        }
        d.stages.insert((1, 2), r);
        assert_eq!(d.released_key(trader(), r.order_id), Ok(Some(2)));
        Ok(())
    });
    assert_eq!(
        submit(Action {
            when: END + 1,
            ..release(trader())
        }),
        engine::REPLAY
    );
    let cancel = base(31, 2, 27);
    assert!(history::admit(history::MAX_RECORDS - 1, d, &cancel, 0, 0));
    step(cancel);
    let closed = snapshot();
    let buyer = closed.economy.user(1);
    assert_eq!(
        (buyer.free[0], buyer.held[0], buyer.free[1]),
        (239_839_850, 0, BTC)
    );
    assert_eq!(receipt(trader(), 2), r);
    let log = records();
    assert_eq!((checkpoints.len(), log.len()), (9, 9));
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        root::install(()).unwrap();
        // No publisher exists in this new instance. Only the recorded
        // publication, order terms and clock of each action are available.
        for (i, (bytes, expected)) in log.iter().zip(checkpoints).enumerate() {
            accept(block::decode::<Action>(bytes).unwrap());
            rebuild();
            assert!(image() == expected, "replayed prefix {}", i + 1);
        }
        assert_eq!(records(), log);
        root::shutdown().unwrap();
    })
    .join()
    .unwrap();
}

#[test]
fn sell_fallback_skips_the_bid_one_e8_tick_below_the_inward_floor() {
    root::install(()).unwrap();
    fund(accept);
    // Both bids cost the same number of whole quote atoms. Comparing
    // only those rounded amounts would erroneously execute both lots.
    for (who, price) in [(trader(), 980_000_000), (other(), 980_000_001)] {
        accept(Action {
            who,
            price,
            side: 0,
            ..order(2, 10)
        });
    }
    let before = snapshot();
    accept(Action {
        side: 1,
        price: 8 * PRICE,
        ..extended(seller(), 35)
    });
    accept(Action {
        price: 10 * PRICE + 1,
        ..prior(seller())
    });
    let r = receipt(seller(), 2);
    assert_eq!(
        (r.status, r.source, r.price, r.order_id, r.gross, r.fee),
        (50, 3, 8 * PRICE, 3, 9_800_000, 9_800)
    );
    let partial = snapshot();
    let d = &partial.economy;
    let owner = d.user(3);
    assert!(*d.user(1) == *before.economy.user(1));
    assert_eq!((d.user(2).free[1], d.user(2).held[0]), (BTC, 0));
    assert_eq!(
        (owner.free[0], owner.free[1], owner.held[1]),
        (9_790_200, BTC, BTC)
    );
    assert_eq!(d.vault[0] + d.treasury[0], 14_700);
    accept(Action {
        who: Principal::management_canister(),
        when: HARD,
        ..base(24, 0, 0)
    });
    let due = snapshot();
    assert_eq!(
        (due.economy.user(3).free[1], due.economy.user(3).held[1]),
        (2 * BTC, 0)
    );
    assert_eq!(receipt(seller(), 2), r);
    rebuild();
    root::shutdown().unwrap();
}

#[test]
fn timeout_clamp_preserves_tighter_terms_across_the_motoko_sample_and_anchor_range() {
    // The width of the band in whole E8 ticks is floor(mark / 50).
    // This independent expression has no multiply-before-divide overflow.
    let high = u128::from(u64::MAX) * PRICE;
    for mark in (999_999_500..=1_000_000_500).chain([1, 49, 50, 51, high - 1, high]) {
        let width = mark / 50;
        for (side, price, want) in [
            (0, u128::MAX, mark + width),
            (1, 1, mark - width),
            (0, 1, 1),
            (1, u128::MAX, u128::MAX),
        ] {
            let r = stage_api::StageReceipt {
                status: 49,
                source: 4,
                side,
                price,
                mark,
                round: 1,
                created_ns: AT,
                deadline_ns: HARD,
                dispatch_ns: AT,
                observed_ns: AT - 1,
                applied_ns: AT + 1,
                ..Default::default()
            };
            assert_eq!(r.execution_price(END), Ok(Some(want)));
        }
    }
}

#[test]
fn a_dust_bid_after_clamping_refunds_the_original_hold_without_a_ticket() {
    root::install(()).unwrap();
    fund(accept);
    let before = snapshot();
    accept(Action {
        amount: 100,
        ..extended(trader(), 35)
    });
    assert_eq!(snapshot().economy.user(1).held[0], 13);
    let decision = Action {
        price: 1,
        ..prior(trader())
    };
    accept(decision);
    let r = receipt(trader(), 2);
    assert_eq!(
        (r.status, r.source, r.mark, r.reserved, r.order_id),
        (57, 3, 1, 13, 0)
    );
    let after = snapshot();
    assert_eq!(after.positions, before.positions);
    assert!(after.economy.users == before.economy.users);
    assert_eq!(submit(decision), engine::REPLAY);
    assert!(snapshot() == after);
    rebuild();
    root::shutdown().unwrap();
}

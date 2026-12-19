//! Exercise the private decisions below the price-selection thunk. Replay
//! must be possible from the recorded facts alone, even after an epoch change.
use super::*;

const BTC: u128 = 100_000_000;
const CASH: u128 = 250_000_000;
const HOLD: u128 = 202_202_000;
const AT: u64 = 11 * SECOND;
const END: u64 = 26 * SECOND;

fn other() -> Principal {
    Principal::from_slice(&[22, 1])
}

fn seller() -> Principal {
    Principal::from_slice(&[23, 1])
}

fn fund(mut send: impl FnMut(Action)) {
    for asset in 0..=1 {
        send(Action {
            asset,
            peer: Principal::from_slice(&[40 + asset, 1]),
            minter: Principal::from_slice(&[60 + asset, 1]),
            ..base(1, 0, 1)
        });
    }
    for (who, asset, amount, index) in [
        (trader(), 0, CASH, 1),
        (other(), 0, CASH, 2),
        (seller(), 1, 3 * BTC, 1),
    ] {
        send(Action {
            who,
            asset,
            amount,
            index,
            ..base(9, 1, 1)
        });
    }
}

fn ask(key: u64, seconds: u64) -> Action {
    Action {
        who: seller(),
        ..order(key, seconds)
    }
}

fn buy(who: Principal) -> Action {
    Action {
        who,
        asset: 1,
        amount: 2 * BTC,
        price: 101 * PRICE,
        index: 1,
        extra: END,
        ..base(29, 2, 11)
    }
}

fn release(who: Principal) -> Action {
    Action {
        who,
        asset: 1,
        index: 1,
        extra: 7,
        side: 1,
        price: 98 * PRICE,
        amount: (13 * SECOND).into(),
        target_amount: (13 * SECOND + 1).into(),
        target_price: (14 * SECOND).into(),
        ..base(30, 2, 15)
    }
}

// Use the real three reducers and the real journal. No public method can
// supply a price, dispatch timestamp or cancellation flight like this.
fn submit(a: Action) -> u8 {
    root::with(|app| {
        let v = app.venue();
        let reserve = v.service.reserve.view(v.access()).reducer();
        let maker = v.service.maker.view(v.access()).reducer();
        let tree = recorded::<VenueLog, _>((v.reducer(), (reserve, maker)));
        let result = app
            .history()
            .dispatch::<VenueLog, _>(&a, &tree, a.when, |_, _| Ok(()))?;
        Ok(match result {
            Ok(_) => 0,
            Err(DispatchError::App(code)) => code,
            Err(DispatchError::Rechain(_)) => 251,
        })
    })
}

fn accept(a: Action) {
    assert_eq!(submit(a), 0, "op {}, key {}", a.op, a.key);
}

fn receipt(who: Principal, key: u64) -> Mem::Stage {
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        Ok(d.stages[&(d.economy.seat(who).unwrap(), key)])
    })
}

#[derive(PartialEq)]
struct Image {
    venue: Snapshot,
    rows: Vec<((u8, u64), Mem::Stage)>,
    keys: Vec<((u8, u64), u64)>,
    totals: [u64; 16],
    head: u64,
    count: u8,
    limits: u8,
    pending: Vec<Mem::OpenStage>,
    closed: Vec<((u8, u64), Mem::Closed)>,
    fills: Vec<(u64, Mem::Print)>,
}

fn image() -> Image {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        assert!(d.archive.check_shape(&d.economy));
        Ok(Image {
            venue,
            rows: d.stages.iter().map(|(&k, &r)| (k, r)).collect(),
            keys: d.stage_keys.iter().map(|(&k, &r)| (k, r)).collect(),
            totals: d.stage_totals,
            head: d.stage_head,
            count: d.stage_count,
            limits: d.waiting_limits,
            pending: d.pending.to_vec(),
            closed: d.archive.tickets.iter().map(|(&k, &r)| (k, r)).collect(),
            fills: d.archive.fills.iter().map(|(&k, &r)| (k, r)).collect(),
        })
    })
}

#[test]
fn private_hold_is_exclusive_and_only_its_owner_can_cancel_after_commitment() {
    root::install(()).unwrap();
    fund(accept);
    let a = buy(trader());
    let before = image();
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
                who: Principal::from_slice(&[99, 1]),
                ..a
            },
            4,
        ),
        (Action { asset: 2, ..a }, 2),
        (Action { key: 0, ..a }, 5),
        (Action { key: 1, ..a }, 10),
        (Action { side: 2, ..a }, 5),
        (Action { price: 0, ..a }, 5),
        (
            Action {
                amount: 3 * BTC,
                ..a
            },
            6,
        ),
        (Action { extra: AT, ..a }, 12),
        (
            Action {
                extra: END + 1,
                ..a
            },
            12,
        ),
    ] {
        assert_eq!(submit(bad), expected);
    }
    assert!(image() == before);
    accept(a);
    let parked = image();
    assert_eq!(
        (parked.head, parked.count, parked.venue.positions.0),
        (1, 1, 0)
    );
    assert_eq!(parked.venue.deadline, Some(END));
    let buyer = parked.venue.economy.user(1);
    assert_eq!((buyer.free[0], buyer.held[0]), (47_798_000, HOLD));
    assert_eq!(
        receipt(trader(), 2),
        Mem::Stage {
            owner: 1,
            asset: 1,
            status: 1,
            key: 2,
            sequence: 1,
            ordinal: 1,
            epoch: 1,
            created_ns: AT,
            deadline_ns: END,
            amount: 2 * BTC,
            price: 101 * PRICE,
            reserved: HOLD,
            ..Default::default()
        }
    );
    let cancel = base(31, 2, 14);
    let payloads = records();
    assert_eq!(submit(Action { when: AT + 1, ..a }), engine::REPLAY);
    for changed in [
        Action {
            price: a.price + 1,
            ..a
        },
        Action {
            amount: a.amount - 1,
            ..a
        },
        Action {
            extra: END - 1,
            ..a
        },
        Action { side: 1, ..a },
        Action { index: 2, ..a },
        Action { asset: 2, ..a },
        Action {
            op: 13,
            index: 0,
            ..a
        },
        Action {
            amount: 1_000_000,
            extra: 60 * SECOND,
            ..base(4, 2, 12)
        },
    ] {
        assert_eq!(submit(changed), 10);
    }
    assert_eq!(
        submit(Action {
            amount: 50_000_000,
            extra: 60 * SECOND,
            ..base(4, 3, 12)
        }),
        6
    );
    assert_eq!(
        submit(Action {
            who: other(),
            ..cancel
        }),
        8
    );
    assert_eq!(
        submit(Action {
            when: 14 * SECOND - 1,
            ..cancel
        }),
        14
    );
    assert_eq!(
        submit(Action {
            index: AT + 1,
            ..cancel
        }),
        14
    );
    assert!(image() == parked);
    assert_eq!(records(), payloads);
    accept(Action {
        index: AT,
        ..cancel
    });
    let closed = image();
    let r = receipt(trader(), 2);
    assert_eq!(
        (r.status, r.order_id, r.final_ns, r.reserved),
        (4, 0, 14 * SECOND, HOLD)
    );
    assert_eq!(closed.count, 0);
    assert_eq!(closed.venue.deadline, None);
    assert!(closed.venue.economy.users == before.venue.economy.users);
    assert_eq!(submit(cancel), engine::REPLAY);
    assert_eq!(submit(Action { when: END + 1, ..a }), engine::REPLAY);
    assert!(image() == closed);
    root::shutdown().unwrap();
}

#[test]
fn fifo_uses_acceptance_order_and_replays_every_prefix_with_a_different_price_epoch() {
    root::install(()).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a| {
        accept(a);
        checkpoints.push(image());
    };
    fund(&mut step);
    step(ask(2, 10));
    // The higher numbered seat parks first. Both use the same local key.
    step(buy(other()));
    step(buy(trader()));
    step(ask(3, 12));
    let parked = image();
    assert_eq!(
        (
            parked.count,
            parked.pending[0].owner,
            parked.pending[1].owner
        ),
        (2, 2, 1)
    );
    assert_eq!(
        (receipt(other(), 2).sequence, receipt(trader(), 2).sequence),
        (1, 2)
    );
    assert_eq!(submit(release(trader())), 7);
    assert!(image() == parked);
    step(release(other()));
    let paid = receipt(other(), 2);
    assert_eq!(
        (paid.status, paid.order_id, paid.gross, paid.fee),
        (2, 3, 200_000_000, 200_000)
    );
    assert_eq!((paid.source, paid.round, paid.mark), (1, 7, 98 * PRICE));
    assert_eq!(
        (
            paid.created_ns,
            paid.dispatch_ns,
            paid.observed_ns,
            paid.applied_ns,
            paid.final_ns
        ),
        (AT, 13 * SECOND, 13 * SECOND + 1, 14 * SECOND, 15 * SECOND)
    );
    assert_eq!(image().pending[0].owner, 1);
    step(release(trader()));
    let killed = receipt(trader(), 2);
    assert_eq!(
        (killed.status, killed.order_id, killed.gross, killed.fee),
        (3, 4, 0, 0)
    );
    let final_image = image();
    let d = &final_image.venue.economy;
    assert_eq!(final_image.count, 0);
    assert_eq!((d.head_order(), d.working_fills()), (4, 2));
    assert_eq!(
        (d.user(2).free[0], d.user(2).free[1]),
        (49_800_000, 2 * BTC)
    );
    assert_eq!((d.user(3).free[0], d.user(3).free[1]), (199_900_000, BTC));
    assert_eq!((d.user(1).free[0], d.user(1).free[1]), (CASH, 0));
    assert_eq!((d.vault[0], d.treasury[0]), (150_000, 150_000));
    assert!(d.users.iter().all(|u| u.held == [0; 5]));
    for who in [other(), trader()] {
        assert_eq!(
            submit(Action {
                when: END,
                ..buy(who)
            }),
            engine::REPLAY
        );
        assert_eq!(
            submit(Action {
                who,
                ..base(31, 2, 27)
            }),
            13
        );
    }
    assert!(image() == final_image);
    let payloads = records();
    assert_eq!(payloads.len(), checkpoints.len());
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        root::install(()).unwrap();
        root::with(|app| {
            let p = app.prices();
            for epoch in 1..=2 {
                let publishers = std::array::from_fn(|i| Principal::from_slice(&[70 + i as u8, 2]));
                assert_eq!(p.configure(epoch, publishers)?, 0);
            }
            let m = p.mark(1, END)?;
            assert_eq!((m.epoch, m.published, m.price), (2, 0, 0));
            Ok(())
        });
        for (i, (bytes, expected)) in payloads.iter().zip(checkpoints).enumerate() {
            let a = block::decode::<Action>(bytes).unwrap();
            root::with(|app| {
                let v = app.venue();
                let reserve = v.service.reserve.view(v.access()).reducer();
                let maker = v.service.maker.view(v.access()).reducer();
                cdk_rsx_store::reducer::dispatch(&a, &(v.reducer(), (reserve, maker)))?.unwrap();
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
fn thin_fallback_kill_leaves_the_first_maker_intact_and_retires_at_release_time() {
    root::install(()).unwrap();
    fund(accept);
    accept(ask(2, 10));
    let before = snapshot();
    let a = buy(trader());
    accept(a);
    let held = image();
    let fallback = Action {
        side: 2,
        target_amount: (9 * SECOND).into(),
        target_price: (21 * SECOND).into(),
        when: 22 * SECOND,
        ..release(trader())
    };
    for bad in [
        Action {
            amount: AT.into(),
            ..release(trader())
        },
        Action {
            amount: AT.into(),
            ..fallback
        },
        Action {
            amount: (10 * SECOND).into(),
            ..fallback
        },
        Action {
            side: 1,
            ..fallback
        },
        Action {
            when: END,
            ..fallback
        },
        Action {
            target_price: (fallback.when + 1).into(),
            ..fallback
        },
    ] {
        assert_eq!(submit(bad), 12);
    }
    assert_eq!(
        submit(Action {
            index: 2,
            ..fallback
        }),
        10
    );
    assert_eq!(
        submit(Action {
            asset: 3,
            ..fallback
        }),
        10
    );
    assert_eq!(
        submit(Action {
            amount: 1u128 << 64,
            ..fallback
        }),
        5
    );
    assert!(image() == held);
    accept(fallback);
    let r = receipt(trader(), 2);
    assert_eq!(
        (r.status, r.order_id, r.source, r.gross, r.fee),
        (3, 2, 2, 0, 0)
    );
    assert_eq!(
        (r.observed_ns, r.dispatch_ns, r.applied_ns, r.final_ns),
        (9 * SECOND, 13 * SECOND, 21 * SECOND, 22 * SECOND)
    );
    let now = snapshot();
    assert!(now.economy.users == before.economy.users);
    assert_eq!(
        (now.economy.working_occupancy(), now.economy.working_fills()),
        (1, 0)
    );
    assert_eq!((now.economy.vault[0], now.economy.treasury[0]), (0, 0));
    assert_eq!(submit(fallback), engine::REPLAY);
    assert_eq!(
        submit(Action {
            when: 23 * SECOND,
            ..a
        }),
        engine::REPLAY
    );
    // Force the kill out of the working book and verify the actual ticket
    // timestamp, independently of the private stage's receipt.
    for key in 100..227 {
        accept(Action {
            op: 12,
            ..ask(key, 23)
        });
    }
    root::read(|app| {
        app.venue().inspect_archive(|d, h| {
            let t = h.closed(d, trader(), 2).unwrap();
            assert_eq!((t.id, t.kind, t.status, t.filled), (2, 2, 5, 0));
            assert_eq!((t.created_ns, t.deadline_ns), (fallback.when, END));
            assert_eq!((t.price, t.amount), (a.price, a.amount));
            assert_eq!(d.user(3).held[1], BTC);
        })
    });
    let packed = image();
    assert_eq!(receipt(trader(), 2), r);
    assert_eq!(submit(Action { when: END + 1, ..a }), engine::REPLAY);
    assert_eq!(
        submit(Action {
            op: 13,
            index: 0,
            when: END + 1,
            ..a
        }),
        10
    );
    assert!(image() == packed);
    root::shutdown().unwrap();
}

#[test]
fn interrupted_journal_cannot_retire_a_ticket_or_consume_a_live_hold() {
    // Five credits/configuration records, 128 working tickets and one stage.
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 134;
    root::install_with_history(&chains).unwrap();
    fund(accept);
    for key in 100..227 {
        accept(Action {
            op: 12,
            ..ask(key, 9)
        });
    }
    accept(Action {
        amount: 2 * BTC,
        ..ask(2, 10)
    });
    accept(buy(trader()));
    let before = image();
    assert_eq!(
        (
            before.venue.economy.head_order(),
            before.venue.economy.revision
        ),
        (128, 134)
    );
    assert_eq!((before.closed.len(), before.count), (0, 1));
    for action in [release(trader()), base(31, 2, 15)] {
        root::read(|app| {
            let v = app.venue();
            let d = v.memory.read()?;
            assert!(reducer::decide(&d, &action).is_ok());
            Ok(())
        });
        assert_eq!(submit(action), 251);
        assert!(image() == before);
    }
    root::read(|app| {
        let v = app.venue();
        let data = v.memory.read()?;
        let stats = retired::complete(&data.economy, &app.history())?;
        assert_eq!(stats.local_records, 134);
        assert_eq!(data.economy.user(1).held[0], HOLD);
        assert_eq!(data.economy.user(3).held[1], 2 * BTC);
        Ok(())
    });
    root::shutdown().unwrap();
}

#[test]
fn cancel_commitment_never_blocks_disconnect_deadline_pause_or_epoch_refunds() {
    root::install(()).unwrap();
    fund(accept);
    let initial = snapshot();
    // Two customers have independent holds. An expiry and a fired lease
    // share one turn. A third customer stays pending until an epoch reset.
    let maintenance = |op, index, seconds| Action {
        who: Principal::management_canister(),
        index,
        ..base(op, 0, seconds)
    };
    accept(Action {
        asset: 1,
        side: 1,
        extra: 5,
        ..base(23, 0, 11)
    });
    accept(buy(trader()));
    accept(Action {
        extra: 16 * SECOND,
        ..buy(other())
    });
    accept(Action {
        side: 1,
        ..buy(seller())
    });
    assert_eq!(snapshot().economy.user(3).held[1], 2 * BTC);
    let pending = image();
    assert_eq!(submit(maintenance(24, 0, 16)), 10);
    assert!(image() == pending);
    accept(maintenance(24, 1, 16));
    assert_eq!(receipt(trader(), 2).status, 6);
    assert_eq!(receipt(other(), 2).status, 5);
    assert_eq!(receipt(seller(), 2).status, 1);
    assert_eq!(submit(maintenance(32, 1, 16)), engine::REPLAY);
    accept(maintenance(32, 2, 16));
    assert_eq!(receipt(seller(), 2).status, 8);
    assert_eq!(submit(maintenance(32, 2, 16)), engine::REPLAY);
    assert_eq!(snapshot().deadline, None);
    accept(Action {
        key: 3,
        index: 2,
        when: 17 * SECOND,
        ..buy(trader())
    });
    accept(Action {
        side: 1,
        ..base(2, 0, 17)
    });
    assert_eq!(receipt(trader(), 3).status, 7);
    assert_eq!(
        submit(Action {
            key: 4,
            index: 2,
            when: 17 * SECOND,
            ..buy(trader())
        }),
        3
    );
    accept(base(2, 0, 18));
    assert_eq!(
        submit(Action {
            key: 3,
            index: 2,
            when: 18 * SECOND,
            ..release(trader())
        }),
        engine::REPLAY
    );
    let after = image();
    assert_eq!(
        (after.count, after.head, after.venue.positions.0),
        (0, 4, 0)
    );
    assert_eq!((after.totals[0], receipt(trader(), 3).ordinal), (2, 2));
    assert!(after.venue.economy.users == initial.economy.users);
    for (who, key) in [(trader(), 2), (other(), 2), (seller(), 2), (trader(), 3)] {
        let r = receipt(who, key);
        assert_eq!((r.order_id, r.gross, r.fee, r.source), (0, 0, 0, 0));
    }
    root::shutdown().unwrap();
}

#[test]
fn pending_capacity_survives_queue_removal_and_stage_only_expiry() {
    root::install(()).unwrap();
    fund(accept);
    let intent = |key| Action {
        key,
        side: 1,
        amount: 1_000_000,
        ..buy(seller())
    };
    for key in 100..228 {
        accept(intent(key));
    }
    let full = image();
    assert_eq!(
        (full.count, full.head, full.venue.positions.0),
        (128, 128, 0)
    );
    assert_eq!(submit(intent(228)), 7);
    assert_eq!(submit(ask(2, 12)), 7);
    assert_eq!(
        submit(Action {
            op: 14,
            ..ask(2, 12)
        }),
        7
    );
    assert!(image() == full);
    accept(Action {
        who: seller(),
        ..base(31, 164, 14)
    });
    let remaining = image();
    assert_eq!(
        (remaining.pending[63].key, remaining.pending[64].key),
        (163, 165)
    );
    accept(ask(2, 14));
    assert_eq!(
        submit(Action {
            when: 14 * SECOND,
            ..intent(228)
        }),
        7
    );
    let due = Action {
        who: Principal::management_canister(),
        ..base(24, 0, 26)
    };
    assert_eq!(
        submit(Action {
            when: END - 1,
            ..due
        }),
        engine::REPLAY
    );
    accept(due);
    let finished = image();
    assert_eq!(
        (finished.count, finished.head, finished.venue.positions.0),
        (0, 128, 1)
    );
    assert_eq!(finished.venue.deadline, None);
    assert!(
        finished
            .pending
            .iter()
            .all(|p| *p == Mem::OpenStage::default())
    );
    for (_, r) in &finished.rows {
        let expected = if r.key == 164 {
            (4, 14 * SECOND)
        } else {
            (5, END)
        };
        assert_eq!((r.status, r.final_ns), expected);
        assert_eq!((r.order_id, r.reserved), (0, 1_000_000));
    }
    let owner = finished.venue.economy.user(3);
    assert_eq!((owner.free[1], owner.held[1]), (2 * BTC, BTC));
    assert_eq!(submit(due), engine::REPLAY);
    assert!(image() == finished);
    root::shutdown().unwrap();
}

#[test]
fn staged_limit_replays_exact_partial_and_only_returns_the_remainder() {
    root::install(()).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a| {
        accept(a);
        checkpoints.push(image());
    };
    fund(&mut step);
    step(ask(2, 9));
    step(Action {
        price: 102 * PRICE,
        ..ask(3, 10)
    });
    let bid = Action {
        op: 33,
        ..buy(trader())
    };
    step(bid);
    assert_eq!(receipt(trader(), 2).status, 17);
    assert_eq!(image().limits, 1);
    assert_eq!(submit(buy(trader())), 10);
    assert_eq!(submit(bid), engine::REPLAY);
    assert_eq!(
        submit(Action {
            index: AT + 1,
            ..base(31, 2, 14)
        }),
        14
    );
    step(release(trader()));
    let paid = receipt(trader(), 2);
    assert_eq!(
        (
            paid.status,
            paid.order_id,
            paid.reserved,
            paid.gross,
            paid.fee
        ),
        (18, 3, HOLD, 100_000_000, 100_000)
    );
    let live = image();
    assert_eq!(
        (live.count, live.limits, live.venue.deadline),
        (0, 0, Some(END))
    );
    let d = &live.venue.economy;
    assert_eq!(
        (d.user(1).held[0], d.user(1).free[0], d.user(1).free[1]),
        (101_101_000, 48_799_000, BTC)
    );
    assert_eq!(
        (d.vault[0], d.treasury[0], d.user(3).free[0]),
        (75_000, 75_000, 99_950_000)
    );
    let cancel = Action {
        index: AT + 1,
        ..base(31, 2, 16)
    };
    step(cancel);
    let ended = image();
    let b = ended.venue.economy.user(1);
    assert_eq!((b.free[0], b.held[0], b.free[1]), (149_900_000, 0, BTC));
    assert_eq!(submit(cancel), engine::REPLAY);
    assert_eq!(submit(release(trader())), engine::REPLAY);
    assert_eq!(submit(Action { when: END, ..bid }), engine::REPLAY);
    assert_eq!(submit(buy(trader())), 10);
    assert_eq!(
        submit(Action {
            op: 10,
            index: 0,
            ..bid
        }),
        10
    );
    assert_eq!(receipt(trader(), 2), paid);
    assert!(image() == ended);
    let log = records();
    assert_eq!(log.len(), checkpoints.len());
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        root::install(()).unwrap();
        for (bytes, expected) in log.iter().zip(checkpoints) {
            let a = block::decode::<Action>(bytes).unwrap();
            accept(a);
            assert!(image() == expected);
        }
        assert_eq!(records(), log);
        root::shutdown().unwrap();
    })
    .join()
    .unwrap();
}

#[test]
fn second_slice_credit_refusal_preserves_both_makers_and_all_fees() {
    root::install(()).unwrap();
    fund(accept);
    accept(ask(2, 8));
    accept(ask(3, 9));
    accept(Action {
        op: 33,
        ..buy(trader())
    });
    // The local deposit cap is below the credit ceiling. Inject a near-cap
    // balance into a disposable projection to exercise the exact error path.
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let cap = 10u128.pow(28);
        d.economy.user_mut(3).free[0] = cap - 99_950_000;
        let mut probe = d.economy;
        probe.user_mut(1).held[0] = 0;
        probe.user_mut(1).free[0] = CASH;
        let order = Action {
            op: 10,
            when: 15 * SECOND,
            index: 0,
            amount: BTC,
            ..buy(trader())
        };
        let single = engine::decide(&probe, &order).unwrap();
        assert_eq!(single.user(3).free[0], cap);
        assert_eq!(
            engine::decide(
                &probe,
                &Action {
                    amount: 2 * BTC,
                    ..order
                }
            )
            .err(),
            Some(5)
        );
        Ok(())
    });
    let before = snapshot();
    accept(release(trader()));
    let final_row = receipt(trader(), 2);
    assert_eq!((final_row.status, final_row.order_id), (25, 0));
    let after = snapshot();
    let mut expected = before.economy;
    expected.revision += 1;
    expected.user_mut(1).held[0] = 0;
    expected.user_mut(1).free[0] = CASH;
    assert!(expected == after.economy);
    assert_eq!(before.positions, after.positions);
    assert_eq!(submit(release(trader())), engine::REPLAY);
    assert_eq!(submit(base(31, 2, 16)), engine::REPLAY);
    assert!(after == snapshot());
    root::shutdown().unwrap();
}

#[test]
fn epoch_and_pause_refund_waiters_without_unlocking_a_public_remainder() {
    root::install(()).unwrap();
    fund(accept);
    accept(ask(2, 9));
    accept(Action {
        op: 33,
        ..buy(trader())
    });
    accept(release(trader()));
    let live = receipt(trader(), 2);
    for epoch in 1..=2 {
        let key = epoch + 4;
        let a = Action {
            index: epoch,
            key,
            op: 33,
            when: (14 + 2 * epoch) * SECOND,
            ..buy(other())
        };
        accept(a);
        accept(Action {
            op: 29,
            side: 1,
            who: seller(),
            ..a
        });
        assert_eq!((image().count, image().limits), (2, 1));
        if epoch == 1 {
            accept(Action {
                who: Principal::management_canister(),
                index: 2,
                ..base(32, 0, 17)
            });
        } else {
            accept(Action {
                side: 1,
                ..base(2, 0, 19)
            });
        }
        let status = if epoch == 1 { 8 } else { 7 };
        assert_eq!(receipt(other(), key).status, status + 16);
        assert_eq!(receipt(seller(), key).status, status);
        assert_eq!(receipt(trader(), 2), live);
        let state = image();
        assert_eq!((state.count, state.limits), (0, 0));
        assert_eq!(state.venue.economy.user(1).held[0], 101_101_000);
    }
    accept(base(31, 2, 20));
    assert_eq!(snapshot().economy.user(1).free[0], 149_900_000);
    root::shutdown().unwrap();
}

mod handles;

#[path = "stages/stall.rs"]
mod stall;

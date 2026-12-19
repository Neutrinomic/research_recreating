use super::*;
use crate::{
    history, root, runtime,
    state::{PRICE, SECOND},
};
use cdk_rsx_rechain::{Chain, ReadContext, TransactionRange, block};

fn trader() -> Principal {
    Principal::from_slice(&[21, 1])
}

fn base(op: u8, key: u64, seconds: u64) -> Action {
    Action {
        when: seconds * SECOND,
        ..Action::new(trader(), op, key)
    }
}

fn setup() {
    setup_with(|a| assert_eq!(runtime::submit(&a), 0));
}

fn setup_with(mut submit: impl FnMut(Action)) {
    for asset in 0..=1 {
        submit(Action {
            asset,
            peer: Principal::from_slice(&[40 + asset, 1]),
            minter: Principal::from_slice(&[60 + asset, 1]),
            ..base(1, 0, 1)
        });
    }
    submit(Action {
        asset: 1,
        amount: 300_000_000,
        index: 1,
        ..base(9, 1, 1)
    });
    submit(Action {
        extra: 5,
        side: 1,
        ..base(23, 0, 1)
    });
}

fn order(key: u64, seconds: u64) -> Action {
    Action {
        asset: 1,
        side: 1,
        amount: 100_000_000,
        price: 100 * PRICE,
        ..base(10, key, seconds)
    }
}

#[derive(PartialEq)]
struct Snapshot {
    economy: Box<Data>,
    control: maker::Control,
    frozen: [bool; 5],
    stamp: u64,
    deadline: Option<u64>,
    links: [u64; 128],
    direct: Vec<((u8, u64), Mem::Direct)>,
    partial: Vec<((u8, u64), Mem::Partial)>,
    positions: (u64, u64, [u64; 128]),
}
fn snapshot() -> Snapshot {
    root::read(|app| {
        let v = app.venue();
        let data = v.memory.read()?;
        Ok(Snapshot {
            economy: Box::new(data.economy),
            control: v.control(trader())?,
            frozen: v.frozen(),
            stamp: v.movement(1),
            deadline: v.deadline()?,
            links: data.replaced_key,
            direct: data.direct.iter().map(|(&key, &r)| (key, r)).collect(),
            partial: data.partial.iter().map(|(&key, &r)| (key, r)).collect(),
            positions: (data.archive.head, data.archive.through, data.archive.ids),
        })
    })
}

fn records() -> Vec<Vec<u8>> {
    root::read(|app| {
        let rows = app
            .history()
            .get_blocks(
                VenueLog::ID,
                &[TransactionRange {
                    start: 0,
                    length: 100,
                }],
                &ReadContext {
                    caller: Principal::anonymous(),
                    now_ns: 0,
                },
            )?
            .unwrap();
        assert_eq!(rows.log_length, rows.blocks.len() as u64);
        Ok(rows
            .blocks
            .into_iter()
            .map(|b| b.block.into_original().unwrap().payload.to_vec())
            .collect())
    })
}

#[test]
fn late_owner_refusal_never_commits_an_earlier_plan() {
    root::install(()).unwrap();
    setup();
    assert_eq!(runtime::submit(&order(2, 2)), 0);
    let before = snapshot();
    let prefix = records();
    // An obsolete timer proposes a real refund. The last reducer has the
    // authoritative cutoff and must reject before the economics can commit.
    let stale = Action {
        who: Principal::management_canister(),
        index: 1,
        ..base(24, 0, 6)
    };
    assert_eq!(
        root::with(|app| app.venue().dispatch(app.history(), stale, stale.when)),
        10
    );
    assert_eq!(
        runtime::submit(&Action {
            side: 1,
            extra: 99,
            ..base(23, 0, 6)
        }),
        10
    );
    assert_eq!(runtime::submit(&order(2, 5)), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            amount: 300_000_000,
            ..order(3, 5)
        }),
        6
    );
    assert!(snapshot() == before);
    assert_eq!(records(), prefix);
    root::shutdown().unwrap();
}

#[test]
fn rechain_refusal_cannot_renew_lease_or_advance_asset_stamp() {
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 4;
    root::install_with_history(&chains).unwrap();
    setup();
    let before = snapshot();
    assert_eq!(runtime::submit(&order(2, 2)), 251);
    assert_eq!(
        runtime::submit(&Action {
            asset: 1,
            index: 2,
            amount: 1_000_000,
            ..base(9, 2, 2)
        }),
        251
    );
    assert!(snapshot() == before);
    assert_eq!(records().len(), 4);
    root::shutdown().unwrap();
}

#[test]
fn replay_original_bytes_through_three_reducers_compares_every_prefix() {
    root::install(()).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a: Action| {
        assert_eq!(runtime::submit(&a), 0);
        checkpoints.push(snapshot());
    };
    setup_with(&mut step);
    step(order(2, 2));
    step(base(11, 2, 3));
    step(Action {
        index: 2,
        extra: 20 * SECOND,
        ..order(3, 3)
    });
    step(Action {
        asset: 1,
        amount: 100_000_000,
        extra: 120 * SECOND,
        ..base(4, 4, 4)
    });
    step(base(5, 4, 4));
    step(Action {
        price: 1,
        side: 1,
        ..base(7, 4, 5)
    });
    assert_eq!(
        root::with(|app| app.venue().sweep(app.history(), 8 * SECOND)),
        0
    );
    checkpoints.push(snapshot());
    let bytes = records();
    assert!(checkpoints.last().unwrap().frozen[1]);
    replay_prefixes(bytes, checkpoints);
}

fn replay_prefixes(bytes: Vec<Vec<u8>>, checkpoints: Vec<Snapshot>) {
    assert_eq!(checkpoints.len(), bytes.len());
    root::shutdown().unwrap();
    // Each native RSX root is bound once per executor thread.
    std::thread::spawn(move || {
        root::install(()).unwrap();
        for (n, (payload, expected)) in bytes.iter().zip(checkpoints).enumerate() {
            let a = block::decode::<Action>(payload).unwrap();
            // Replay only reducer preparation and commit, with no scheduler,
            // external effects, policy thunk or lookup of the original issuer.
            root::with(|app| {
                let v = app.venue();
                let reserve = v.service.reserve.view(v.access()).reducer();
                let maker = v.service.maker.view(v.access()).reducer();
                let tree = (v.reducer(), (reserve, maker));
                cdk_rsx_store::reducer::dispatch(&a, &tree)?.unwrap();
                Ok(())
            });
            assert!(snapshot() == expected, "replayed prefix {}", n + 1);
        }
        assert!(records().is_empty());
        root::shutdown().unwrap();
    })
    .join()
    .unwrap();
}

#[test]
fn paused_rebind_replays_all_maker_opcodes_without_reopening_orders() {
    root::install(()).unwrap();
    setup();
    assert_eq!(runtime::submit(&order(2, 2)), 0);
    assert_eq!(
        runtime::submit(&Action {
            index: 1,
            ..base(26, 0, 3)
        }),
        0
    );
    assert_eq!(runtime::submit(&order(3, 4)), 0);
    assert_eq!(
        runtime::submit(&Action {
            side: 1,
            ..base(2, 0, 4)
        }),
        0
    );
    assert_eq!(
        root::with(|app| app.venue().sweep(app.history(), 9 * SECOND)),
        0
    );
    let before = snapshot();
    assert_eq!(before.control.fired_ns, 9 * SECOND);
    assert_eq!(before.economy.user(1).held[1], 0);
    root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
    assert!(snapshot() == before);
    root::shutdown().unwrap();
}

#[test]
fn stale_rearm_at_exact_cutoff_retains_the_separate_expiry_record() {
    root::install(()).unwrap();
    setup();
    assert_eq!(runtime::submit(&order(2, 2)), 0);
    let start = snapshot();
    let cutoff = 7 * SECOND;
    assert_eq!(start.control.cutoff_ns, cutoff);
    let old = Action {
        extra: 60,
        side: 1,
        index: start.control.generation,
        ..base(23, 0, 7)
    };
    assert_eq!(runtime::submit(&old), 10);
    let end = snapshot();
    assert_eq!(end.control.generation, start.control.generation + 1);
    assert_eq!(end.control.fired_ns, cutoff);
    assert_eq!(end.control.cutoff_ns, 0);
    assert_eq!(end.economy.user(1).held[1], 0);
    assert_eq!(end.economy.user(1).free[1], 300_000_000);
    assert_eq!(end.economy.revision, start.economy.revision + 1);
    assert_eq!(runtime::submit(&old), 10);
    assert!(end == snapshot());
    root::shutdown().unwrap();
}

// The ordinary request limit permits these calls. Only the deliberately
// shorter Rechain fixture refuses the last append after reducer planning.
#[test]
fn journal_refusal_cannot_publish_packed_book_or_archived_keys() {
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 132;
    root::install_with_history(&chains).unwrap();
    setup();
    for key in 2..130 {
        assert_eq!(
            runtime::submit(&Action {
                op: 12,
                ..order(key, 2)
            }),
            0
        );
    }
    let before = snapshot();
    assert_eq!(before.economy.head_order(), 128);
    assert_eq!(before.economy.revision, 132);
    assert_eq!(runtime::submit(&order(130, 3)), 251);
    assert!(snapshot() == before);
    root::read(|app| {
        app.venue().inspect_archive(|d, h| {
            assert_eq!((h.head, h.through), (128, 0));
            assert!(h.check_shape(d) && h.tickets.is_empty() && h.by_id.is_empty());
        })
    });
    assert_eq!(
        runtime::submit(&Action {
            op: 12,
            ..order(2, 2)
        }),
        engine::REPLAY
    );
    root::shutdown().unwrap();
}

#[test]
fn both_swap_keys_and_original_payload_remain_bound_after_two_compactions() {
    root::install(()).unwrap();
    setup();
    assert_eq!(
        runtime::submit(&Action {
            asset: 2,
            peer: Principal::from_slice(&[42, 7]),
            minter: Principal::from_slice(&[60, 7]),
            ..base(1, 0, 1)
        }),
        0
    );
    let route = Action {
        asset: 1,
        side: 2,
        amount: 100_000_000,
        price: 100 * PRICE,
        target_amount: 1_000_000_000_000_000_000,
        target_price: 95 * PRICE,
        index: 3,
        extra: 4 * SECOND,
        ..base(18, 2, 2)
    };
    // No bid. This outcome still owns two keys and must never be resubmitted.
    assert_eq!(runtime::submit(&route), 0);
    for key in 4..=258 {
        assert_eq!(
            runtime::submit(&Action {
                op: 12,
                ..order(key, 2)
            }),
            0
        );
    }
    let before = snapshot();
    root::read(|app| {
        app.venue().inspect_archive(|d, h| {
            assert!(h.check_shape(d));
            assert_eq!((h.head, h.tickets.len(), h.by_id.len()), (257, 256, 256));
            assert_eq!(h.ids[0], 257);
            for (key, peer) in [(2, 3), (3, 2)] {
                let ticket = h.closed(d, trader(), key).unwrap();
                assert_eq!(
                    (ticket.status, ticket.route_peer, ticket.filled),
                    (5, peer, 0)
                );
            }
        })
    });
    assert_eq!(
        runtime::submit(&Action {
            when: route.extra,
            ..route
        }),
        engine::REPLAY
    );
    for stale in [
        Action {
            target_amount: route.target_amount - 1,
            ..route
        },
        Action {
            index: 999,
            ..route
        },
        Action { key: 999, ..route },
        Action {
            asset: 1,
            amount: 100,
            extra: 7 * SECOND,
            ..base(4, 3, 3)
        },
        Action {
            asset: 1,
            amount: 100,
            index: 55,
            ..base(9, 2, 3)
        },
        order(2, 3),
    ] {
        assert_eq!(runtime::submit(&stale), 10);
    }
    assert_eq!(runtime::submit(&base(11, 2, 3)), 13);
    assert!(before == snapshot());
    root::shutdown().unwrap();
}

mod direct {
    use super::*;

    fn buyer() -> Principal {
        Principal::from_slice(&[22, 1])
    }

    // Both owners already used key 1 for a deposit and 2 for a resting
    // limit. Each can independently use 3 for a direct swap.
    fn market(mut submit: impl FnMut(Action)) {
        setup_with(&mut submit);
        submit(Action {
            who: buyer(),
            amount: 300_000_000,
            index: 1,
            ..base(9, 1, 1)
        });
        submit(Action {
            price: 120 * PRICE,
            ..order(2, 2)
        });
        submit(Action {
            who: buyer(),
            side: 0,
            ..order(2, 2)
        });
    }

    fn sale() -> Action {
        Action {
            op: 27,
            index: 1,
            target_amount: 99_900_000,
            extra: 30 * SECOND,
            ..order(3, 3)
        }
    }

    fn buy() -> Action {
        Action {
            who: buyer(),
            side: 0,
            index: 0,
            amount: 120_120_000,
            price: 120 * PRICE,
            target_amount: 100_000_000,
            when: 4 * SECOND,
            ..sale()
        }
    }

    fn receipt(who: Principal, key: u64) -> Mem::Direct {
        root::read(|app| {
            app.venue()
                .inspect_direct(|d, map| map[&(d.seat(who).unwrap(), key)])
        })
    }

    #[test]
    fn mixed_journal_recreates_direct_receipts_and_lease_at_every_prefix() {
        root::install(()).unwrap();
        let mut checkpoints = Vec::new();
        let mut step = |a: Action| {
            assert_eq!(runtime::submit(&a), 0);
            checkpoints.push(snapshot());
        };
        market(&mut step);
        let before = snapshot();
        assert!(before.direct.is_empty());
        assert_eq!(before.control.cutoff_ns, 7 * SECOND);
        for key in [1, 2] {
            assert_eq!(runtime::submit(&Action { key, ..sale() }), 10);
        }
        assert!(snapshot() == before);

        step(sale());
        let sold = receipt(trader(), 3);
        assert!(sold.exact);
        assert_eq!(
            (sold.status, sold.side, sold.first_fill, sold.last_fill),
            (2, 1, 1, 1)
        );
        assert_eq!(
            (sold.base, sold.gross, sold.fee),
            (100_000_000, 100_000_000, 100_000)
        );
        let after = snapshot();
        assert_eq!(after.economy.user(1).free[0], 99_900_000);
        assert_eq!(after.control.cutoff_ns, 8 * SECOND);
        assert_eq!(after.control.generation, before.control.generation);
        let retry = Action {
            when: 4 * SECOND,
            ..sale()
        };
        assert_eq!(runtime::submit(&retry), engine::REPLAY);
        for conflict in [
            Action {
                target_amount: retry.target_amount - 1,
                ..retry
            },
            Action { index: 0, ..retry },
            order(3, 4),
            Action {
                asset: 1,
                amount: 1000,
                extra: 120 * SECOND,
                ..base(4, 3, 4)
            },
        ] {
            assert_eq!(runtime::submit(&conflict), 10);
        }
        assert!(snapshot() == after);

        step(buy());
        let bought = receipt(buyer(), 3);
        assert!(!bought.exact);
        assert_eq!(
            (
                bought.status,
                bought.side,
                bought.first_fill,
                bought.last_fill
            ),
            (2, 0, 2, 2)
        );
        assert_eq!(
            (bought.base, bought.gross + bought.fee),
            (100_000_000, buy().amount)
        );
        assert_eq!(receipt(trader(), 3), sold);
        // The passive seller's lease is unaffected by the buyer's request.
        assert_eq!(snapshot().control, after.control);

        let empty = Action {
            key: 4,
            when: 5 * SECOND,
            ..sale()
        };
        step(empty);
        let killed = receipt(trader(), 4);
        assert_eq!(
            (killed.status, killed.base, killed.gross, killed.fee),
            (5, 0, 0, 0)
        );
        assert_eq!(runtime::submit(&empty), engine::REPLAY);
        step(Action {
            side: 1,
            ..base(2, 0, 5)
        });
        // Pause forces rebuild to visit the complete mixed journal.
        let bytes = records();
        root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
        assert!(snapshot() == *checkpoints.last().unwrap());
        replay_prefixes(bytes, checkpoints);
    }

    #[test]
    fn refused_direct_record_preserves_the_maker_and_all_unpublished_results() {
        let mut chains = history::config(Principal::anonymous());
        chains[0].limits.max_local_records = 7;
        root::install_with_history(&chains).unwrap();
        market(|a| assert_eq!(runtime::submit(&a), 0));
        let before = snapshot();
        let prefix = records();
        assert_eq!(prefix.len(), 7);
        assert_eq!(
            engine::project(&before.economy, &sale())
                .unwrap()
                .1
                .unwrap()
                .status,
            2
        );
        assert_eq!(runtime::submit(&sale()), 251);
        assert!(snapshot() == before);
        assert_eq!(records(), prefix);
        root::shutdown().unwrap();
    }

    #[test]
    fn direct_fill_ids_and_competing_keys_survive_compaction() {
        root::install(()).unwrap();
        market(|a| assert_eq!(runtime::submit(&a), 0));
        assert_eq!(runtime::submit(&sale()), 0);
        let original = receipt(trader(), 3);
        // Keep the ask live. The next direct buy packs the book, retiring
        // the first fill, the direct sale and 125 ordinary IOC tickets.
        for key in 4..129 {
            assert_eq!(
                runtime::submit(&Action {
                    op: 12,
                    ..order(key, 3)
                }),
                0
            );
        }
        assert_eq!(snapshot().economy.head_order(), 128);
        assert_eq!(runtime::submit(&buy()), 0);
        let bought = receipt(buyer(), 3);
        assert_eq!((bought.first_fill, bought.last_fill), (2, 2));
        assert_eq!(receipt(trader(), 3), original);
        root::read(|app| {
            app.venue().inspect_archive(|d, h| {
                assert!(h.check_shape(d));
                assert_eq!(h.through, 1);
                assert!(h.closed(d, trader(), 4).is_some());
            })
        });
        let before = snapshot();
        let retry = Action {
            when: 5 * SECOND,
            ..sale()
        };
        assert_eq!(runtime::submit(&retry), engine::REPLAY);
        assert_eq!(runtime::submit(&Action { key: 4, ..retry }), 10);
        assert_eq!(runtime::submit(&order(3, 5)), 10);
        assert!(snapshot() == before);
        root::shutdown().unwrap();
    }
}

mod paired {
    use super::*;
    use crate::spot::route::partial::action;

    const UNIT: u128 = 100_000_000;
    const ASK: u128 = UNIT + 1;

    fn maker() -> Principal {
        Principal::from_slice(&[23, 1])
    }

    // The v5 prefix leaves one BTC bid, one permanent direct receipt, a
    // previous fill and 1,998,000 free quote atoms unrelated to this swap.
    fn prefix(mut submit: impl FnMut(Action)) {
        setup_with(&mut submit);
        submit(Action {
            asset: 3,
            peer: Principal::from_slice(&[43, 1]),
            minter: Principal::from_slice(&[63, 1]),
            ..base(1, 0, 1)
        });
        submit(Action {
            who: maker(),
            amount: 400_000_000,
            index: 1,
            ..base(9, 1, 1)
        });
        submit(Action {
            who: maker(),
            side: 0,
            amount: UNIT + 1_000_000,
            price: 200 * PRICE,
            ..order(2, 2)
        });
        submit(Action {
            op: 27,
            index: 1,
            amount: 1_000_000,
            price: 200 * PRICE,
            target_amount: 1_998_000,
            extra: 30 * SECOND,
            ..order(2, 2)
        });
    }

    fn replenish(mut submit: impl FnMut(Action)) {
        submit(Action {
            who: maker(),
            asset: 3,
            amount: ASK,
            index: 1,
            ..base(9, 3, 4)
        });
        submit(Action {
            who: maker(),
            asset: 3,
            amount: ASK,
            ..order(4, 4)
        });
    }

    fn pair(sell: u64, buy: u64, seconds: u64) -> Action {
        Action {
            when: seconds * SECOND,
            ..action(
                trader(),
                1,
                3,
                sell,
                buy,
                UNIT,
                200 * PRICE,
                100 * PRICE,
                25_000_000,
                150_000_000,
                6 * SECOND,
            )
        }
    }

    fn receipt(sell: u64) -> Mem::Partial {
        root::read(|app| {
            app.venue()
                .inspect_partial(|d, map| map[&(d.seat(trader()).unwrap(), sell)])
        })
    }

    fn settled() {
        let r = receipt(5);
        assert_eq!((r.status, r.reason, r.buy_key), (2, 0, 6));
        assert_eq!((r.first_fill, r.last_sale, r.last_fill), (2, 2, 3));
        // The odd ask needs 100,100,001 quote atoms. At two quote atoms
        // per BTC atom the smallest funding sale leaves exactly one atom.
        assert_eq!((r.sold, r.received, r.residual), (50_100_101, ASK, 1));
        assert_eq!((r.sale_gross, r.sale_fee), (100_200_202, 100_200));
        assert_eq!((r.buy_gross, r.buy_fee), (ASK, 100_000));
        runtime::inspect(|d| {
            let u = d.user(d.seat(trader()).unwrap());
            assert_eq!(
                (u.free[0], u.free[1], u.free[3]),
                (1_998_001, 248_899_899, ASK)
            );
            assert_eq!(u.held, [0; 5]);
        });
    }

    // Reconstruct via the public action constructor to exercise the exact
    // encoding of both minima, including the high half of the full amount.
    fn check_terms(sell: u64) {
        let r = receipt(sell);
        let before = snapshot();
        let issue = |key, t: Mem::Partial| {
            runtime::submit(&Action {
                when: 7 * SECOND,
                ..action(
                    trader(),
                    t.source,
                    t.target,
                    key,
                    t.buy_key,
                    t.requested,
                    t.floor,
                    t.cap,
                    t.absolute,
                    t.full,
                    t.deadline_ns,
                )
            })
        };
        assert_eq!(issue(sell, r), engine::REPLAY);
        assert_eq!(issue(90, r), 10);
        for changed in [
            Mem::Partial { buy_key: 91, ..r },
            Mem::Partial { source: 2, ..r },
            Mem::Partial { target: 2, ..r },
            Mem::Partial {
                requested: r.requested - 1,
                ..r
            },
            Mem::Partial {
                floor: r.floor - 1,
                ..r
            },
            Mem::Partial {
                cap: r.cap + 1,
                ..r
            },
            Mem::Partial {
                absolute: r.absolute + 1,
                ..r
            },
            Mem::Partial {
                full: r.full + (1 << 64),
                ..r
            },
            Mem::Partial {
                deadline_ns: r.deadline_ns + 1,
                ..r
            },
        ] {
            assert_eq!(issue(sell, changed), 10);
        }
        assert!(snapshot() == before);
    }

    #[test]
    fn mixed_v5_and_v6_journal_keeps_a_kill_final_after_replenishment() {
        root::install(()).unwrap();
        let mut checkpoints = Vec::new();
        let mut step = |a| {
            assert_eq!(runtime::submit(&a), 0);
            checkpoints.push(snapshot());
        };
        prefix(&mut step);
        let legacy = snapshot();
        assert_eq!((legacy.direct.len(), legacy.partial.len()), (1, 0));
        assert_eq!(legacy.control.cutoff_ns, 7 * SECOND);
        step(pair(3, 4, 3));
        let killed = receipt(3);
        assert_eq!((killed.status, killed.reason, killed.buy_key), (5, 1, 4));
        assert_eq!((killed.sold, killed.received, killed.residual), (0, 0, 0));
        assert_eq!(
            (
                killed.sale_gross,
                killed.sale_fee,
                killed.buy_gross,
                killed.buy_fee
            ),
            (0, 0, 0, 0)
        );
        assert_eq!(
            (killed.first_fill, killed.last_sale, killed.last_fill),
            (0, 0, 0)
        );
        let closed = snapshot();
        assert!(closed.economy.users == legacy.economy.users);
        assert_eq!(closed.control.cutoff_ns, 8 * SECOND);
        replenish(&mut step);
        let ready = snapshot();
        assert_eq!(runtime::submit(&pair(3, 4, 4)), engine::REPLAY);
        assert!(ready == snapshot());
        step(pair(5, 6, 5));
        settled();
        let paid = snapshot();
        assert_eq!(paid.control.cutoff_ns, 10 * SECOND);
        assert_eq!(paid.control.generation, legacy.control.generation);
        assert_eq!(paid.direct, legacy.direct);
        assert_eq!(receipt(3), killed);
        step(Action {
            side: 1,
            ..base(2, 0, 5)
        });
        let bytes = records();
        root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
        assert!(snapshot() == *checkpoints.last().unwrap());
        // Both keys stay bound through pause and past the original deadline.
        check_terms(3);
        check_terms(5);
        assert_eq!(records(), bytes);
        replay_prefixes(bytes, checkpoints);
    }

    #[test]
    fn journal_refusal_cannot_commit_either_swap_leg_or_renew_the_lease() {
        let mut chains = history::config(Principal::anonymous());
        chains[0].limits.max_local_records = 10;
        root::install_with_history(&chains).unwrap();
        prefix(|a| assert_eq!(runtime::submit(&a), 0));
        replenish(|a| assert_eq!(runtime::submit(&a), 0));
        let before = snapshot();
        let bytes = records();
        assert_eq!(bytes.len(), 10);
        let a = pair(5, 6, 5);
        let (_, _, planned) = engine::project(&before.economy, &a).unwrap();
        assert_eq!(planned.unwrap().status, 2);
        assert_eq!(runtime::submit(&a), 251);
        assert!(snapshot() == before);
        assert_eq!(records(), bytes);
        root::shutdown().unwrap();
    }

    #[test]
    fn pair_triggers_rollover_and_both_keys_stay_bound_after_retirement() {
        root::install(()).unwrap();
        let submit = |a| assert_eq!(runtime::submit(&a), 0);
        prefix(submit);
        replenish(submit);
        let miss = |key, at| Action {
            op: 12,
            price: 300 * PRICE,
            ..order(key, at)
        };
        for key in 100..224 {
            submit(miss(key, 4));
        }
        assert_eq!(snapshot().economy.head_order(), 127);
        // Two new tickets need two slots. This decision archives fill 1.
        submit(pair(5, 6, 5));
        settled();
        assert_eq!(snapshot().positions.1, 1);
        for key in 224..349 {
            submit(miss(key, 5));
        }
        settled();
        root::read(|app| {
            app.venue().inspect_archive(|d, h| {
                assert!(h.check_shape(d));
                assert_eq!(h.through, 3);
                for (key, peer, amount) in [(5, 6, UNIT), (6, 5, ASK)] {
                    let ticket = h.closed(d, trader(), key).unwrap();
                    assert_eq!(
                        (ticket.route_peer, ticket.kind, ticket.status, ticket.amount),
                        (peer, 6, 2, amount)
                    );
                }
            })
        });
        let before = snapshot();
        // Transfer, direct, both paired tickets and an ordinary archived IOC.
        for used in [1, 2, 5, 6, 100] {
            assert_eq!(runtime::submit(&pair(used, 90, 5)), 10);
            assert_eq!(runtime::submit(&pair(90, used, 5)), 10);
        }
        for used in [5, 6] {
            assert_eq!(runtime::submit(&order(used, 5)), 10);
        }
        assert!(snapshot() == before);
        check_terms(5);
        root::shutdown().unwrap();
    }
}

#[path = "tests/stages.rs"]
mod stages;

mod seals;

mod guard;
mod pool_replay;
mod pools;
mod queue_projection;
mod replacements;
mod stage_replace;

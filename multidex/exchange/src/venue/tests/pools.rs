//! J-05, J-14 and M-01. Exercise the recorded customer operations with
//! real wallet holds and locks. No ledger callback finances a pool.
use super::*;

const UNIT: u128 = 1_000_000;

fn bo() -> Principal {
    Principal::from_slice(&[22, 1])
}

fn create(who: Principal, key: u64, name: &str, isolated: bool) -> u8 {
    let a = match pool::creation(who, key, name, isolated, 3 * SECOND) {
        Ok(a) => a,
        Err(code) => return code,
    };
    root::with(|app| app.venue().create_named(app.history(), a, name))
}

fn movement(op: u8, who: Principal, key: u64, index: u64, amount: u128) -> Action {
    Action {
        who,
        amount,
        index,
        ..base(op, key, 4)
    }
}

fn fund(key: u64, id: u64, amount: u128) -> Action {
    movement(38, trader(), key, id, amount)
}

fn take(key: u64, id: u64, amount: u128) -> Action {
    movement(39, trader(), key, id, amount)
}

fn accept(a: Action) {
    assert_eq!(runtime::submit(&a), 0, "op {}, key {}", a.op, a.key);
}

fn rebind() {
    root::read(|app| app.venue().rebuild(app.history(), Principal::anonymous()));
}

#[derive(PartialEq)]
struct Image {
    venue: Snapshot,
    stamps: [u64; 5],
    counts: [u8; 16],
    head: u64,
    funded: u16,
    total: u128,
    pools: Vec<(u64, Mem::Pool)>,
    keys: Vec<((u8, u64), Mem::PoolMove)>,
    ids: Vec<((u8, u8), u64)>,
}

fn image() -> Image {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        assert!(pool::consistent(&d, &v.service.retired.borrow()).is_some());
        assert_eq!(
            d.economy.revision,
            retired::complete(&d.economy, &app.history())?.local_records
        );
        Ok(Image {
            venue,
            stamps: core::array::from_fn(|i| v.movement(i)),
            counts: d.pool_counts,
            head: d.pool_head,
            funded: d.funded_pools,
            total: d.pool_cash,
            pools: d.pools.iter().map(|(&id, &p)| (id, p)).collect(),
            keys: d.pool_keys.iter().map(|(&k, &row)| (k, row)).collect(),
            ids: d.pool_ids.iter().map(|(&k, &id)| (k, id)).collect(),
        })
    })
}

// Match PoolFunding.tla's initial wallet, quote holds, base holds and
// prepared payouts. Real orders supply each hold. The bids never cross.
fn wallets() {
    for asset in 0..=1 {
        accept(Action {
            asset,
            peer: Principal::from_slice(&[40 + asset, 1]),
            minter: Principal::from_slice(&[60 + asset, 1]),
            ..base(1, 0, 1)
        });
    }
    for (who, index, cash, base_atoms, price, payout) in [
        (trader(), 1, 254_505_000, 100_000_000, 4, 500_000),
        (bo(), 2, 12_104_000, 25_000_000, 3, 100_000),
    ] {
        for (asset, amount) in [(0, cash), (1, base_atoms)] {
            accept(Action {
                who,
                asset,
                amount,
                index,
                ..base(9, asset as u64 + 1, 1)
            });
        }
        accept(Action {
            who,
            amount: base_atoms,
            ..order(3, 1)
        });
        accept(Action {
            who,
            side: 0,
            price: price * PRICE,
            ..order(4, 1)
        });
        accept(Action {
            who,
            amount: payout,
            extra: 120 * SECOND,
            ..base(4, 5, 1)
        });
    }
    runtime::inspect(|d| {
        for (seat, free, held, locked, base) in [
            (1, 250 * UNIT, 4_004_000, 501_000, 100_000_000),
            (2, 9 * UNIT, 3_003_000, 101_000, 25_000_000),
        ] {
            let u = d.user(seat);
            assert_eq!(
                (u.free[0], u.held[0], u.locked[0], u.held[1]),
                (free, held, locked, base)
            );
        }
    });
}

#[test]
fn both_pool_id_and_return_orders_preserve_the_other_claims() {
    for alice_creates_first in [false, true] {
        for alice_returns_first in [false, true] {
            std::thread::spawn(move || {
                root::install(()).unwrap();
                wallets();
                let mut expected = snapshot();
                let stamps = image().stamps;
                let initial = expected.economy.revision;
                let a = if alice_creates_first { 1 } else { 2 };
                let b = 3 - a;
                let owners = if alice_creates_first {
                    [trader(), bo()]
                } else {
                    [bo(), trader()]
                };
                for who in owners {
                    assert_eq!(create(who, 11, "Markets", who == bo()), 0);
                }
                let top = fund(12, a, 50 * UNIT);
                accept(top);
                // Lose the response, switch context and look up the original
                // receipt. Same-name and same-numeric-key pools stay distinct.
                rebind();
                let funded = image();
                let receipt = funded.keys.iter().find(|r| r.0 == (1, 12)).unwrap().1;
                assert_eq!(
                    (
                        receipt.pool_id,
                        receipt.wallet_after,
                        receipt.cash_after,
                        receipt.revision
                    ),
                    (a, 200 * UNIT, 50 * UNIT, initial + 3)
                );
                expected.economy.user_mut(1).free[0] = 200 * UNIT;
                expected.economy.revision += 3;
                assert!(expected == funded.venue);
                assert_eq!(stamps, funded.stamps);
                assert_eq!(create(trader(), 11, "Other", false), 10);
                assert_eq!(create(trader(), 11, "Markets", true), 10);
                for (intent, code) in [
                    (
                        Action {
                            when: 8 * SECOND,
                            ..top
                        },
                        engine::REPLAY,
                    ),
                    (fund(12, b, 50 * UNIT), 10),
                    (fund(12, a, 50 * UNIT - 1), 10),
                    (take(12, a, 50 * UNIT), 10),
                    (movement(38, bo(), 12, a, 9 * UNIT), 8),
                    (movement(39, bo(), 13, a, 1), 8),
                    (fund(15, a, 0), 5),
                    (fund(15, a, 10 * UNIT - 1), 5),
                    (fund(15, a, 200 * UNIT + 1), 6),
                    (take(15, a, 50 * UNIT + 1), 6),
                    (take(15, a, 0), 5),
                    (movement(38, bo(), 12, b, 9 * UNIT - 1), 5),
                ] {
                    assert_eq!(runtime::submit(&intent), code);
                }
                assert!(image() == funded);
                accept(movement(38, bo(), 12, b, 9 * UNIT));
                let alice_returns = take(13, a, 50 * UNIT);
                let bo_returns = movement(39, bo(), 13, b, 9 * UNIT);
                let returns = if alice_returns_first {
                    [alice_returns, bo_returns]
                } else {
                    [bo_returns, alice_returns]
                };
                for (n, intent) in returns.into_iter().enumerate() {
                    let current = image();
                    assert_eq!(current.funded as usize, 2 - n);
                    assert_eq!(
                        current.total,
                        returns[n..].iter().map(|a| a.amount).sum::<u128>()
                    );
                    accept(intent);
                    assert_eq!(runtime::submit(&intent), engine::REPLAY);
                }
                rebind();
                assert_eq!(create(trader(), 11, "Markets", false), engine::REPLAY);
                assert_eq!(runtime::submit(&top), engine::REPLAY);
                let end = image();
                assert_eq!((end.funded, end.total, end.keys.len()), (0, 0, 6));
                assert!(end.keys.contains(&((1, 12), receipt)));
                expected.economy.user_mut(1).free[0] = 250 * UNIT;
                expected.economy.revision = initial + 6;
                assert!(expected == end.venue);
                assert_eq!(stamps, end.stamps);
                root::shutdown().unwrap();
            })
            .join()
            .unwrap();
        }
    }
}

#[test]
fn owner_cap_counts_empty_pools_and_preserves_full_width_names() {
    root::install(()).unwrap();
    wallets();
    let wide = "🚀".repeat(64);
    let before = image();
    for bad in [
        "=sum",
        "+term",
        "-term",
        "@name",
        "a\0b",
        "a\x1fb",
        "a\x7fb",
        "a\u{80}b",
        "a\u{9f}b",
        &"x".repeat(65),
        &format!("{wide}x"),
    ] {
        assert_eq!(create(trader(), 11, bad, false), 5);
    }
    let action = pool::creation(trader(), 11, &wide, true, 3 * SECOND).unwrap();
    // Both halves of a creation must agree before the journal accepts it.
    assert_eq!(runtime::submit(&action), 5);
    assert_eq!(
        root::with(|app| app.venue().create_named(app.history(), action, "Other")),
        5
    );
    assert_eq!(create(trader(), 0, "Markets", true), 5);
    assert_eq!(
        create(Principal::from_slice(&[23, 1]), 11, "Markets", true),
        8
    );
    assert!(image() == before);
    assert_eq!(create(trader(), 11, &wide, true), 0);
    assert_eq!(create(trader(), 12, "", false), 0);
    for n in 3..=64 {
        assert_eq!(create(trader(), n + 10, "A=β-swing", false), 0);
    }
    let full = image();
    assert_eq!(create(trader(), 75, "Over", false), 7);
    assert_eq!(create(trader(), 11, &wide, true), engine::REPLAY);
    assert_eq!(create(trader(), 11, &wide, false), 10);
    assert!(image() == full);
    assert_eq!(create(bo(), 11, &wide, true), 0);
    rebind();
    let end = image();
    assert_eq!((end.head, end.funded, end.total), (65, 0, 0));
    assert_eq!(&end.counts[..2], &[64, 1]);
    assert_eq!(end.ids[63..], [((1, 64), 64), ((2, 1), 65)]);
    for (id, row) in end.pools {
        let expected = match id {
            1 | 65 => wide.as_str(),
            2 => "",
            _ => "A=β-swing",
        };
        assert_eq!(pool::name(&row), Some(expected));
        assert_eq!(row.isolated, matches!(id, 1 | 65));
    }
    root::shutdown().unwrap();
}

#[test]
fn partial_returns_and_topups_protect_one_last_atom_per_funded_pool() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Markets", false), 0);
    assert_eq!(create(bo(), 11, "Markets", true), 0);
    let top = fund(12, 1, 50 * UNIT);
    let small = movement(38, bo(), 12, 2, 9 * UNIT);
    let partial = take(14, 1, 50 * UNIT - 1);
    let last = take(13, 1, 1);
    // Sample the old recovery cutoff from both sides with zero, one,
    // then two positive pools. A first transfer has to reserve its exit.
    let threshold = |a: Action, first: u64| {
        root::read(|app| {
            let v = app.venue();
            let d = v.memory.read()?;
            for remaining in 0..=1028 {
                assert_eq!(
                    pool::admit(&d, &a, remaining),
                    remaining >= first,
                    "op {}, key {}, remaining {remaining}",
                    a.op,
                    a.key
                );
            }
            Ok(())
        });
    };
    threshold(top, 1026);
    accept(top);
    threshold(fund(15, 1, 10 * UNIT), 1026);
    threshold(small, 1027);
    threshold(partial, 1026);
    threshold(take(13, 1, 50 * UNIT), 1);
    accept(partial);
    let dust = image();
    assert_eq!((dust.funded, dust.total), (1, 1));
    threshold(last, 1);
    threshold(movement(39, bo(), 13, 1, 1), 1026);
    accept(small);
    threshold(last, 2);
    threshold(movement(39, bo(), 13, 2, 9 * UNIT), 2);
    threshold(movement(39, bo(), 13, 2, 9 * UNIT - 1), 1027);
    accept(last);
    let one = image();
    assert_eq!((one.funded, one.total), (1, 9 * UNIT));
    threshold(fund(15, 1, 10 * UNIT), 1027);
    accept(movement(39, bo(), 13, 2, 9 * UNIT));
    let empty = image();
    assert_eq!((empty.funded, empty.total), (0, 0));
    for a in [top, partial, small, last] {
        assert_eq!(runtime::submit(&a), engine::REPLAY);
    }
    assert!(image() == empty);
    root::shutdown().unwrap();
}

#[test]
fn underfunded_reserve_cannot_ignore_pool_cash_or_block_internal_return() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Markets", false), 0);
    let top = fund(12, 1, 50 * UNIT);
    accept(top);
    let reserve = 254_505_000 + 12_104_000;
    let observed = |op, amount| Action {
        amount,
        peer: Principal::from_slice(&[40, 1]),
        index: runtime::inspect(|d| d.revision),
        ..base(op, 0, 5)
    };
    assert_eq!(runtime::submit(&observed(19, reserve)), engine::REPLAY);
    accept(observed(19, reserve - 1));
    let frozen = image();
    assert!(frozen.venue.economy.paused && frozen.venue.frozen[0]);
    assert_eq!(runtime::submit(&observed(22, reserve - 1)), 9);
    assert_eq!(create(trader(), 13, "", false), 3);
    assert_eq!(runtime::submit(&fund(13, 1, 10 * UNIT)), 3);
    assert_eq!(runtime::submit(&top), engine::REPLAY);
    assert_eq!(create(trader(), 11, "Markets", false), engine::REPLAY);
    rebind();
    assert!(image() == frozen);
    accept(take(13, 1, 1));
    assert_eq!(runtime::submit(&observed(22, reserve - 1)), 9);
    accept(take(14, 1, 50 * UNIT - 1));
    let empty = image();
    assert_eq!((empty.funded, empty.total), (0, 0));
    assert!(empty.venue.economy.paused && empty.venue.frozen[0]);
    assert_eq!(empty.stamps, frozen.stamps);
    assert_eq!(empty.venue.economy.user(1).free[0], 250 * UNIT);
    accept(observed(22, reserve));
    let repaired = image();
    assert!(repaired.venue.economy.paused && !repaired.venue.frozen[0]);
    root::shutdown().unwrap();
}

#[test]
fn both_swap_legs_transfers_stages_and_closed_keys_share_the_pool_namespace() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Collateral", false), 0);
    accept(fund(12, 1, 50 * UNIT));
    accept(take(13, 1, 1));
    accept(Action {
        op: 36,
        ..order(14, 4)
    });
    let before = image();
    let prefix = records();
    // Both deposits, both resting orders, the payout and a closed key.
    for key in [1, 2, 3, 4, 5, 14] {
        assert_eq!(create(trader(), key, "Collision", true), 10);
        assert_eq!(runtime::submit(&fund(key, 1, 10 * UNIT)), 10);
        assert_eq!(runtime::submit(&take(key, 1, 1)), 10);
    }
    // Call the venue directly so a missing publisher or depth cannot
    // mask a key collision. Only a paired swap uses index as a second key.
    let dispatch = |a: Action| root::with(|app| app.venue().dispatch(app.history(), a, a.when));
    for key in [11, 12, 13] {
        for op in [3, 4, 9, 10, 12, 13, 14, 16, 18, 27, 28, 29, 33, 34, 35, 36] {
            let a = Action {
                op,
                index: 200,
                extra: 99 * SECOND,
                ..order(key, 4)
            };
            assert_eq!(dispatch(a), 10, "op {op}, key {key}");
            if matches!(op, 18 | 28) {
                assert_eq!(
                    dispatch(Action {
                        key: 200,
                        index: key,
                        ..a
                    }),
                    10
                );
            }
        }
    }
    assert!(image() == before);
    assert_eq!(records(), prefix);
    // A block number equal to the funding key is unrelated.
    accept(Action {
        amount: 1,
        index: 12,
        ..base(9, 200, 4)
    });
    root::shutdown().unwrap();
}

#[test]
fn archived_trades_and_recycled_payouts_still_own_their_keys() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Collateral", false), 0);
    accept(fund(12, 1, 50 * UNIT));
    // Cancel a live ask, then force compaction. Each IOC is terminal.
    accept(base(11, 3, 4));
    for key in 100..=224 {
        accept(Action {
            op: 12,
            ..order(key, 4)
        });
    }
    // Fill the ordinary rows. Retire a cancelled payout by reusing the
    // protected seat for a different withdrawal of the same ledger asset.
    for key in 300..342 {
        accept(Action {
            amount: 1_000,
            extra: 90 * SECOND,
            ..base(3, key, 4)
        });
    }
    for key in [400, 401] {
        accept(Action {
            amount: 1_000,
            extra: 90 * SECOND,
            ..base(4, key, 4)
        });
        accept(base(15, key, 4));
    }
    rebind();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        assert!(d.archive.tickets.contains_key(&(1, 3)));
        assert!(d.archive.tickets.contains_key(&(1, 100)));
        assert!(d.economy.transfer(trader(), 400).is_none());
        assert!(v.retired(trader(), 400).is_some());
        Ok(())
    });
    let before = image();
    for key in [3, 100, 400, 401] {
        assert_eq!(create(trader(), key, "Old", false), 10);
        assert_eq!(runtime::submit(&fund(key, 1, 10 * UNIT)), 10);
        assert_eq!(runtime::submit(&take(key, 1, 1)), 10);
    }
    assert!(image() == before);
    accept(take(13, 1, 50 * UNIT));
    root::shutdown().unwrap();
}

#[test]
fn late_journal_refusal_cannot_publish_pool_or_wallet_changes() {
    let mut chains = history::config(Principal::anonymous());
    // Deliberately impose a physical limit below the normal admission
    // threshold. The storage layer rejects an otherwise valid plan.
    chains[0].limits.max_local_records = 14;
    root::install_with_history(&chains).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Markets", false), 0);
    let top = fund(12, 1, 50 * UNIT);
    accept(top);
    let before = image();
    let prefix = records();
    assert_eq!(prefix.len(), 14);
    assert_eq!(create(bo(), 11, "Markets", true), 251);
    assert_eq!(runtime::submit(&fund(13, 1, 10 * UNIT)), 251);
    assert_eq!(runtime::submit(&take(13, 1, 1)), 251);
    assert_eq!(runtime::submit(&base(40, 13, 5)), 251);
    assert_eq!(create(trader(), 11, "Markets", false), engine::REPLAY);
    assert_eq!(runtime::submit(&top), engine::REPLAY);
    assert!(image() == before);
    assert_eq!(records(), prefix);
    root::shutdown().unwrap();
}

#[test]
fn pool_rebind_rejects_corrupt_names_receipts_indexes_and_cash() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Markets", false), 0);
    accept(fund(12, 1, 50 * UNIT));
    accept(take(13, 1, 1));
    let before = image();
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let retired = v.service.retired.borrow();
        let valid = |d: &Mem::Data| pool::consistent(d, &retired).is_some();
        let row = d.pools[&1];
        let mut changed = row;
        changed.name[0] = b'B';
        let mut padded = row;
        padded.name[255] = 1;
        let mut invalid_utf8 = row;
        invalid_utf8.name[0] = 0xff;
        for bad in [
            changed,
            padded,
            invalid_utf8,
            Mem::Pool {
                isolated: !row.isolated,
                ..row
            },
            Mem::Pool { owner: 0, ..row },
            Mem::Pool { owner: 2, ..row },
            Mem::Pool {
                name_len: 257,
                ..row
            },
            Mem::Pool {
                created_key: 12,
                ..row
            },
            Mem::Pool {
                cash: row.cash + 1,
                ..row
            },
            Mem::Pool { revision: 0, ..row },
        ] {
            d.pools.insert(1, bad);
            assert!(!valid(&d), "{bad:?}");
        }
        d.pools.insert(1, row);
        let key = (1, 12);
        let r = d.pool_keys[&key];
        for bad in [
            Mem::PoolMove { op: 4, ..r },
            Mem::PoolMove { amount: 0, ..r },
            Mem::PoolMove {
                revision: row.revision,
                ..r
            },
            Mem::PoolMove {
                cash_after: r.cash_after - 1,
                ..r
            },
            Mem::PoolMove { when_ns: 0, ..r },
            Mem::PoolMove { pool_id: 2, ..r },
        ] {
            d.pool_keys.insert(key, bad);
            assert!(!valid(&d), "{bad:?}");
        }
        d.pool_keys.remove(&key);
        assert!(!valid(&d));
        for other in [(0, 12), (1, 0), (2, 12), (1, 1), (1, 3)] {
            d.pool_keys.insert(other, r);
            assert!(!valid(&d), "{other:?}");
            d.pool_keys.remove(&other);
        }
        d.pool_keys.insert(key, r);
        d.pool_ids.remove(&(1, 1));
        assert!(!valid(&d));
        d.pool_ids.insert((1, 1), 1);
        d.pool_counts[0] = 0;
        assert!(!valid(&d));
        d.pool_counts[0] = 1;
        d.pool_head += 1;
        assert!(!valid(&d));
        d.pool_head -= 1;
        d.funded_pools = 0;
        assert!(!valid(&d));
        d.funded_pools = 1;
        d.pool_cash += 1;
        assert!(!valid(&d));
        d.pool_cash -= 1;
        let free = d.economy.user(1).free[0];
        let u = d.economy.user_mut(1);
        u.free[0] = Data::CLAIM_LIMIT - u.held[0] - u.locked[0] - row.cash;
        assert!(valid(&d));
        d.economy.user_mut(1).free[0] += 1;
        assert!(!valid(&d));
        d.economy.user_mut(1).free[0] = free;
        assert!(valid(&d));
        Ok(())
    });
    rebind();
    assert!(image() == before);
    root::shutdown().unwrap();
}

#[test]
fn missing_pool_keys_and_funding_are_ordered_once_per_owner() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Collateral", false), 0);
    accept(fund(12, 1, 50 * UNIT));
    let before = image();
    let closed = base(40, 13, 5);
    assert_eq!(runtime::submit(&base(40, 12, 5)), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            amount: 1,
            ..closed
        }),
        5
    );
    assert_eq!(runtime::submit(&Action { key: 0, ..closed }), 5);
    assert_eq!(
        runtime::submit(&Action {
            who: Principal::anonymous(),
            ..closed
        }),
        1
    );
    assert_eq!(
        runtime::submit(&Action {
            who: Principal::from_slice(&[23, 1]),
            ..closed
        }),
        8
    );
    for key in [1, 2, 3, 4, 5] {
        assert_eq!(runtime::submit(&Action { key, ..closed }), 10);
    }
    assert!(image() == before);
    accept(closed);
    let sealed = image();
    let mut expected = before.venue;
    expected.economy.revision += 1;
    assert!(sealed.venue == expected);
    assert_eq!(
        (sealed.stamps, sealed.pools.clone()),
        (before.stamps, before.pools)
    );
    let receipt = sealed.keys.iter().find(|row| row.0 == (1, 13)).unwrap().1;
    assert_eq!(
        (
            receipt.op,
            receipt.pool_id,
            receipt.amount,
            receipt.cash_after,
            receipt.wallet_after
        ),
        (4, 0, 0, 0, 0)
    );
    assert_eq!(
        (receipt.revision, receipt.when_ns),
        (expected.economy.revision, 5 * SECOND)
    );
    rebind();
    assert_eq!(runtime::submit(&closed), engine::REPLAY);
    assert_eq!(create(trader(), 13, "Replayed", false), 10);
    for late in [
        fund(13, 1, 10 * UNIT),
        take(13, 1, 10 * UNIT),
        order(13, 5),
        base(4, 13, 5),
    ] {
        assert_eq!(runtime::submit(&late), 10);
    }
    assert!(image() == sealed);
    assert_eq!(create(bo(), 13, "Same key", false), 0);
    accept(Action {
        side: 1,
        ..base(2, 0, 5)
    });
    accept(base(40, 14, 5));
    accept(take(15, 1, 50 * UNIT));
    rebind();
    assert_eq!(image().total, 0);
    root::shutdown().unwrap();
}

#[test]
fn closure_quota_and_recovery_tail_leave_room_for_every_full_return() {
    root::install(()).unwrap();
    wallets();
    assert_eq!(create(trader(), 11, "Collateral", true), 0);
    accept(fund(12, 1, 50 * UNIT));
    for key in 100..228 {
        accept(base(40, key, 5));
    }
    rebind();
    let before = image();
    assert_eq!(runtime::submit(&base(40, 228, 5)), 7);
    for key in [11, 12, 100, 227] {
        assert_eq!(runtime::submit(&base(40, key, 5)), engine::REPLAY);
    }
    assert!(image() == before);
    let other = Action {
        who: bo(),
        ..base(40, 100, 5)
    };
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        for left in 0..=1027 {
            let used = history::MAX_RECORDS - left + u64::from(d.funded_pools);
            assert_eq!(history::admit(used, &d.economy, &other, 0, 0), left > 1025);
            assert_eq!(pool::admit(&d, &take(14, 1, 50 * UNIT), left), left > 0);
        }
        Ok(())
    });
    accept(other);
    accept(take(14, 1, 50 * UNIT));
    rebind();
    assert_eq!(image().total, 0);
    root::shutdown().unwrap();
}

#[test]
fn rebind_rejects_malformed_unused_pool_keys_and_counts() {
    root::install(()).unwrap();
    wallets();
    accept(base(40, 13, 5));
    accept(base(40, 14, 5));
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let retired = v.service.retired.borrow();
        let original = d.pool_keys[&(1, 14)];
        let prior = d.pool_keys[&(1, 13)];
        for bad in [
            Mem::PoolMove {
                wallet_after: 1,
                ..original
            },
            Mem::PoolMove {
                amount: 1,
                ..original
            },
            Mem::PoolMove {
                pool_id: 1,
                ..original
            },
            Mem::PoolMove {
                cash_after: 1,
                ..original
            },
            Mem::PoolMove {
                revision: prior.revision,
                ..original
            },
            Mem::PoolMove {
                when_ns: 0,
                ..original
            },
        ] {
            d.pool_keys.insert((1, 14), bad);
            assert!(pool::consistent(&d, &retired).is_none());
        }
        d.pool_keys.insert((1, 14), original);
        d.pool_closures[0] = 1;
        assert!(pool::consistent(&d, &retired).is_none());
        d.pool_closures[0] = 2;
        assert!(pool::consistent(&d, &retired).is_some());
        Ok(())
    });
    rebind();
    root::shutdown().unwrap();
}

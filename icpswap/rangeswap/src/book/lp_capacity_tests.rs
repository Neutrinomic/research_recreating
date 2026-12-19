use super::*;
use positions::{APPROVE, CLAIM, Command, INCREASE, LIVE_CAP, MINT, PLACE, REDUCE, TRANSFER};
use std::hint::black_box;

fn owner() -> Principal {
    Principal::from_slice(&[42, 1])
}
fn base() -> Data {
    let mut d = Data::empty();
    d.market = amm::Indexed::from_c9(amm::empty([0, 1 << 32, 0], 10, 500).unwrap()).unwrap();
    d.epoch = 1;
    d.fees = [2, 3];
    let mut a = Account::empty(owner());
    a.available = [100_000_000_000; 2];
    d.save_account(a);
    d
}
fn action(id: u64, command: Command) -> Action {
    Action::Liquidity {
        owner: owner(),
        terms: Terms {
            id,
            route: LIQUIDITY,
            fees: [2, 3],
            expires: 1000,
            ..Default::default()
        },
        command,
        now: 1,
    }
}
fn accept(d: &mut Data, e: Action) {
    let delta = decide(d, &e).unwrap();
    apply(d, delta);
}
fn mint(i: usize) -> Command {
    let j = if i.is_multiple_of(2) {
        i as i32 / 2
    } else {
        -(i as i32 + 1) / 2
    };
    let lower = 20 * j;
    Command {
        op: MINT,
        lower,
        upper: lower + 10,
        desired: if lower >= 0 {
            [1_000_000, 0]
        } else {
            [0, 1_000_000]
        },
        ..Default::default()
    }
}
fn profile(d: &Data) {
    let mut samples = Vec::new();
    for _ in 0..250 {
        let start = std::time::Instant::now();
        let delta = black_box(&d.market).quote(false, black_box(5000)).unwrap();
        samples.push(start.elapsed().as_nanos());
        assert_eq!(delta.crossed.len(), 0);
        assert!(delta.fill.gross > 0);
        black_box(delta);
    }
    samples.sort_unstable();
    println!(
        "quote_host_ns live={} ticks={} n={} p50={} p95={} touched=0",
        d.portfolio.live_count(),
        d.market.len(),
        samples.len(),
        samples[125],
        samples[237]
    );
}

#[test]
fn full_capacity_reserved_exits_and_no_double_spend() {
    let mut d = base();
    let watch = std::time::Instant::now();
    for i in 0..LIVE_CAP {
        accept(&mut d, action(i as u64 + 1, mint(i)));
        if matches!(i + 1, 64 | 1000 | 10000) {
            profile(&d);
        }
    }
    println!("10000 mint wall {:?}", watch.elapsed());
    assert_eq!(d.portfolio.live_count(), LIVE_CAP);
    assert_eq!(d.portfolio.owned_count(owner()), LIVE_CAP);
    assert_eq!(d.market.len(), 2 * LIVE_CAP);
    assert_eq!(d.portfolio.range_snapshots(None, None).count(), LIVE_CAP);
    assert_eq!(d.market.page(99_930).count(), 6);
    assert_eq!(
        d.market
            .words()
            .flat_map(|(_, w)| w)
            .map(u64::count_ones)
            .sum::<u32>(),
        20_000
    );
    assert_eq!(
        d.portfolio
            .page(Some(owner()), 9998, 32)
            .iter()
            .map(|p| p.id)
            .collect::<Vec<_>>(),
        [9999, 10000]
    );
    assert!(d.portfolio.page(None, u64::MAX, 32).is_empty());
    let last = d.accounts[0];
    let inventory = d.inventory;
    assert_eq!(decide(&d, &action(10001, mint(10000))).err(), Some(BUSY));
    assert_eq!(d.accounts[0], last);
    assert_eq!(d.inventory, inventory);
    assert_eq!(d.count, 10000);
    assert_eq!(d.portfolio.next_position_id(), 10001);
    let ids = (9937..=10000).collect::<Vec<_>>();
    assert_eq!(
        d.portfolio
            .batch_income(&d.market, &ids)
            .unwrap()
            .rows
            .len(),
        64
    );
    assert_eq!(d.portfolio.batch_income(&d.market, &[1; 65]), Err(INVALID));

    // Cross actual initialized ticks, then reject at final terms. The
    // speculative crosses and growth must not leak to retained state.
    let first = d.market.tick_at(10);
    let head = d.market.head();
    let preview = d.market.quote(false, 25_000_000).unwrap();
    assert!(preview.crossed.len() > 20);
    assert_eq!(d.market.tick_at(10), first);
    let mut t = Terms {
        id: 10001,
        route: DIRECT,
        amount: 25_000_000,
        minimum: u64::MAX,
        fees: d.fees,
        expires: 1000,
        ..Default::default()
    };
    let trade = |terms| Action::Admit {
        owner: owner(),
        terms,
        execution: 0,
        now: 1,
    };
    assert_eq!(decide(&d, &trade(t)).err(), Some(SLIPPAGE));
    assert_eq!(d.market.head(), head);
    assert_eq!(d.market.tick_at(10), first);
    t.minimum = preview.fill.gross;
    accept(&mut d, trade(t));
    assert_eq!(d.market.head(), preview.fill.next);
    assert_ne!(d.market.tick_at(10), first);
    let one = d.portfolio.preview(&d.market, 1).unwrap();
    assert!(one.income[1] > 0);
    assert_eq!(
        d.portfolio.batch_income(&d.market, &[1, 1]).unwrap().totals,
        one.income
    );
    let claim = Command {
        op: CLAIM,
        id: 1,
        ..Default::default()
    };
    accept(&mut d, action(10002, claim));
    assert_eq!(d.accounts[0].reserved, one.income);
    assert_eq!(d.portfolio.preview(&d.market, 1).unwrap().income, [0; 2]);
    accept(&mut d, action(10003, claim));
    assert_eq!(d.accounts[0].reserved, one.income);
    let reserved = d.accounts[0].reserved;
    for id in 10004..=GENERAL as u64 {
        accept(
            &mut d,
            action(
                id,
                Command {
                    op: APPROVE,
                    id: 1,
                    ..Default::default()
                },
            ),
        );
    }
    assert_eq!(d.count as usize, GENERAL);
    assert_eq!(
        decide(&d, &action(GENERAL as u64 + 1, claim)).err(),
        Some(BUSY)
    );
    let watch = std::time::Instant::now();
    for pos in 1..=LIVE_CAP as u64 {
        let p = d.portfolio.get(pos).unwrap();
        let cmd = Command {
            op: REDUCE,
            id: pos,
            liquidity: p.liquidity,
            ..Default::default()
        };
        let e = action(GENERAL as u64 + pos, cmd);
        accept(&mut d, e.clone());
        assert_eq!(decide(&d, &e).err(), Some(OK));
        assert!(d.portfolio.get(pos).is_none());
    }
    println!("10000 close wall {:?}", watch.elapsed());
    assert_eq!(d.count as usize, GENERAL + LIVE_CAP);
    assert_eq!(
        ROW_LIMIT - d.count as usize,
        MAX_ORDINARY - GENERAL + 2 * USERS * EXIT_TRIES as usize
    );
    assert_eq!(d.portfolio.live_count(), 0);
    assert_eq!(d.portfolio.owned_count(owner()), 0);
    assert_eq!(d.market.len(), 0);
    assert_eq!(d.market.words().count(), 0);
    assert_eq!(d.portfolio.range_snapshots(None, None).count(), 0);
    assert_eq!(d.market.active, 0);
    let a = d.accounts[0];
    for i in 0..2 {
        assert!(a.reserved[i] >= reserved[i]);
        assert_eq!(
            d.inventory[i] + a.available[i] + a.reserved[i],
            100_000_000_000
        );
    }
}

#[test]
fn preserves_source_arithmetic_under_mixed_trades_and_shared_ranges() {
    let mut d = base();
    let mut m = d.market.head();
    let mut p = positions::Portfolio::empty();
    for i in 0..64 {
        let cmd = mint(i % 32);
        p.apply(&mut m, owner(), cmd, 1, |_| false).unwrap();
        accept(&mut d, action(i as u64 + 1, cmd));
    }
    for i in 0..92 {
        let input = 1 + (i * 512373) % 10_000_000;
        let left = i % 3 == 0 || m.tick > 120;
        let old = amm::quote(m, left, input);
        let new = d.market.quote(left, input);
        assert_eq!(old.is_some(), new.is_some());
        if let (Some(a), Some(b)) = (old, new) {
            assert_eq!(
                (a.used, a.fee, a.gross),
                (b.fill.used, b.fill.fee, b.fill.gross)
            );
            m = a.next;
            d.market.commit(b);
            assert_eq!(d.market, amm::Indexed::from_c9(m).unwrap());
        }
        let id = (i * 17) % 64 + 1;
        assert_eq!(p.preview(&m, id), d.portfolio.preview(&d.market, id));
        assert_eq!(
            p.batch_income(&m, &[id, 1, 33, 1]),
            d.portfolio.batch_income(&d.market, &[id, 1, 33, 1])
        );
    }
    let id = 1;
    let cmd = Command {
        op: INCREASE,
        id,
        desired: [1_000, 1_000],
        ..Default::default()
    };
    p.apply(&mut m, owner(), cmd, 1, |_| false).unwrap();
    accept(&mut d, action(65, cmd));
    for id in 1..=64 {
        assert_eq!(p.get(id), d.portfolio.get(id));
    }
    assert_eq!(d.market, amm::Indexed::from_c9(m).unwrap());
    assert_eq!(p.protocol, d.portfolio.protocol);
    assert_eq!(p.preview(&m, 33), d.portfolio.preview(&d.market, 33));
}

#[test]
fn bounded_order_index_and_owner_transfer_after_64() {
    let mut d = base();
    for i in 0..66 {
        let id = i + 1;
        accept(
            &mut d,
            action(
                id,
                Command {
                    op: MINT,
                    lower: 10,
                    upper: 20,
                    desired: [10000, 0],
                    ..Default::default()
                },
            ),
        );
    }
    let recipient = Principal::from_slice(&[43, 1]);
    let transfer = Command {
        op: TRANSFER,
        id: 66,
        other: recipient,
        ..Default::default()
    };
    accept(&mut d, action(67, transfer));
    assert_eq!(d.portfolio.owned_count(owner()), 65);
    assert_eq!(d.portfolio.owned_count(recipient), 1);
    assert_eq!(d.portfolio.page(Some(recipient), 0, 1)[0].id, 66);
    assert!(d.portfolio.page(Some(owner()), 65, 32).is_empty());
    for id in 1..=64 {
        accept(
            &mut d,
            action(
                67 + id,
                Command {
                    op: PLACE,
                    id,
                    limit: 20,
                    ..Default::default()
                },
            ),
        );
    }
    let e = action(
        132,
        Command {
            op: PLACE,
            id: 65,
            limit: 20,
            ..Default::default()
        },
    );
    assert_eq!(decide(&d, &e).err(), Some(BUSY));
    assert_eq!(d.portfolio.locked().count(), 64);
    assert_eq!(d.accounts[0].high, 131);
    d.portfolio.after_trade(20, |_| false);
    assert_eq!(d.portfolio.next_order(), Some((64, 64)));
    let mut orders = d.portfolio.orders();
    orders.set_orders_enabled(false);
    d.portfolio.publish_orders(&orders);
    assert_eq!(d.portfolio.locked().count(), 0);
    assert_eq!(d.portfolio.live_count(), 66);
    assert_eq!(d.portfolio.get(64).unwrap().state, positions::DISABLED);
}

#[test]
fn historical_ids_and_tail_exit_numbers() {
    let mut d = base();
    accept(
        &mut d,
        action(u64::MAX - (memory::v1::CAP - 1) as u64, mint(0)),
    );
    let acct = d.accounts[0];
    assert_eq!(
        d.id_room(acct, Admission::Ordinary),
        (memory::v1::CAP - 2) as u64
    );
    d.count = memory::v1::CAP as u32;
    assert_eq!(d.id_room(acct, Admission::Ordinary), 16);
    let c = Command {
        op: REDUCE,
        id: 1,
        liquidity: d.portfolio.get(1).unwrap().liquidity,
        ..Default::default()
    };
    assert_eq!(decide(&d, &action(u64::MAX - 15, c)).err(), Some(INVALID));
    assert!(decide(&d, &action(u64::MAX - 16, c)).is_ok());
}

fn c9_owner() -> memory::v1::Data {
    let mut d = base();
    d.policy.activation.creation = 1;
    let mut market = d.market.head();
    let mut portfolio = positions::Portfolio::empty();
    let terms = Terms {
        id: 1,
        route: WITHDRAW,
        amount: 4000,
        fees: d.fees,
        expires: 1000,
        zero_for_one: true,
        ..Default::default()
    };
    accept(
        &mut d,
        Action::Admit {
            owner: owner(),
            terms,
            execution: 0,
            now: 1,
        },
    );
    for i in 0..64 {
        let c = mint(i);
        let effect = portfolio
            .apply(&mut market, owner(), c, 1, |_| false)
            .unwrap();
        accept(&mut d, action(2 + i as u64, c));
        assert_eq!(effect.id, i as u64 + 1);
    }
    memory::v1::Data {
        market,
        portfolio,
        policy: d.policy,
        work: d.work,
        work_epoch: d.work_epoch,
        ledgers: d.ledgers,
        fees: d.fees,
        mode: d.mode,
        epoch: d.epoch,
        accounts: d.accounts,
        owners: d.owners,
        requests: d.requests,
        receipts: d.receipts,
        order_exits: d.order_exits,
        rows: d.rows,
        count: d.count,
        worker_turns: d.worker_turns,
        pending: d.pending,
        oldest: d.oldest,
        open_count: d.open_count,
        open_gross: d.open_gross,
        inventory: d.inventory,
    }
}

#[test]
fn c9_converts_without_repricing_or_reissuing_a_pending_reservation() {
    let old = c9_owner();
    let row = old.rows[&0];
    let account = old.accounts[0];
    let open = old.open_gross;
    let mut migrated = upgrade::migrate(old).unwrap();
    assert_eq!(migrated.rows[&0], row);
    assert_eq!(migrated.accounts[0], account);
    assert_eq!(migrated.open_gross, open);
    assert_eq!(migrated.rows[&0].legs[1].state, RESERVED);
    assert_eq!(migrated.accounts[0].reserved, [4000, 0]);
    assert_eq!(migrated.find(owner(), 1), Some(0));
    assert_eq!(migrated.portfolio.live_count(), 64);
    assert_eq!(migrated.market.len(), 128);
    accept(&mut migrated, action(66, mint(64)));
    assert_eq!(migrated.market.len(), 130);
    assert_eq!(migrated.portfolio.live_count(), 65);
    assert_eq!(migrated.accounts[0].reserved, [4000, 0]);
    accept(
        &mut migrated,
        Action::Assign {
            slot: 0,
            leg: 1,
            execution: 91,
        },
    );
    accept(
        &mut migrated,
        Action::Send {
            slot: 0,
            leg: 1,
            execution: 91,
            now: 3,
            args: vec![0xff; 64],
        },
    );
    let finish = Action::Finish {
        slot: 0,
        leg: 1,
        execution: 91,
        verdict: PAID,
        block: 33,
        now: 4,
    };
    accept(&mut migrated, finish.clone());
    assert!(decide(&migrated, &finish).is_err());
    assert_eq!(migrated.accounts[0].reserved, [0, 0]);
    assert_eq!(migrated.rows[&0].legs[1].state, PAID);
    assert_eq!(migrated.rows[&0].legs[1].block, 33);
    assert_eq!(migrated.receipts.len(), 1);
}

#[test]
fn c9_bad_tick_liquidity_or_missing_owner_is_rejected() {
    let mut old = c9_owner();
    amm::change(&mut old.market, 0, 10, 1, true).unwrap();
    assert!(upgrade::migrate(old).is_err());
    let mut old = c9_owner();
    old.owners.remove(&owner());
    assert!(upgrade::migrate(old).is_err());
}

#[test]
fn protected_recipient_no_reserve_and_inherited_exits() {
    let bob = Principal::from_slice(&[55, 1]);
    let upper = u64::MAX - 10_016;
    for (high, exits, accepted) in [
        (upper, [0, 0], true),
        (upper + 1, [0, 0], false),
        (100, [0, 1], false),
    ] {
        let mut d = base();
        accept(&mut d, action(1, mint(0)));
        let mut recipient = Account::empty(bob);
        recipient.high = high;
        recipient.exits = exits;
        d.save_account(recipient);
        d.count = GENERAL as u32;
        let transfer = action(
            2,
            Command {
                op: TRANSFER,
                id: 1,
                other: bob,
                ..Default::default()
            },
        );
        let e = d.select(transfer, 50_000);
        assert!(matches!(e, Action::Expanded { .. }));
        if accepted {
            accept(&mut d, e);
            assert_eq!(d.portfolio.owned_count(bob), 1);
            assert!(d.expanded);
        } else {
            assert_eq!(decide(&d, &e).err(), Some(BUSY));
            assert_eq!(d.portfolio.owned_count(bob), 0);
            assert_eq!(d.accounts[0].high, 1);
            assert!(!d.expanded);
        }
    }

    let mut d = base();
    accept(&mut d, action(1, mint(0)));
    d.count = GENERAL as u32;
    let underfunded = 1_993_089;
    let original = d.accounts[0];
    assert_eq!(d.remaining(underfunded), 0);
    assert_eq!(
        decide(&d, &d.select(action(2, mint(2)), underfunded)).err(),
        Some(BUSY)
    );
    assert_eq!(d.accounts[0], original);
    let close = action(
        2,
        Command {
            op: REDUCE,
            id: 1,
            liquidity: d.portfolio.get(1).unwrap().liquidity,
            ..Default::default()
        },
    );
    let e = d.select(close, underfunded);
    assert!(matches!(e, Action::Liquidity { .. }));
    accept(&mut d, e);
    assert_eq!(d.portfolio.live_count(), 0);
    assert!(!d.expanded);
    assert!(d.accounts[0].reserved[0] > 0);
}

#[test]
fn priority_updates_without_a_scheduler_scan() {
    let mut d = base();
    for i in 1..=64 {
        accept(
            &mut d,
            action(
                2 * i - 1,
                Command {
                    op: MINT,
                    lower: 10,
                    upper: 20,
                    desired: [10000, 0],
                    ..Default::default()
                },
            ),
        );
        accept(
            &mut d,
            action(
                2 * i,
                Command {
                    op: PLACE,
                    id: i,
                    limit: 20,
                    ..Default::default()
                },
            ),
        );
    }
    d.portfolio.after_trade(20, |_| false);
    for id in (1..=64).rev() {
        assert_eq!(d.portfolio.next_order(), Some((id, id)));
        let mut view = d.portfolio.orders();
        let ticket = view.begin(id).unwrap();
        d.portfolio.publish_orders(&view);
        assert_eq!(d.portfolio.next_order(), Some((id, id)));
        view.fail(ticket).unwrap();
        d.portfolio.publish_orders(&view);
    }
    assert_eq!(d.portfolio.active_orders(), 0);
    assert_eq!(d.portfolio.failed(owner()).count(), 64);
    assert_eq!(d.portfolio.next_order(), None);
}

use super::*;

fn target(who: Principal, id: u64) -> std::result::Result<Option<u64>, u8> {
    root::read(|app| {
        let v = app.venue();
        let data = v.memory.read()?;
        Ok(data.released_key(who, id))
    })
}

fn staged() -> Action {
    Action {
        op: 33,
        ..buy(trader())
    }
}

#[test]
fn id_and_key_collision_resolve_one_close_in_the_last_record() {
    // Limit this instance's journal so the close uses its very last record.
    let mut chains = history::config(Principal::anonymous());
    chains[0].limits.max_local_records = 10;
    root::install_with_history(&chains).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a| {
        accept(a);
        checkpoints.push(image());
    };
    fund(&mut step);
    // Alice's first bid has key 3, Bob's ask has key 2. Alice releases
    // key 2 as PUBLIC order 3. Neither colliding number grants authority.
    step(Action {
        amount: BTC,
        price: PRICE,
        key: 3,
        index: 0,
        op: 10,
        when: 8 * SECOND,
        extra: 0,
        ..buy(trader())
    });
    step(ask(2, 9));
    step(staged());
    assert_eq!(target(trader(), 3), Err(8));
    step(release(trader()));
    let before = image();
    for (who, id, code) in [
        (trader(), 0, 5),
        (trader(), 1, 8),
        (trader(), 2, 8),
        (trader(), u64::MAX, 8),
        (seller(), 3, 8),
        (other(), 3, 8),
    ] {
        assert_eq!(target(who, id), Err(code));
    }
    assert!(image() == before);
    let key = target(trader(), 3).unwrap().unwrap();
    assert_eq!(key, 2);
    let action = base(31, key, 16);
    let d = &before.venue.economy;
    assert!(history::admit(history::MAX_RECORDS - 1, d, &action, 0, 0));
    assert!(!history::admit(history::MAX_RECORDS, d, &action, 0, 0));
    step(action);
    let closed = image();
    let wallet = closed.venue.economy.user(1);
    assert_eq!(
        (wallet.held[0], wallet.free[0], wallet.free[1]),
        (1_001_000, 148_899_000, BTC)
    );
    assert_eq!(target(trader(), 3), Ok(None));
    assert_eq!(target(trader(), 1), Err(8));
    assert!(image() == closed);
    let log = records();
    assert_eq!(log.len(), 10);
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        root::install(()).unwrap();
        for (bytes, expected) in log.iter().zip(checkpoints) {
            accept(block::decode::<Action>(bytes).unwrap());
            assert!(image() == expected);
        }
        assert_eq!(target(trader(), 3), Ok(None));
        assert_eq!(records(), log);
        root::shutdown().unwrap();
    })
    .join()
    .unwrap();
}

#[test]
fn inconsistent_indexes_and_terms_do_not_select_a_ticket() {
    root::install(()).unwrap();
    fund(accept);
    accept(ask(2, 9));
    accept(staged());
    accept(release(trader()));
    let old = image();
    let saved = receipt(trader(), 2);
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let expected = Err(251);
        for bad in [
            Mem::Stage { owner: 2, ..saved },
            Mem::Stage {
                ordinal: 2,
                ..saved
            },
            Mem::Stage {
                order_id: 1,
                ..saved
            },
            Mem::Stage { key: 1, ..saved },
            Mem::Stage { side: 1, ..saved },
            Mem::Stage { asset: 2, ..saved },
            Mem::Stage {
                price: saved.price + 1,
                ..saved
            },
            Mem::Stage {
                amount: saved.amount + 1,
                ..saved
            },
            Mem::Stage {
                deadline_ns: END + 1,
                ..saved
            },
            Mem::Stage {
                final_ns: saved.final_ns + 1,
                ..saved
            },
            Mem::Stage {
                gross: saved.gross + 1,
                ..saved
            },
            Mem::Stage {
                fee: saved.fee + 1,
                ..saved
            },
            Mem::Stage {
                reserved: HOLD + 1,
                ..saved
            },
        ] {
            d.stages.insert((1, 2), bad);
            assert_eq!(d.released_key(trader(), 2), expected);
        }
        d.stages.insert((1, 2), saved);
        d.archive.ids[0] = 2;
        assert_eq!(d.released_key(trader(), 2), expected);
        d.archive.ids[0] = 1;
        d.archive.by_id.insert((1, 2), 2);
        assert_eq!(d.released_key(trader(), 2), expected);
        d.archive.by_id.remove(&(1, 2));
        d.economy.user_mut(1).held[0] -= 1;
        assert_eq!(d.released_key(trader(), 2), expected);
        d.economy.user_mut(1).held[0] += 1;
        assert_eq!(d.released_key(trader(), 2), Ok(Some(2)));
        Ok(())
    });
    assert!(image() == old);
    accept(base(31, 2, 16));
    // Pack away both tickets and reuse the original slot.
    for key in 100..228 {
        accept(Action {
            op: 12,
            ..ask(key, 17)
        });
    }
    assert_eq!(target(trader(), 2), Ok(None));
    let retired = image();
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        d.archive.by_id.insert((1, 2), 17);
        assert_eq!(d.released_key(trader(), 2), Err(251));
        d.archive.by_id.insert((1, 2), 2);
        let row = d.archive.tickets[&(1, 2)];
        for bad in [
            Mem::Closed { id: 1, ..row },
            Mem::Closed { key: 1, ..row },
            Mem::Closed { status: 1, ..row },
            Mem::Closed { status: 2, ..row },
            Mem::Closed {
                filled: row.amount + 1,
                ..row
            },
            Mem::Closed {
                route_peer: 41,
                ..row
            },
        ] {
            d.archive.tickets.insert((1, 2), bad);
            assert_eq!(d.released_key(trader(), 2), Err(251));
        }
        d.archive.tickets.insert((1, 2), row);
        Ok(())
    });
    assert_eq!(target(trader(), 2), Ok(None));
    assert!(image() == retired);
    root::shutdown().unwrap();
}

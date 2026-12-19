use super::*;
use crate::{CLAIM, CONVERT, DONE, PRICE, SECOND, SENT, TRANSFER};
use cdk_rsx::{Principal, wire};
use desk::{Command, Route, State};
use memory::v2 as Previous;

fn principal(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn route(i: usize) -> Route {
    Route {
        pool: principal(i as u8 + 10),
        token0: principal(1),
        token1: principal(2),
        fee_ppm: 3000,
        active: true,
        sampled: 2000 + i as u64,
        sqrt_mid: 1 << 32,
        ..Route::default()
    }
}

fn receipt(id: u64) -> Command {
    Command {
        id,
        actor: principal(77),
        kind: CLAIM,
        route: (id % 32) as u8,
        side: (id % 2) as u8,
        paid: id,
        wallet_ok: true,
        wallet_block: id - 1,
        stage: DONE,
        ..Command::default()
    }
}

fn state() -> State {
    State {
        icp: principal(1),
        ics: principal(2),
        governance: principal(3),
        count: 32,
        registry: principal(4),
        synced: 1,
        request: 17,
        generation: 33,
        ..State::default()
    }
}

fn populate(store: &Store, s: State, rows: impl Fn(u64) -> Command) -> Result<()> {
    let actor = store.install(&Previous::KEY, |scope| {
        let root = scope.create(&Previous::KEY, ())?;
        let desk = desk::upgrade::old_desk(scope, s, route, rows)?;
        let journal = journal::create(scope)?;
        let service = Journal::bind(journal.reference());
        let view = service.view(scope);
        for n in 1..=1007 {
            view.push(
                journal::AuditEntry {
                    event: if n == 1 {
                        journal::REGISTRY
                    } else {
                        journal::REQUEST
                    },
                    at: 5 * n,
                    ..Default::default()
                },
                s.registry,
            )?;
        }
        let children = root.reference().children(scope, &Previous::KEY)?;
        children.desk.attach(scope, desk)?;
        children.journal.attach(scope, journal)?;
        Ok(root)
    })?;
    drop(actor);
    Ok(())
}

fn bytes(value: &impl serde::Serialize) -> Vec<u8> {
    wire::encode(value, wire::DEFAULT_LIMITS).unwrap()
}

#[test]
fn keep_preserves_sent_transfer_full_ring_and_wrapped_journal() -> Result<()> {
    let store = Store::default();
    let pending = Command {
        id: 644,
        nonce: 17,
        actor: principal(77),
        kind: TRANSFER,
        stage: SENT,
        recipient: principal(3),
        route: 31,
        side: 1,
        sent_at: 189,
        sent_amount: 90,
        expires: 5 * SECOND,
        fee1: 7,
        ..Default::default()
    };
    let s = State {
        active: pending,
        lease: SECOND,
        completed: 643,
        cursor: 64,
        phase: 5,
        automatic_id: pending.id,
        ..state()
    };
    populate(&store, s, receipt)?;
    for _ in 0..2 {
        let app = App::bind(open(&store)?)?;
        app.read(|view| {
            let d = view.desk();
            assert_eq!(bytes(&d.state()?), bytes(&s));
            assert_eq!(d.route_cursor()?, 64);
            for (i, row) in d.routes()?.iter().enumerate() {
                assert_eq!(bytes(row), bytes(&route(i)));
            }
            assert_eq!(d.earliest_log()?, 516);
            let mut last = 0;
            let mut expected = 516;
            loop {
                let page = d.history(last, 32)?;
                if page.is_empty() {
                    break;
                }
                for row in page {
                    assert_eq!(bytes(&row), bytes(&receipt(expected)));
                    last = row.id;
                    expected += 1;
                }
            }
            assert_eq!(expected, 644);
            assert_eq!(view.journal().first()?, (Some(s.registry), false));
            let mut before = 0;
            let mut seq = 1007;
            loop {
                let rows = view.journal().page(before, 32)?;
                if rows.is_empty() {
                    break;
                }
                for row in rows.iter().rev() {
                    assert_eq!((row.seq, row.at), (seq, 5 * seq));
                    before = row.seq;
                    seq -= 1;
                }
            }
            assert_eq!(seq, 7);
            Ok(())
        })?;
    }
    let app = App::bind(open(&store)?)?;
    app.with(|view| {
        view.desk().change(|d| {
            assert!(d.take(SECOND - 1).is_none());
            assert!(!d.recover_worker(33, 5, pending.id, true, SECOND));
            assert!(d.recover_worker(33, 5, pending.id, false, SECOND));
            let (current, selected) = d.take(SECOND).unwrap();
            assert_eq!(bytes(&current.active), bytes(&pending));
            assert_eq!(bytes(&selected), bytes(&route(31)));
            assert!(!d.save(33, pending, true, SECOND));
            let proved = Command {
                stage: DONE,
                wallet_ok: true,
                wallet_block: 0,
                paid: 90,
                ..pending
            };
            assert!(d.save(current.generation, proved, true, SECOND));
            assert!(!d.save(current.generation, proved, true, SECOND));
            assert!(d.take(SECOND).is_none());
        })?;
        let events = view.desk().events(3, 0, 32)?;
        assert_eq!(events.len(), 1);
        assert_eq!(
            (events[0].id, events[0].paid, events[0].wallet_block),
            (644, 90, 0)
        );
        assert_eq!(view.desk().route_cursor()?, 0);
        Ok(())
    })
}

#[test]
fn prior_evictions_stay_hidden_as_the_new_ring_fills() -> Result<()> {
    let store = Store::default();
    populate(
        &store,
        State {
            completed: 129,
            ..state()
        },
        |id| {
            if id == 2 {
                Command {
                    id,
                    kind: CONVERT,
                    route: 5,
                    side: 1,
                    code: PRICE,
                    stage: DONE,
                    ..Default::default()
                }
            } else {
                receipt(id)
            }
        },
    )?;
    let app = App::bind(open(&store)?)?;
    app.with(|view| {
        let d = view.desk();
        assert_eq!(d.earliest_log()?, 2);
        assert_eq!(d.history(0, 1)?[0].id, 2);
        d.change(|data| {
            assert!(!data.retry(0, 18, 1, 1, principal(77), SECOND));
            assert!(!data.retry(1, 18, 1, 1, principal(77), SECOND));
            assert!(data.retry(2, 18, 1, 1, principal(77), SECOND));
        })?;
        for id in 130..=642 {
            d.change(|data| {
                if id > 130 {
                    assert!(data.manual(
                        Command {
                            kind: CLAIM,
                            ..Default::default()
                        },
                        id,
                        SECOND
                    ));
                }
                let (s, _) = data.take(SECOND).unwrap();
                assert_eq!(s.active.id, id);
                assert!(data.save(
                    s.generation,
                    Command {
                        stage: DONE,
                        ..s.active
                    },
                    true,
                    SECOND
                ));
            })?;
            let first = (id.saturating_sub(512) + 1).max(2);
            assert_eq!(d.earliest_log()?, first);
            assert_eq!(d.history(0, 1)?[0].id, first);
        }
        assert_eq!(d.history(640, 32)?.len(), 2);
        assert_eq!(d.earliest_log()?, 131);
        Ok(())
    })
}

#[test]
fn retained_window_handles_maximum_command_id() -> Result<()> {
    let store = Store::default();
    populate(
        &store,
        State {
            completed: u64::MAX,
            ..state()
        },
        receipt,
    )?;
    let app = App::bind(open(&store)?)?;
    app.read(|view| {
        let d = view.desk();
        assert_eq!(d.earliest_log()?, u64::MAX - 127);
        assert_eq!(d.history(0, 1)?[0].id, u64::MAX - 127);
        assert_eq!(d.history(u64::MAX - 1, 1)?[0].id, u64::MAX);
        assert!(d.history(u64::MAX, 1)?.is_empty());
        Ok(())
    })
}

// End position 256 needs one private bit. The byte visible to legacy
// clients stays at 255 until the pending last side is settled.
#[test]
fn full_scan_reopens_after_the_last_side_and_keeps_a_whole_cycle() -> Result<()> {
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        let children = root.reference().children(scope, &Mem::KEY)?;
        children.desk.attach(scope, desk::create(scope)?)?;
        children.journal.attach(scope, journal::create(scope)?)?;
        Ok(root)
    })?;
    let app = App::bind(actor)?;
    let now = SECOND;
    app.with(|view| {
        let d = view.desk();
        assert_eq!(d.earliest_log()?, 0);
        d.change(|data| {
            assert!(data.configure(principal(1), principal(2), principal(3)));
            assert!(data.policy(desk::Policy {
                to_ics: true,
                to_governance: true,
                ..Default::default()
            }));
            for i in 0..128 {
                let mut row = route(i);
                if i < 127 {
                    row.token1 = Principal::from_slice(&[42, i as u8, 1]);
                }
                assert!(data.register(row));
            }
            assert!(!data.register(route(128)));
            assert!(!data.manual(
                Command {
                    kind: CLAIM,
                    route: 128,
                    ..Default::default()
                },
                1,
                now
            ));
            assert!(data.begin(true, now));
        })?;
        for cursor in 0..256_u16 {
            d.change(|data| {
                let (s, _) = data.take(now).unwrap();
                let c = s.active;
                assert_eq!(c.kind, CLAIM);
                assert_eq!(u16::from(c.route) * 2 + u16::from(c.side), cursor);
                assert_eq!(s.cursor, u8::try_from(cursor + 1).unwrap_or(255));
                if cursor == 255 {
                    assert!(data.save(
                        s.generation,
                        Command {
                            stage: SENT,
                            sent_amount: 89,
                            ..c
                        },
                        false,
                        now
                    ));
                } else {
                    assert!(data.save(s.generation, Command { stage: DONE, ..c }, true, now));
                }
            })?;
            assert_eq!(d.route_cursor()?, cursor + 1);
        }
        Ok(())
    })?;
    drop(app);
    let restored = App::bind(open(&store)?)?;
    restored.with(|view| {
        let d = view.desk();
        assert_eq!(d.route_cursor()?, 256);
        let s = d.state()?;
        assert_eq!(
            (s.cursor, s.active.route, s.active.side, s.active.stage),
            (255, 127, 1, SENT)
        );
        let now = s.lease;
        d.change(|data| {
            assert!(data.recover_worker(s.generation, 1, s.active.id, false, now));
            let (resumed, _) = data.take(now).unwrap();
            assert_eq!(bytes(&resumed.active), bytes(&s.active));
            assert!(data.save(
                resumed.generation,
                Command {
                    stage: DONE,
                    ..s.active
                },
                true,
                now
            ));
            assert!(data.take(now).is_none());
        })?;
        assert_eq!((d.state()?.phase, d.route_cursor()?), (2, 0));
        let now = d.state()?.next_swap;
        for i in 0..127 {
            d.change(|data| {
                let (s, _) = data.take(now).unwrap();
                assert_eq!(
                    (s.phase, s.active.kind, s.active.route, s.active.side),
                    (3, CONVERT, i, 1)
                );
                assert!(data.save(
                    s.generation,
                    Command {
                        stage: DONE,
                        ..s.active
                    },
                    true,
                    now
                ));
            })?;
        }
        for (phase, kind, side) in [(4, CONVERT, 0), (5, TRANSFER, 1)] {
            d.change(|data| assert!(data.take(now).is_none()))?;
            assert_eq!((d.state()?.phase, d.route_cursor()?), (phase, 0));
            d.change(|data| {
                let (s, _) = data.take(now).unwrap();
                assert_eq!(
                    (s.active.kind, s.active.route, s.active.side),
                    (kind, 127, side)
                );
                assert!(data.save(
                    s.generation,
                    Command {
                        stage: DONE,
                        ..s.active
                    },
                    true,
                    now
                ));
            })?;
            assert_eq!(d.route_cursor()?, 256);
        }
        d.change(|data| assert!(data.take(now).is_none()))?;
        assert_eq!(
            (d.state()?.phase, d.route_cursor()?, d.earliest_log()?),
            (0, 0, 1)
        );
        assert_eq!(d.state()?.completed, 385);
        let mut last = 0;
        while last < 385 {
            let page = d.history(last, 32)?;
            assert!(!page.is_empty());
            for row in page {
                last += 1;
                assert_eq!(row.id, last);
            }
        }
        assert_eq!(last, 385);
        Ok(())
    })
}

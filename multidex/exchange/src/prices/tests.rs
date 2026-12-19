use super::{Prices, memory::current as Mem, reducer::Op, timer};
use crate::{root, state::SECOND};
use cdk_rsx::Principal;
use cdk_rsx_reactor::scheduler::{Scheduler, WakePlan};
use cdk_rsx_store::Store;
use std::rc::Rc;

const START: u64 = 120 * SECOND;
const USD: u128 = 100_000_000;
const PRICE: u128 = 100 * USD;

fn publishers() -> [Principal; 9] {
    std::array::from_fn(|i| Principal::from_slice(&[30 + i as u8, 2]))
}

fn report(round: u64, slot: u8, price: u128) -> Op {
    Op::Report {
        round,
        slot,
        price,
        who: publishers()[slot as usize],
    }
}

fn anchor(sequence: u64, rate: u64) -> Op {
    Op::Anchor {
        sequence,
        rate,
        decimals: 0,
        priced_seconds: 0,
        who: publishers()[8],
    }
}

fn install() {
    root::install(()).unwrap();
    root::with(|app| {
        assert_eq!(app.prices().configure(1, publishers())?, 0);
        Ok(())
    });
}

#[test]
fn repeated_pricing_minute_never_refreshes_through_a_failure_or_unknown_time() {
    install();
    root::with(|app| {
        let v = app.prices();
        for (i, (at, minute, rate, want, seen)) in [
            (120, 180, 103, 103, 120),
            (151, 180, 104, 103, 120),
            (152, 240, 0, 103, 120),
            (154, 0, 105, 105, 154),
            (181, 180, 106, 105, 154),
            (250, 240, 107, 107, 240),
        ]
        .into_iter()
        .enumerate()
        {
            let sequence = i as u64 + 1;
            let action = Op::Anchor {
                sequence,
                rate,
                decimals: 0,
                priced_seconds: minute,
                who: publishers()[8],
            };
            assert_eq!(v.command(1, 1, at * SECOND, action)?, 0);
            let m = v.mark(1, at * SECOND)?;
            assert_eq!(
                (m.sequence, m.anchor, m.anchor_ns),
                (sequence, want * USD, seen * SECOND)
            );
        }
        Ok(())
    });
}

#[test]
fn timeout_and_retention_use_half_open_intervals() {
    install();
    root::with(|app| {
        let v = app.prices();
        let due = START + 8 * SECOND;
        for asset in 1..=4 {
            assert_eq!(v.command(asset, 1, START, Op::Begin(1))?, 0);
            assert_eq!(v.command(asset, 1, START, anchor(1, 100))?, 0);
            for slot in 0..2 {
                assert_eq!(v.command(asset, 1, START + 1, report(1, slot, PRICE))?, 0);
            }
        }
        // The last eligible reading arrives just before expiry. Only the
        // fourth market reaches quorum early. The first three remain open.
        for asset in 1..=4 {
            assert_eq!(v.command(asset, 1, due - 1, report(1, 2, PRICE))?, 0);
        }
        for slot in 3..5 {
            assert_eq!(v.command(4, 1, due - 1, report(1, slot, PRICE))?, 0);
        }
        let early = v.sample(4, 1, 1, due)?;
        assert_eq!((early.reason, early.closed_ns), (1, due - 1));
        assert_eq!(v.command(1, 1, due - 1, Op::Finish(1))?, 12);
        assert_eq!(v.deadline()?, Some(due));
        // Queries at the deadline cannot seal. A new reading at equality
        // must close on the original three before recording the fourth.
        assert_eq!(v.sample(1, 1, 1, due)?.reason, 0);
        assert_eq!(v.command(1, 1, due, report(1, 3, PRICE))?, 0);
        let row = v.sample(1, 1, 1, due)?;
        assert_eq!(
            (row.reason, row.outcome, row.mask, row.decision_mask),
            (3, 1, 15, 7)
        );
        assert_eq!((row.current.survivors, row.sealed.survivors), (4, 3));
        assert_eq!(
            (row.closed_ns, row.observed_ns, row.arrivals[3]),
            (due, START + 1, due)
        );
        let m = v.mark(1, due)?;
        assert_eq!(
            (m.dispatch_ns, m.observed_ns, m.applied_ns),
            (START, START + 1, due)
        );
        assert_eq!((m.accepted, m.source, m.price), (1, 1, PRICE));
        assert_eq!(v.command(1, 1, due + 1, report(1, 3, PRICE))?, 0);
        assert_eq!(v.command(1, 1, due + 2, report(1, 3, PRICE + 1))?, 10);
        assert_eq!(v.command(1, 1, due + 3, report(1, 4, 0))?, 0);
        let late = v.sample(1, 1, 1, due + 3)?;
        assert_eq!(
            (late.arrivals[3], late.arrivals[4], late.mask),
            (due, due + 3, 31)
        );
        assert_eq!(
            (late.decision_mask, late.candidate, late.closed_ns),
            (7, PRICE, due)
        );

        let abandon = START + 16 * SECOND;
        assert_eq!(v.command(2, 1, abandon - 1, Op::Finish(1))?, 0);
        let on_time = v.sample(2, 1, 1, abandon)?;
        assert_eq!((on_time.reason, on_time.outcome), (3, 1));
        // Even a usable anchor and a passing primary cannot publish at +16s.
        v.sweep(abandon)?;
        let lost = v.sample(3, 1, 1, abandon)?;
        assert_eq!((lost.reason, lost.outcome, lost.candidate), (4, 6, 0));
        assert_eq!(v.mark(3, abandon)?.accepted, 0);
        assert_eq!(v.deadline()?, None);
        let expires = START + 120 * SECOND;
        assert_eq!(v.command(1, 1, expires - 1, Op::Finish(1))?, 0);
        assert_eq!(v.command(1, 1, expires - 1, Op::Begin(1))?, 0);
        assert_eq!(v.sample(1, 1, 1, expires - 1)?.closed_ns, due);
        for op in [Op::Begin(1), Op::Finish(1), report(1, 0, PRICE)] {
            assert_eq!(v.command(1, 1, expires, op)?, 8);
        }
        assert_eq!(v.sample(1, 1, 1, expires)?.code, 8);
        let retained = v.mark(1, expires)?;
        assert_eq!(
            (retained.accepted, retained.applied_ns, retained.price),
            (1, due, PRICE)
        );
        assert!(v.check()?);
        Ok(())
    });
    root::shutdown().unwrap();
}

#[test]
fn epochs_isolate_heights_slots_and_markets() {
    install();
    root::with(|app| {
        let v = app.prices();
        let early = START + SECOND;
        let now = early + SECOND;
        let mut rotated = publishers();
        rotated.swap(0, 8);
        assert_eq!(v.configure(1, rotated)?, 10);
        assert_eq!(v.configure(3, rotated)?, 10);
        assert_eq!(v.command(1, 1, START, Op::Begin(2))?, 10);
        assert_eq!(v.command(1, 1, START, Op::Begin(1))?, 0);
        assert_eq!(v.command(2, 1, START, Op::Begin(1))?, 0);
        assert_eq!(v.command(2, 1, START, anchor(2, 110))?, 10);
        assert_eq!(v.command(2, 1, START, anchor(1, 110))?, 0);
        assert_eq!(v.command(1, 1, early - 1, Op::Begin(2))?, 7);
        assert_eq!(v.command(1, 1, early, Op::Begin(2))?, 0);
        assert_eq!(v.command(1, 1, now, Op::Begin(3))?, 7);
        assert_eq!(v.command(2, 1, now, anchor(1, 110))?, 0);
        assert_eq!(v.command(2, 1, now, anchor(1, 111))?, 10);
        assert_eq!(v.command(2, 1, now, anchor(2, 0))?, 0);
        assert_eq!(v.command(2, 1, now, anchor(1, 110))?, 10);
        assert_eq!(v.configure(1, publishers())?, 0);
        let a = v.mark(1, now)?;
        let b = v.mark(2, now)?;
        assert_eq!((a.latest, a.active, a.sequence), (2, vec![1, 2], 0));
        assert_eq!((b.latest, b.active, b.sequence), (1, vec![1], 2));
        assert_eq!((b.anchor_ns, b.anchor), (START, 110 * USD));
        // A later observation in an earlier dispatch must not supersede #2.
        for (round, at) in [(2, now), (1, now + 1)] {
            for slot in 0..5 {
                assert_eq!(
                    v.command(1, 1, at, report(round, slot, PRICE + round as u128))?,
                    0
                );
            }
        }
        assert_eq!(v.sample(1, 1, 1, now + 1)?.outcome, 5);
        let accepted = v.mark(1, now + 1)?;
        assert_eq!(
            (accepted.accepted, accepted.published, accepted.price),
            (1, 2, PRICE + 2)
        );
        assert_eq!(v.deadline()?, Some(START + 8 * SECOND));
        assert_eq!(v.configure(2, rotated)?, 0);
        assert_eq!(v.deadline()?, None);
        for asset in [1, 2] {
            let m = v.mark(asset, now + 2)?;
            assert_eq!(
                (m.epoch, m.latest, m.price, m.anchor, m.sequence),
                (2, 0, 0, 0, 0)
            );
            assert!(m.active.is_empty());
            assert_eq!(v.sample(asset, 1, 1, now + 2)?.code, 10);
            assert_eq!(v.sample(asset, 2, 1, now + 2)?.code, 8);
            assert_eq!(v.command(asset, 2, now + 2, Op::Begin(1))?, 0);
        }
        for op in [
            Op::Begin(1),
            Op::Finish(1),
            report(1, 1, PRICE),
            anchor(1, 1),
        ] {
            assert_eq!(v.command(1, 1, now + 3, op)?, 10);
        }
        assert_eq!(v.command(1, 2, now + 3, report(1, 0, PRICE))?, 1);
        assert_eq!(v.command(1, 2, now + 3, anchor(1, 100))?, 1);
        assert_eq!(v.command(1, 2, now + 3, report(1, 1, PRICE))?, 0);
        assert_eq!(v.sample(1, 2, 1, now + 3)?.mask, 2);
        assert_eq!(v.sample(2, 2, 1, now + 3)?.mask, 0);
        assert!(v.check()?);
        Ok(())
    });
    root::shutdown().unwrap();
}

#[test]
fn expired_active_slot_cannot_close_its_replacement() {
    install();
    let replaced = START + 120 * SECOND;
    root::with(|app| {
        let v = app.prices();
        assert_eq!(v.command(1, 1, START, Op::Begin(1))?, 0);
        assert_eq!(v.command(1, 1, START, report(1, 7, PRICE))?, 0);
        let runtime = app.settlements().runtime_handle();
        let original = run(runtime.scheduler(), v.access(), START);
        assert_eq!(original.deadline, Some(START + 8 * SECOND));
        // Suppress scheduler turns for the entire retention interval.
        // Round one occupies one active slot. All later rounds share the other.
        for id in 2..=120 {
            let now = START + (id - 1) * SECOND;
            assert_eq!(v.command(1, 1, now, Op::Begin(id))?, 0);
            for slot in 0..5 {
                assert_eq!(v.command(1, 1, now, report(id, slot, PRICE))?, 0);
            }
        }
        let old = v.mark(1, replaced - 1)?;
        assert_eq!((old.accepted, old.active), (119, vec![1]));
        assert_eq!(v.deadline()?, Some(START + 8 * SECOND));
        assert_eq!(v.sample(1, 1, 1, replaced - 1)?.mask, 128);
        assert_eq!(v.memory.read()?.rounds.len(), 120);
        assert!(v.check()?);
        assert_eq!(v.command(1, 1, replaced, Op::Begin(121))?, 0);
        assert_eq!(v.memory.read()?.rounds.len(), 120);
        assert_eq!(v.sample(1, 1, 1, replaced)?.code, 8);
        assert_eq!(v.command(1, 1, replaced, Op::Finish(1))?, 8);
        assert!(v.check()?);
        let fresh = v.sample(1, 1, 121, replaced)?;
        assert_eq!(
            (fresh.dispatch_ns, fresh.mask, fresh.reason),
            (replaced, 0, 0)
        );
        Ok(())
    });
    for now in [replaced, replaced + 8 * SECOND - 1, replaced + 8 * SECOND] {
        root::with(|app| {
            let runtime = app.settlements().runtime_handle();
            let v = app.prices();
            let plan = run(runtime.scheduler(), v.access(), now);
            let closed = now == replaced + 8 * SECOND;
            let m = v.mark(1, now)?;
            assert_eq!((m.accepted, m.published), (119, 120));
            assert_eq!(m.active, if closed { vec![] } else { vec![121] });
            let row = v.sample(1, 1, 121, now)?;
            assert_eq!(row.reason, if closed { 3 } else { 0 });
            assert_eq!(plan.deadline, (!closed).then_some(replaced + 8 * SECOND));
            assert!(v.check()?);
            Ok(())
        });
    }
    root::shutdown().unwrap();
}

fn run(scheduler: &Scheduler, scope: &cdk_rsx_store::Scope<'_>, now: u64) -> WakePlan {
    let mut checks = 0;
    let plan = scheduler
        .run(
            scope,
            || now,
            || {
                checks += 1;
                if checks > 32 { u64::MAX } else { 0 }
            },
        )
        .unwrap();
    assert!(!plan.immediate);
    plan
}

#[test]
fn reactor_rebinds_open_rounds_after_keep() {
    // Reopen just this Store owner. Neither transient lease nor scheduler
    // survives. Initial readiness must discover both deadlines from memory.
    let store = Store::default();
    let due = START + 8 * SECOND;
    {
        let actor = store.install(&Mem::KEY, Mem::create).unwrap();
        let prices = Rc::new(Prices::bind(
            actor.root(),
            Default::default(),
            Default::default(),
        ));
        let scheduler = Scheduler::new(Default::default()).unwrap();
        timer::attach(&scheduler, &prices).unwrap();
        actor
            .with(|scope, _| {
                let v = prices.view(scope);
                assert_eq!(v.configure(1, publishers())?, 0);
                assert_eq!(v.command(1, 1, START, Op::Begin(1))?, 0);
                assert_eq!(v.command(1, 1, START, anchor(1, 100))?, 0);
                assert_eq!(v.command(2, 1, START + SECOND, Op::Begin(1))?, 0);
                assert_eq!(run(&scheduler, scope, START + SECOND).deadline, Some(due));
                Ok(())
            })
            .unwrap();
        scheduler.shutdown().unwrap();
    }
    let actor = store.open(&Mem::KEY).unwrap();
    let prices = Rc::new(Prices::bind(
        actor.root(),
        Default::default(),
        Default::default(),
    ));
    let scheduler = Scheduler::new(Default::default()).unwrap();
    timer::attach(&scheduler, &prices).unwrap();
    for (now, next) in [
        (due - 1, Some(due)),
        (due, Some(due + SECOND)),
        (due + SECOND, None),
        (due + 2 * SECOND, None),
    ] {
        actor
            .with(|scope, _| {
                assert_eq!(run(&scheduler, scope, now).deadline, next);
                let v = prices.view(scope);
                assert_eq!(v.deadline()?, next);
                let m = v.mark(1, now)?;
                assert_eq!(m.fallbacks, u64::from(now >= due));
                if now >= due {
                    assert_eq!((m.price, m.observed_ns, m.applied_ns), (PRICE, START, due));
                }
                assert_eq!(
                    v.sample(2, 1, 1, now)?.reason,
                    if now < due + SECOND { 0 } else { 3 }
                );
                Ok(())
            })
            .unwrap();
    }
    scheduler.shutdown().unwrap();
}

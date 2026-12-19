//! One transient registration on the shared Reactor. On install and KEEP
//! its first readiness check reads the same book and leases as ingress.
use super::Venue;
use cdk_rsx_reactor::{
    Error, Result, WorkPriority,
    scheduler::{Readiness, Scheduler, Step, WorkDriver},
};
use cdk_rsx_rechain::Runtime;
use cdk_rsx_store::{ReadScope, Scope};
use std::rc::{Rc, Weak};

struct Expiry {
    venue: Weak<Venue>,
    history: Weak<Runtime>,
}

fn schedule(deadline: Option<u64>, now: u64) -> Readiness<WorkPriority> {
    let Some(at) = deadline else {
        return Readiness::default();
    };
    Readiness {
        priority: (at <= now).then_some(WorkPriority::Maintenance),
        deadline: (at > now).then_some(at),
        backlog: 1,
    }
}

impl WorkDriver for Expiry {
    fn owner(&self) -> bool {
        self.venue.strong_count() > 0 && self.history.strong_count() > 0
    }

    fn readiness(&self, scope: &ReadScope<'_>, now: u64) -> Readiness<WorkPriority> {
        let Some(venue) = self.venue.upgrade() else {
            return Readiness::default();
        };
        schedule(venue.view(scope).wake_at(now).expect("order deadline"), now)
    }

    fn step(&self, scope: &Scope<'_>, _: WorkPriority, now: u64) -> Result<Step<WorkPriority>> {
        let (Some(venue), Some(history)) = (self.venue.upgrade(), self.history.upgrade()) else {
            return Ok(Step::done(Readiness::default()));
        };
        let book = venue.view(scope);
        // A renewal or cancellation may supersede the wake before delivery.
        // Never carry an order, owner or prior cutoff across scheduler turns.
        let mut next = book.wake_at(now)?;
        if next.is_some_and(|at| at <= now) {
            if book.service_stage(history.view(scope), now)? != 0 {
                // A refused journal entry leaves the old deadline due. Park
                // until a change or rebind instead of spinning in this batch.
                return Ok(Step::done(Readiness::default()));
            }
            next = book.wake_at(now)?;
        }
        Ok(Step::done(schedule(next, now)))
    }
}

pub(crate) fn attach(
    scheduler: &Scheduler,
    venue: &Rc<Venue>,
    history: &Rc<Runtime>,
) -> Result<()> {
    let driver = Expiry {
        venue: Rc::downgrade(venue),
        history: Rc::downgrade(history),
    };
    // Local expiry needs no callback permits. Reactor owns clock delivery
    // and dispatch pause/resume. Trading pauses still allow refunds.
    let lease = scheduler.register_work(Rc::new(driver), false);
    if let Err(duplicate) = venue.order_wake.set(lease) {
        duplicate.remove();
        return Err(Error::AlreadyExists);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{
        Action,
        history::VenueLog,
        root, runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx::Principal;
    use cdk_rsx_reactor::scheduler::WakePlan;
    use cdk_rsx_rechain::Chain;

    const BTC: u128 = 100_000_000;

    fn setup() -> [Principal; 2] {
        root::install(()).unwrap();
        let people = [
            Principal::from_slice(&[11, 1]),
            Principal::from_slice(&[12, 1]),
        ];
        for asset in [0, 1] {
            submit(Action {
                asset,
                peer: Principal::from_slice(&[80 + asset, 1]),
                minter: Principal::from_slice(&[90 + asset, 1]),
                ..Action::new(people[0], 1, 0)
            });
        }
        for (index, who) in people.into_iter().enumerate() {
            submit(Action {
                asset: 1,
                index: index as u64,
                amount: 2 * BTC,
                ..Action::new(who, 9, 1)
            });
        }
        people
    }

    fn submit(a: Action) {
        assert_eq!(runtime::submit(&a), 0, "op {} key {}", a.op, a.key);
    }

    fn ask(who: Principal, key: u64, when: u64, deadline: u64) -> Action {
        Action {
            asset: 1,
            side: 1,
            amount: BTC,
            price: 100 * PRICE,
            when,
            extra: deadline,
            ..Action::new(who, 10, key)
        }
    }

    fn lease(who: Principal, index: u64, when: u64, seconds: u64) -> Action {
        Action {
            side: u8::from(seconds != 0),
            index,
            when,
            extra: seconds,
            ..Action::new(who, 23, 0)
        }
    }

    fn turn(now: u64, deadline: Option<u64>) {
        let plan = root::with(|app| {
            let runtime = app.settlements().runtime_handle();
            // Exhaust the simulated budget if a broken driver keeps publishing
            // the same due work. The plan assertion then fails instead of hanging.
            let mut checks = 0;
            Ok(runtime.scheduler().run(
                app.venue().access(),
                || now,
                || {
                    checks += 1;
                    if checks > 32 { u64::MAX } else { 0 }
                },
            )?)
        });
        assert_eq!(
            plan,
            WakePlan {
                immediate: false,
                deadline
            }
        );
    }

    fn records() -> u64 {
        root::read(|app| Ok(app.history().stats(VenueLog::ID)?.unwrap().next_index))
    }

    fn control(who: Principal) -> crate::maker::Control {
        root::read(|app| Ok(app.venue().control(who)?))
    }

    fn held(who: Principal, expected: u128) {
        runtime::inspect(|d| {
            let user = d.user(d.seat(who).unwrap());
            assert_eq!(user.held[1], expected);
            assert_eq!(user.free[1], 2 * BTC - expected);
        });
    }

    #[test]
    fn terminal_swap_leaves_the_old_alarm_to_recheck_the_extended_lease() {
        let [alice, bob] = setup();
        submit(Action {
            asset: 0,
            amount: 200_000_000,
            when: SECOND,
            ..Action::new(alice, 9, 2)
        });
        submit(ask(bob, 2, SECOND, 4 * SECOND));
        submit(ask(alice, 3, SECOND, 20 * SECOND));
        submit(lease(alice, 0, SECOND, 5));
        turn(SECOND, Some(4 * SECOND));
        submit(Action {
            asset: 1,
            index: 1,
            amount: 100_100_000,
            price: 100 * PRICE,
            target_amount: BTC,
            when: 3 * SECOND,
            extra: 15 * SECOND,
            ..Action::new(alice, 27, 4)
        });
        let after = records();
        assert_eq!(control(alice).cutoff_ns, 8 * SECOND);
        turn(3 * SECOND, Some(4 * SECOND));
        turn(4 * SECOND, Some(8 * SECOND));
        turn(6 * SECOND, Some(8 * SECOND));
        assert_eq!(records(), after);
        runtime::inspect(|d| {
            let a = d.user(d.seat(alice).unwrap());
            assert_eq!((a.free[1], a.held[1]), (2 * BTC, BTC));
        });
        turn(8 * SECOND, None);
        assert_eq!(records(), after + 1);
        assert_eq!(control(alice).fired_ns, 8 * SECOND);
        runtime::inspect(|d| {
            let a = d.user(d.seat(alice).unwrap());
            assert_eq!((a.free[1], a.held[1]), (3 * BTC, 0));
        });
        root::shutdown().unwrap();
    }

    #[test]
    fn replacement_retains_an_early_alarm_but_new_deadlines_preempt_it() {
        let [alice, bob] = setup();
        submit(ask(alice, 2, SECOND, 4 * SECOND));
        submit(lease(alice, 0, SECOND, 5));
        submit(ask(bob, 2, SECOND, 12 * SECOND));
        turn(SECOND, Some(4 * SECOND));
        let replace = |who, key, when, deadline| Action {
            op: 41,
            index: key - 1,
            target_price: 1,
            ..ask(who, key, when, deadline)
        };
        submit(replace(alice, 3, 3 * SECOND, 0));
        assert_eq!(control(alice).cutoff_ns, 8 * SECOND);
        let before = records();
        turn(3 * SECOND, Some(4 * SECOND));
        turn(4 * SECOND, Some(8 * SECOND));
        held(alice, BTC);
        assert_eq!(records(), before);
        submit(replace(bob, 3, 5 * SECOND, 7 * SECOND));
        turn(5 * SECOND, Some(7 * SECOND));
        turn(6 * SECOND, Some(7 * SECOND));
        held(bob, BTC);
        turn(7 * SECOND, Some(8 * SECOND));
        held(bob, 0);
        held(alice, BTC);
        turn(8 * SECOND, None);
        held(alice, 0);
        assert_eq!(control(alice).fired_ns, 8 * SECOND);
        assert_eq!(records(), before + 3);
        root::shutdown().unwrap();
    }

    #[test]
    fn earlier_hard_date_preempts_the_alarm_and_pause_keeps_expiry_live() {
        let [alice, bob] = setup();
        turn(0, None);
        submit(ask(bob, 2, SECOND, 10 * SECOND));
        turn(SECOND, Some(10 * SECOND));
        submit(ask(alice, 2, 2 * SECOND, 5 * SECOND));
        submit(Action {
            when: 3 * SECOND,
            side: 1,
            ..Action::new(alice, 2, 0)
        });
        let before = records();
        turn(5 * SECOND - 1, Some(5 * SECOND));
        held(alice, BTC);
        assert_eq!(records(), before);
        turn(5 * SECOND, Some(10 * SECOND));
        held(alice, 0);
        held(bob, BTC);
        assert_eq!(records(), before + 1);
        turn(12 * SECOND, None);
        held(bob, 0);
        turn(13 * SECOND, None);
        assert_eq!(records(), before + 2);
        root::shutdown().unwrap();
    }

    #[test]
    fn renewed_lease_ignores_old_wakes_and_releases_only_this_owner() {
        let [alice, bob] = setup();
        submit(lease(alice, 0, SECOND, 5));
        turn(SECOND, Some(6 * SECOND));
        submit(ask(alice, 2, 2 * SECOND, 0));
        turn(2 * SECOND, Some(7 * SECOND));
        submit(ask(alice, 3, 4 * SECOND, 0));
        submit(ask(bob, 2, 5 * SECOND, 0));
        let before = records();
        turn(7 * SECOND, Some(9 * SECOND));
        held(alice, 2 * BTC);
        assert_eq!(control(alice).generation, 1);
        assert_eq!(records(), before);
        turn(9 * SECOND, None);
        held(alice, 0);
        held(bob, BTC);
        turn(10 * SECOND, None);
        assert_eq!(records(), before + 1);
        assert_eq!(control(alice).generation, 2);
        root::shutdown().unwrap();
    }

    #[test]
    fn one_record_sweeps_a_hard_deadline_and_simultaneous_lease_expiries() {
        let [alice, bob] = setup();
        submit(ask(alice, 2, SECOND, 7 * SECOND));
        submit(ask(bob, 2, SECOND, 0));
        for who in [alice, bob] {
            submit(lease(who, 0, 2 * SECOND, 5));
        }
        turn(2 * SECOND, Some(7 * SECOND));
        let before = records();
        turn(7 * SECOND, None);
        assert_eq!(records(), before + 1);
        for who in [alice, bob] {
            held(who, 0);
            assert_eq!(control(who).fired_ns, 7 * SECOND);
        }
        root::shutdown().unwrap();
    }

    #[test]
    fn disarming_a_lease_restores_the_original_hard_deadline() {
        let [alice, _] = setup();
        submit(ask(alice, 2, SECOND, 12 * SECOND));
        submit(lease(alice, 0, 2 * SECOND, 5));
        turn(2 * SECOND, Some(7 * SECOND));
        submit(lease(alice, 1, 3 * SECOND, 0));
        turn(7 * SECOND, Some(12 * SECOND));
        held(alice, BTC);
        turn(12 * SECOND, None);
        held(alice, 0);
        root::shutdown().unwrap();
    }

    #[test]
    fn disarm_removes_the_wake_and_an_empty_lease_fires_once() {
        let [alice, _] = setup();
        submit(lease(alice, 0, SECOND, 5));
        turn(SECOND, Some(6 * SECOND));
        submit(lease(alice, 1, 2 * SECOND, 0));
        turn(2 * SECOND, None);
        let before = records();
        turn(6 * SECOND, None);
        assert_eq!(records(), before);
        submit(lease(alice, 2, 7 * SECOND, 5));
        turn(7 * SECOND, Some(12 * SECOND));
        turn(12 * SECOND, None);
        turn(13 * SECOND, None);
        assert_eq!(records(), before + 2);
        held(alice, 0);
        let state = control(alice);
        assert_eq!(
            (state.generation, state.cutoff_ns, state.fired_ns),
            (4, 0, 12 * SECOND)
        );
        root::shutdown().unwrap();
    }
}

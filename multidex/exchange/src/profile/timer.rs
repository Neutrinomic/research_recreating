//! One local Reactor driver per installation. The draft queue and its
//! next allowed sweep time live in profile memory, including across KEEP.
use super::Profiles;
use cdk_rsx_reactor::{
    Error, Result, WorkPriority,
    scheduler::{Readiness, Scheduler, Step, WorkDriver},
};
use cdk_rsx_store::{ReadScope, Scope};
use std::rc::{Rc, Weak};

struct Cleanup(Weak<Profiles>);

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

impl WorkDriver for Cleanup {
    fn owner(&self) -> bool {
        self.0.strong_count() > 0
    }

    fn readiness(&self, scope: &ReadScope<'_>, now: u64) -> Readiness<WorkPriority> {
        let Some(profiles) = self.0.upgrade() else {
            return Readiness::default();
        };
        schedule(
            profiles.view(scope).deadline().expect("profile deadline"),
            now,
        )
    }

    fn step(&self, scope: &Scope<'_>, _: WorkPriority, now: u64) -> Result<Step<WorkPriority>> {
        let Some(profiles) = self.0.upgrade() else {
            return Ok(Step::done(Readiness::default()));
        };
        let view = profiles.view(scope);
        // Opening or funding a profile may have superseded the alarm.
        // Recheck the live queue, then publish the persisted backoff so
        // Reactor can run other maintenance while a backlog drains.
        let mut next = view.deadline()?;
        if next.is_some_and(|at| at <= now) {
            view.sweep(now)?;
            next = view.deadline()?;
        }
        Ok(Step::done(schedule(next, now)))
    }
}

pub(crate) fn attach(scheduler: &Scheduler, profiles: &Rc<Profiles>) -> Result<()> {
    let driver = Cleanup(Rc::downgrade(profiles));
    let lease = scheduler.register_work(Rc::new(driver), false);
    if let Err(duplicate) = profiles.profile_wake.set(lease) {
        duplicate.remove();
        return Err(Error::AlreadyExists);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{profile, root, state::SECOND};
    use cdk_rsx::Principal;
    use cdk_rsx_reactor::scheduler::WakePlan;

    const WEEK: u64 = 7 * 86_400 * SECOND;

    fn open(who: Principal, now: u64) -> u64 {
        let p = profile::open(who, now, Some([17; 6]), String::new(), vec![]);
        assert_eq!(p.code, 0);
        assert_ne!(p.revision, 0);
        p.revision
    }

    fn turn(now: u64, deadline: Option<u64>) {
        let plan = root::with(|app| {
            let runtime = app.settlements().runtime_handle();
            // Bound the test even if a driver keeps publishing immediate work.
            let mut checks = 0;
            Ok(runtime.scheduler().run(
                app.profiles().access(),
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

    #[test]
    fn renewed_draft_outlives_the_old_alarm_but_queries_do_not_extend_it() {
        root::install(()).unwrap();
        turn(0, None);
        let who = Principal::from_slice(&[11, 1]);
        let revision = open(who, SECOND);
        let due = SECOND + WEEK;
        turn(SECOND, Some(due));
        assert_eq!(open(who, 2 * SECOND), revision);
        // An unrelated scheduler turn should still see the initial alarm.
        turn(2 * SECOND, Some(due));
        let renewed = due + SECOND;
        turn(due, Some(renewed));
        assert_eq!(profile::read(who, renewed - 1).revision, revision);
        assert_eq!(profile::read(who, renewed).code, 8);
        turn(renewed, None);
        // An earlier observation time bypasses lazy expiry, so absence
        // here verifies the driver actually removed the stored draft.
        assert_eq!(profile::read(who, renewed - 1).code, 8);
        assert!(open(who, renewed) > revision);
        turn(renewed, Some(renewed + WEEK));
        root::shutdown().unwrap();
    }

    #[test]
    fn tied_drafts_expire_in_touch_order_in_batches_of_32_two_seconds_apart() {
        root::install(()).unwrap();
        let due = SECOND + WEEK;
        // Reverse principal order to distinguish insertion order from key order.
        let owners: Vec<_> = (1..=65)
            .rev()
            .map(|n| Principal::from_slice(&[n, 1]))
            .collect();
        for &who in &owners {
            open(who, SECOND);
        }
        let removed = |count| {
            for (i, &who) in owners.iter().enumerate() {
                assert_eq!(
                    profile::read(who, due - 1).code,
                    if i < count { 8 } else { 0 }
                );
            }
        };
        turn(due - 1, Some(due));
        removed(0);
        turn(due, Some(due + 2 * SECOND));
        removed(32);
        assert!(owners.iter().all(|&who| profile::read(who, due).code == 8));
        turn(due + 2 * SECOND - 1, Some(due + 2 * SECOND));
        removed(32);
        turn(due + 2 * SECOND, Some(due + 4 * SECOND));
        removed(64);
        turn(due + 4 * SECOND, None);
        removed(65);
        root::shutdown().unwrap();
    }
}

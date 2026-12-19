//! A single Reactor driver services all four markets, including deadlines retained across KEEP.
use super::Prices;
use cdk_rsx_reactor::{
    Error, Result, WorkPriority,
    scheduler::{Readiness, Scheduler, Step, WorkDriver},
};
use cdk_rsx_store::{ReadScope, Scope};
use std::rc::{Rc, Weak};

struct Deadlines(Weak<Prices>);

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

impl WorkDriver for Deadlines {
    fn owner(&self) -> bool {
        self.0.strong_count() > 0
    }

    fn readiness(&self, scope: &ReadScope<'_>, now: u64) -> Readiness<WorkPriority> {
        let Some(prices) = self.0.upgrade() else {
            return Readiness::default();
        };
        schedule(prices.view(scope).deadline().expect("price deadline"), now)
    }

    fn step(&self, scope: &Scope<'_>, _: WorkPriority, now: u64) -> Result<Step<WorkPriority>> {
        let Some(prices) = self.0.upgrade() else {
            return Ok(Step::done(Readiness::default()));
        };
        let view = prices.view(scope);
        // An early decision or epoch change can supersede an alarm.
        // Recheck it, sweep the bounded live set and compute
        // the next deadline from retained state.
        let mut next = view.deadline()?;
        if next.is_some_and(|at| at <= now) {
            view.sweep(now)?;
            next = view.deadline()?;
        }
        Ok(Step::done(schedule(next, now)))
    }
}

pub(crate) fn attach(scheduler: &Scheduler, prices: &Rc<Prices>) -> Result<()> {
    let driver = Deadlines(Rc::downgrade(prices));
    let lease = scheduler.register_work(Rc::new(driver), false);
    if let Err(duplicate) = prices.price_wake.set(lease) {
        duplicate.remove();
        return Err(Error::AlreadyExists);
    }
    Ok(())
}

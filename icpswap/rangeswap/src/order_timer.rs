//! One shared Reactor deadline. Idle pools publish no deadline. The transient
//! lease and delivery are disposable. Rebinding after KEEP rediscovers the
//! durable order and waits for its watchdog before issuing a new generation.
use crate::{
    book::{self, Action},
    positions::Ticket,
    workflows::Services,
};
use cdk_rsx_reactor::{
    Result,
    scheduler::{Lease, Readiness, Scheduler, Step, WorkDriver},
    wire::WorkPriority,
};
use cdk_rsx_store::{ReadScope, Scope};
use std::{
    cell::{Cell, OnceCell},
    rc::Rc,
};

pub(crate) type Wake = OnceCell<Lease<WorkPriority>>;
const STEP_NS: u64 = 1_000_000_000;

#[derive(Clone, Copy)]
pub(crate) struct Head {
    pub ticket: Ticket,
    pub retry_at: u64,
    pub can_begin: bool,
}

struct Driver {
    jobs: std::rc::Weak<Services>,
    pending: Cell<Option<Alarm>>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Alarm {
    ticket: Ticket,
    at: u64,
    deliver: bool,
}

impl Alarm {
    fn reconcile(current: Option<Self>, head: Option<Head>, now: u64) -> Option<Self> {
        let Head {
            ticket,
            retry_at,
            can_begin,
        } = head?;
        // Begin debits the budget. The last issued ticket can still finish
        // before its deadline. After that only the owner can release it.
        if !can_begin {
            return current.filter(|a| a.ticket == ticket && a.deliver && now < retry_at);
        }
        if ticket.generation != 0 && retry_at <= now {
            return Some(Self {
                ticket,
                at: retry_at,
                deliver: false,
            });
        }
        if current.is_some_and(|alarm| alarm.ticket == ticket) {
            return current;
        }
        Some(Self {
            ticket,
            at: if ticket.generation == 0 {
                now.saturating_add(STEP_NS)
            } else {
                retry_at
            },
            deliver: false,
        })
    }

    fn readiness(self, now: u64) -> Readiness<WorkPriority> {
        Readiness {
            priority: (self.at <= now).then_some(WorkPriority::Maintenance),
            deadline: (self.at > now).then_some(self.at),
            backlog: 1,
        }
    }
}

impl Driver {
    fn refresh(&self, head: Option<Head>, now: u64) -> Readiness<WorkPriority> {
        let next = Alarm::reconcile(self.pending.get(), head, now);
        self.pending.set(next);
        next.map(|a| a.readiness(now)).unwrap_or_default()
    }
}

impl WorkDriver for Driver {
    fn owner(&self) -> bool {
        self.jobs.strong_count() > 0
    }

    fn readiness(&self, scope: &ReadScope<'_>, now: u64) -> Readiness<WorkPriority> {
        let Some(jobs) = self.jobs.upgrade() else {
            return Default::default();
        };
        self.refresh(
            jobs.book.view(scope).order_head().expect("order queue"),
            now,
        )
    }

    fn step(&self, s: &Scope<'_>, _: WorkPriority, now: u64) -> Result<Step<WorkPriority>> {
        let Some(jobs) = self.jobs.upgrade() else {
            return Ok(Step::done(Default::default()));
        };
        let pool = jobs.book.view(s);
        let head = pool.order_head()?;
        let offered = self.pending.get();
        let readiness = self.refresh(head, now);
        // Never reinterpret a stale scheduler turn as permission to deliver a
        // different ticket. A late delivery becomes a separate watchdog turn.
        if readiness.priority.is_none() || offered != self.pending.get() {
            return Ok(Step::done(readiness));
        }
        let alarm = self.pending.take().expect("ready alarm");
        if alarm.deliver {
            let slot = pool.count()?;
            let action = Action::Execute {
                ticket: alarm.ticket,
                now,
            };
            if pool.record(jobs.history.view(s), action)? == book::OK && pool.count()? > slot {
                jobs.schedule(s, slot, now, [0; 3])?;
            }
        } else if pool.record(jobs.history.view(s), Action::Begin { now })? == book::OK {
            let ticket = pool.ticket()?;
            // A final timeout releases the owner and returns generation zero.
            if ticket.generation != 0 {
                self.pending.set(Some(Alarm {
                    ticket,
                    at: now.saturating_add(STEP_NS),
                    deliver: true,
                }));
            }
        }
        Ok(Step::done(self.refresh(pool.order_head()?, now)))
    }
}

pub(crate) fn attach(scheduler: &Scheduler, jobs: &Rc<Services>) {
    let driver = Driver {
        jobs: Rc::downgrade(jobs),
        pending: Cell::new(None),
    };
    let lease = scheduler.register_work(Rc::new(driver), false);
    assert!(jobs.book.order_wake.set(lease).is_ok());
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lost_early_late_and_replaced_deliveries_are_not_executable() {
        let t = Ticket {
            id: 1,
            order: 4,
            generation: 7,
            ..Default::default()
        };
        let alarm = Alarm {
            ticket: t,
            at: 2,
            deliver: true,
        };
        let head = Some(Head {
            ticket: t,
            retry_at: 10,
            can_begin: true,
        });
        let last = Some(Head {
            ticket: t,
            retry_at: 10,
            can_begin: false,
        });
        assert_eq!(Alarm::reconcile(Some(alarm), last, 2), Some(alarm));
        assert_eq!(Alarm::reconcile(Some(alarm), last, 10), None);
        assert_eq!(Alarm::reconcile(None, last, 2), None);
        assert_eq!(Alarm::reconcile(Some(alarm), head, 2), Some(alarm));
        assert!(alarm.readiness(1).priority.is_none());
        assert_eq!(Alarm::reconcile(Some(alarm), None, 2), None);
        let watchdog = Alarm {
            ticket: t,
            at: 10,
            deliver: false,
        };
        assert_eq!(Alarm::reconcile(None, head, 2), Some(watchdog));
        assert_eq!(Alarm::reconcile(Some(alarm), head, 10), Some(watchdog));
        let next = Ticket { generation: 8, ..t };
        let updated = Alarm::reconcile(
            Some(alarm),
            Some(Head {
                ticket: next,
                retry_at: 20,
                can_begin: true,
            }),
            12,
        )
        .unwrap();
        assert_eq!(
            updated,
            Alarm {
                ticket: next,
                at: 20,
                deliver: false
            }
        );
    }

    #[test]
    fn queue_refresh_does_not_postpone_the_first_wakeup() {
        let head = Some(Head {
            ticket: Ticket {
                id: 1,
                order: 1,
                ..Default::default()
            },
            retry_at: 0,
            can_begin: true,
        });
        let a = Alarm::reconcile(None, head, 0).unwrap();
        assert_eq!(a.readiness(0).deadline, Some(STEP_NS));
        assert_eq!(Alarm::reconcile(Some(a), head, 100), Some(a));
        assert_eq!(
            a.readiness(STEP_NS).priority,
            Some(WorkPriority::Maintenance)
        );
    }
}

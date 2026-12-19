//! Revisit unsent reservations through Takt. Only the durable book determines
//! eligibility. A transient pass scans a bounded interval of its pending index.
//! New notifications cannot rewind the cursor or extend the current pass.
use crate::{book, workflows::Services};
use cdk_rsx_reactor::{
    Result,
    scheduler::{Lease, Readiness, Scheduler, Step, WorkDriver},
    wire::WorkPriority,
};
use cdk_rsx_store::{Access, ReadScope, Scope};
use std::{
    cell::{Cell, OnceCell},
    rc::{Rc, Weak},
};

type Span = (u32, u32); // inclusive lower, exclusive upper

#[derive(Default, Clone, Copy)]
struct Scan {
    current: Option<Span>,
    next: Option<Span>,
}

impl Scan {
    fn mark(&mut self, start: u32, stop: u32) {
        if start >= stop {
            return;
        }
        let Some((cursor, end)) = self.current else {
            self.current = Some((start, stop));
            return;
        };
        if start >= cursor && stop <= end {
            return;
        }
        self.next = Some(match self.next {
            None => (start, stop),
            Some((lo, hi)) => (lo.min(start), hi.max(stop)),
        });
    }

    // A restart is a readiness hint. It must not extend or rewind a
    // running pass or enqueue another pass behind it. Ordinary mutations
    // continue to mark their own ranges, including any newly eligible rows.
    fn restart(&mut self, start: u32, stop: u32) {
        if self.current.is_none() {
            self.mark(start, stop);
        }
    }

    fn advance(&mut self, cursor: u32) {
        let (previous, end) = self.current.expect("active payout page");
        assert!(cursor > previous && cursor <= end);
        self.current = if cursor == end {
            self.next.take()
        } else {
            Some((cursor, end))
        };
    }
}

#[derive(Default)]
pub(crate) struct Wake {
    lease: OnceCell<Lease<WorkPriority>>,
    scan: Cell<Scan>,
}

impl Wake {
    pub fn mark(&self, start: u32, stop: u32) {
        let mut scan = self.scan.get();
        scan.mark(start, stop);
        self.scan.set(scan);
        self.capacity_changed();
    }

    pub(crate) fn restart(&self, start: u32, stop: u32) -> bool {
        let Some(lease) = self.lease.get() else {
            return false;
        };
        let mut scan = self.scan.get();
        scan.restart(start, stop);
        self.scan.set(scan);
        if scan.current.is_none() {
            return false;
        }
        lease.changed();
        true
    }

    pub fn capacity_changed(&self) {
        if self.scan.get().current.is_some()
            && let Some(lease) = self.lease.get()
        {
            lease.changed();
        }
    }
}

struct Driver(Weak<Services>);

impl Driver {
    fn ready<A: Access>(jobs: &Services, s: &A, now: u64) -> Result<Readiness<WorkPriority>> {
        let wake = &jobs.book.payout_wake;
        if wake.scan.get().current.is_none() || cdk_rsx::dispatch::is_paused() {
            return Ok(Default::default());
        }
        if !jobs.book.view(s).payouts_enabled()? {
            wake.scan.set(Scan::default());
            return Ok(Default::default());
        }
        let engine = jobs.payments.view(s);
        if engine.pending()? >= book::MAX_PAYMENT_TASKS {
            // Finish can wake us just before Takt's terminal step frees a
            // pending slot. Yield to local work. No timer for blocked calls.
            return Ok(Readiness {
                deadline: engine
                    .has_ready()?
                    .then_some(now.saturating_add(100_000_000)),
                ..Default::default()
            });
        }
        Ok(Readiness {
            priority: Some(WorkPriority::Maintenance),
            deadline: None,
            backlog: 1,
        })
    }
}

impl WorkDriver for Driver {
    fn owner(&self) -> bool {
        self.0.strong_count() > 0
    }

    fn readiness(&self, s: &ReadScope<'_>, now: u64) -> Readiness<WorkPriority> {
        self.0
            .upgrade()
            .map(|jobs| Self::ready(&jobs, s, now).expect("payout readiness"))
            .unwrap_or_default()
    }

    fn step(&self, s: &Scope<'_>, _: WorkPriority, now: u64) -> Result<Step<WorkPriority>> {
        let Some(jobs) = self.0.upgrade() else {
            return Ok(Step::done(Default::default()));
        };
        let ready = Self::ready(&jobs, s, now)?;
        if ready.priority.is_none() {
            return Ok(Step::done(ready));
        }
        let wake = &jobs.book.payout_wake;
        let mut scan = wake.scan.get();
        let (start, stop) = scan.current.expect("ready page");
        let (cursor, slot) = jobs.book.view(s).payout_page(start, stop)?;
        // Advance before scheduling. If the second leg hits capacity, its
        // new notification must remain visible behind this cursor.
        scan.advance(cursor);
        wake.scan.set(scan);
        if let Some(slot) = slot {
            jobs.schedule(s, slot, now, [0; 3])?;
        }
        Ok(Step::done(Self::ready(&jobs, s, now)?))
    }
}

pub(crate) fn attach(scheduler: &Scheduler, jobs: &Rc<Services>) {
    let wake = &jobs.book.payout_wake;
    // The capacity subscription also refreshes this driver on SDK resume.
    let lease = scheduler.register_work(Rc::new(Driver(Rc::downgrade(jobs))), true);
    assert!(wake.lease.set(lease).is_ok());
    wake.mark(0, book::PHYSICAL_ROWS as u32);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_only_arms_a_missing_pass_and_preserves_ordinary_notifications() {
        let mut s = Scan::default();
        s.restart(0, 0);
        assert_eq!(s.current, None);
        s.restart(16, 24);
        s.advance(20);
        for _ in 0..10 {
            s.restart(0, 100);
            assert_eq!(s.current, Some((20, 24)));
            assert_eq!(s.next, None);
        }
        s.mark(1, 2);
        s.restart(0, 100);
        s.advance(24);
        assert_eq!(s.current, Some((1, 2)));
        s.advance(2);
        assert_eq!(s.current, None);
        s.restart(3, 5);
        assert_eq!(s.current, Some((3, 5)));
    }

    #[test]
    fn new_marks_cannot_rewind_or_extend_a_busy_pass() {
        let mut scan = Scan::default();
        scan.mark(0, 100);
        for i in 0..100 {
            scan.mark(i, 100);
            scan.mark(0, i);
            scan.mark(100, 101 + i);
            assert_eq!(scan.current, Some((i, 100)));
            scan.advance(i + 1);
        }
        assert_eq!(scan.current, Some((0, 200)));
        scan.advance(200);
        assert!(scan.current.is_none());
    }
    #[test]
    fn second_leg_at_capacity_and_late_no_send_are_preserved() {
        let mut scan = Scan::default();
        scan.mark(10, 20);
        scan.advance(14);
        scan.mark(13, 14);
        scan.mark(1, 2);
        scan.mark(18, 19);
        assert_eq!(scan.current, Some((14, 20)));
        scan.advance(20);
        assert_eq!(scan.current, Some((1, 14)));
        scan.advance(14);
        assert!(scan.current.is_none());
    }
}

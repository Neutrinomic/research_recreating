//! One transient deadline per receiver. Timers never own the desk or its
//! commands. KEEP reconstructs the schedule from the retained policy and phase.
use crate::{SECOND, State, api, arm, audit, change, current_phase, journal, work};
use cdk_rsx_timers::{TimerId, clear_timer, set_timer};
use std::{
    cell::Cell,
    rc::{Rc, Weak},
    time::Duration,
};

const MINUTE: u64 = 60 * SECOND;
const DAY: u64 = 86_400 * SECOND;

fn deadline(s: &State, now: u64, pending: Option<u64>) -> Option<u64> {
    if !s.policy.automatic {
        return None;
    }
    // A manual command needs an explicit advance or proof. If an old
    // alarm reaches it, sleep until save() records a terminal outcome.
    if s.phase == 0 && s.active.id != 0 {
        return pending;
    }
    let Some(soon) = now.checked_add(MINUTE) else {
        return pending;
    };
    let earliest = if s.phase == 2 {
        s.next_swap
    } else if s.phase == 0 && s.last_check != 0 {
        s.last_check.saturating_add(DAY)
    } else {
        0
    };
    // Policy writes cannot postpone even a deadline already in dispatch.
    let next = soon.max(earliest);
    Some(pending.map_or(next, |old| old.min(next)))
}

#[derive(Default)]
pub(crate) struct Clock {
    pending: Cell<Option<(u64, TimerId)>>,
    busy: Cell<bool>,
}

impl Clock {
    pub(crate) fn schedule(self: &Rc<Self>, s: &State, now: u64) {
        let old = self.pending.get().map(|(at, _)| at);
        let next = deadline(s, now, old);
        if next == old {
            return;
        }
        // Invalidate before clear_timer drops the captured delivery.
        if let Some((_, id)) = self.pending.take() {
            clear_timer(id);
        }
        if let Some(at) = next {
            let alarm = Alarm {
                clock: Rc::downgrade(self),
                at,
            };
            let id = set_timer(Duration::from_nanos(at - now), alarm.fire());
            self.pending.set(Some((at, id)));
        }
    }

    fn claim(&self, at: u64) -> bool {
        if self.pending.get().is_some_and(|p| p.0 == at) {
            self.pending.set(None);
            return true;
        }
        false
    }

    fn enter(&self) -> Option<Running<'_>> {
        (!self.busy.replace(true)).then(|| Running(self))
    }
}

struct Running<'a>(&'a Clock);
impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.busy.set(false);
    }
}

struct Alarm {
    clock: Weak<Clock>,
    at: u64,
}

impl Alarm {
    async fn fire(self) {
        let Some(clock) = self.clock.upgrade() else {
            return;
        };
        if !clock.claim(self.at) {
            return;
        }
        drop(self);
        let Some(_running) = clock.enter() else {
            arm();
            return;
        };
        if cdk_rsx::dispatch::is_paused() {
            arm();
            return;
        }
        let prior = current_phase();
        if change(|d| d.daily(api::time())) {
            if prior == 0 {
                audit(journal::START, 0);
            }
            let _ = work(true).await;
        } else {
            arm();
        }
    }
}

impl Drop for Alarm {
    fn drop(&mut self) {
        // A terminal rejection can drop the one-shot before fire commits.
        // On intentional cancellation the slot has gone. During old-code
        // teardown the root drops its Clock before the SDK drops timers.
        if self
            .clock
            .upgrade()
            .is_some_and(|clock| clock.claim(self.at))
        {
            arm();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_cancels_and_repeated_writes_cannot_starve() {
        let mut s = State::default();
        assert_eq!(deadline(&s, 1, None), None);
        s.policy.automatic = true;
        let first = deadline(&s, 1, None);
        assert_eq!(first, Some(MINUTE + 1));
        for now in [2, MINUTE, MINUTE + 1, DAY] {
            assert_eq!(deadline(&s, now, first), first);
        }
        s.policy.automatic = false;
        assert_eq!(deadline(&s, 2, first), None);
    }

    #[test]
    fn rebind_uses_retained_eligibility_and_skips_missed_intervals() {
        let mut s = State::default();
        s.policy.automatic = true;
        s.last_check = 1;
        let daily = deadline(&s, MINUTE, None);
        assert_eq!(daily, Some(DAY + 1));
        assert_eq!(deadline(&s, DAY, None), Some(DAY + MINUTE));
        assert_eq!(deadline(&s, 6 * DAY, None), Some(6 * DAY + MINUTE));
        for phase in 1..=6 {
            s.phase = phase;
            assert_eq!(deadline(&s, MINUTE, daily), Some(2 * MINUTE));
        }
        s.phase = 2;
        s.next_swap = 3 * MINUTE + 1;
        assert_eq!(deadline(&s, MINUTE, None), Some(s.next_swap));
        assert_eq!(deadline(&s, s.next_swap, None), Some(s.next_swap + MINUTE));
        assert_eq!(deadline(&s, u64::MAX - MINUTE, None), Some(u64::MAX));
        assert_eq!(deadline(&s, u64::MAX, None), None);
    }

    #[test]
    fn manual_work_cannot_turn_into_automatic_work() {
        let mut s = State::default();
        s.policy.automatic = true;
        s.active.id = 7;
        assert_eq!(deadline(&s, 1, Some(MINUTE)), Some(MINUTE));
        assert_eq!(deadline(&s, MINUTE, None), None);
        s.phase = 1;
        assert_eq!(deadline(&s, MINUTE, None), Some(2 * MINUTE));
    }

    #[test]
    fn a_suspended_callback_excludes_another_worker_until_drop() {
        let clock = Clock::default();
        let running = clock.enter().unwrap();
        assert!(clock.enter().is_none());
        assert!(clock.enter().is_none());
        drop(running);
        assert!(clock.enter().is_some());
    }

    #[test]
    fn replacement_and_teardown_disarm_unpolled_delivery() {
        let clock = Rc::new(Clock::default());
        let alarm = Alarm {
            clock: Rc::downgrade(&clock),
            at: 1,
        };
        clock.pending.set(Some((2, TimerId::default())));
        drop(alarm);
        assert!(clock.claim(2));
        assert!(!clock.claim(2));
        clock.pending.set(Some((3, TimerId::default())));
        let task = Alarm {
            clock: Rc::downgrade(&clock),
            at: 3,
        }
        .fire();
        drop(clock);
        drop(task);
    }
}

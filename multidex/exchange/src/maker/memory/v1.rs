//! Seat numbers are permanent. An empty seat is disarmed and has generation 0.
//! Absolute times are nanoseconds. A control consumes its generation even
//! when it sets the same interval. A passive fill never renews a timer.
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Result, Scope};

pub(in crate::maker) const SEATS: usize = 16;

#[derive(Clone, Copy, NyxusData)]
#[repr(C)]
pub(in crate::maker) struct Lease {
    pub(in crate::maker) who: Principal,
    pub(in crate::maker) generation: u64,
    pub(in crate::maker) seconds: u32,
    pub(in crate::maker) cutoff_ns: u64,
    pub(in crate::maker) fired_ns: u64,
}

impl Default for Lease {
    fn default() -> Self {
        Self {
            who: Principal::anonymous(),
            generation: 0,
            seconds: 0,
            cutoff_ns: 0,
            fired_ns: 0,
        }
    }
}

impl Lease {
    pub(in crate::maker) fn due(&self, now: u64) -> bool {
        self.cutoff_ns != 0 && self.cutoff_ns <= now
    }

    pub(in crate::maker) fn set(&mut self, now: u64, seconds: Option<u64>) -> Option<()> {
        self.seconds = seconds.map_or(0, |s| s.clamp(5, 86_400) as u32);
        self.cutoff_ns = if self.seconds == 0 {
            0
        } else {
            now.checked_add(u64::from(self.seconds) * 1_000_000_000)?
        };
        Some(())
    }
}

#[derive(Default, NyxusData)]
#[repr(C)]
pub(crate) struct Data {
    pub(in crate::maker) rows: [Lease; SEATS],
}

#[cdk_rsx_store::memory(owner = crate::maker)]
pub(crate) struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(&KEY, Data::default())
}

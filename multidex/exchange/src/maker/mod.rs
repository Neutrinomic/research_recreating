//! Private disconnect controls. The economic reducer owns the orders.
//! A mask refers to immutable, one-based venue seats, never to client IDs.
pub mod memory;
use crate::{Action, engine::REPLAY};
use cdk_rsx::Principal;
use cdk_rsx_store::{
    Access, Scope,
    reducer::{Commit, pure},
};
use memory::current as Mem;

const _: () = assert!(Mem::SEATS == crate::state::SEATS && Mem::SEATS <= 64);

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Maker {}

#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct Control {
    pub generation: u64,
    pub seconds: u32,
    pub cutoff_ns: u64,
    pub fired_ns: u64,
}

fn due(data: &Mem::Data, now: u64) -> u64 {
    data.rows
        .iter()
        .enumerate()
        .fold(0, |mask, (i, l)| mask | (u64::from(l.due(now)) << i))
}

impl<A: Access> View<'_, A> {
    pub(crate) fn control(&self, who: Principal) -> cdk_rsx_store::Result<Control> {
        let data = self.memory.read()?;
        Ok(data
            .rows
            .iter()
            .find(|l| l.who == who && l.generation != 0)
            .map(|l| Control {
                generation: l.generation,
                seconds: l.seconds,
                cutoff_ns: l.cutoff_ns,
                fired_ns: l.fired_ns,
            })
            .unwrap_or_default())
    }
    pub(crate) fn deadline(&self) -> cdk_rsx_store::Result<Option<u64>> {
        Ok(self
            .memory
            .read()?
            .rows
            .iter()
            .map(|l| l.cutoff_ns)
            .filter(|n| *n != 0)
            .min())
    }
    pub(crate) fn armed(&self) -> cdk_rsx_store::Result<u64> {
        Ok(self
            .memory
            .read()?
            .rows
            .iter()
            .filter(|l| l.cutoff_ns != 0)
            .count() as u64)
    }
    pub(crate) fn due(&self, now: u64) -> cdk_rsx_store::Result<u64> {
        let data = self.memory.read()?;
        Ok(due(&data, now))
    }
}

enum Plan {
    Unchanged,
    Change(usize, Mem::Lease),
    Fire(u64, u64),
}

fn decide(data: &Mem::Data, a: &Action) -> Result<Plan, u8> {
    match a.op {
        23 => {
            let i = usize::from(a.asset).checked_sub(1).ok_or(4u8)?;
            let mut l = *data.rows.get(i).ok_or(4u8)?;
            if l.generation != a.index || l.due(a.when) || (l.generation != 0 && l.who != a.who) {
                return Err(10);
            }
            if a.side > 1 || a.extra > u32::MAX as u64 {
                return Err(5);
            }
            if a.side == 0 && l.seconds == 0 {
                return Err(REPLAY);
            }
            l.who = a.who;
            l.generation = l.generation.checked_add(1).ok_or(7u8)?;
            l.set(a.when, (a.side == 1).then_some(a.extra))
                .ok_or(12u8)?;
            Ok(Plan::Change(i, l))
        }
        24 => {
            // Reject stale masks even if the venue has already prepared releases.
            if due(data, a.when) != a.index {
                return Err(10);
            }
            if data
                .rows
                .iter()
                .any(|l| l.due(a.when) && l.generation == u64::MAX)
            {
                return Err(7);
            }
            Ok(Plan::Fire(a.index, a.when))
        }
        10..=14 | 18 | 26 | 27 | 28 | 29 | 31 | 33..=35 | 41..=45 => {
            if due(data, a.when) != 0 {
                return Err(12);
            }
            let Some(i) = data
                .rows
                .iter()
                .position(|l| l.seconds != 0 && l.who == a.who)
            else {
                return Ok(Plan::Unchanged);
            };
            let mut l = data.rows[i];
            l.set(a.when, Some(u64::from(l.seconds))).ok_or(12u8)?;
            Ok(Plan::Change(i, l))
        }
        _ => Ok(Plan::Unchanged),
    }
}
fn apply(data: &mut Mem::Data, p: Plan) {
    match p {
        Plan::Unchanged => (),
        Plan::Change(i, l) => data.rows[i] = l,
        Plan::Fire(mask, now) => {
            for (i, l) in data.rows.iter_mut().enumerate() {
                if mask & (1 << i) != 0 {
                    l.seconds = 0;
                    l.cutoff_ns = 0;
                    l.fired_ns = now;
                    l.generation += 1;
                }
            }
        }
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn reducer(self) -> impl Commit<Action, Error = u8> {
        pure(self.memory, decide, apply)
    }
}

pub(crate) mod api;

//! Private, non-economic profile owner. Cosmetic changes use local Store
//! reducers. A confirmed incoming credit promotes the draft inside the
//! original Rechain dispatch, including settlements running under Takt.
pub mod memory;
mod names;
mod reducer;
pub(crate) mod timer;

use crate::{
    root,
    state::{Data, ORDINARY_MOVES, SECOND},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_reactor::{WorkPriority, scheduler::Lease};
use cdk_rsx_store::{
    Access, Result, Scope,
    reducer::{dispatch, pure},
};
use memory::current as Mem;
use reducer::{Edit, Maintenance, Request, Settings};
use std::cell::OnceCell;

const GRACE: u64 = 7 * 86400 * SECOND;
const SWEEP_BATCH: usize = 32;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Profiles {
    profile_wake: OnceCell<Lease<WorkPriority>>,
}

#[cdk_rsx::dto]
pub struct Profile {
    pub code: u8,
    pub owner: Principal,
    pub username: String,
    pub short_id: String,
    pub created_ns: u64,
    pub changes: u8,
    pub revision: u64,
    pub promoted: bool,
    pub last: String,
    pub recent: Vec<String>,
}

fn empty(owner: Principal, code: u8, promoted: bool) -> Profile {
    Profile {
        code,
        owner,
        username: String::new(),
        short_id: String::new(),
        created_ns: 0,
        changes: 0,
        revision: 0,
        promoted,
        last: String::new(),
        recent: Vec::new(),
    }
}

// Successful incoming transfers live in ordinary slots, which never rotate.
// This predicate also works for an old account with no remaining assets.
fn funded(d: &Data, who: Principal) -> bool {
    d.seat(who).is_some_and(|seat| {
        d.transfers[..ORDINARY_MOVES.min(d.moves as usize)]
            .iter()
            .any(|t| t.owner == seat && t.status == 4 && matches!(t.kind, 1 | 3) && t.amount > 0)
    })
}

impl<A: Access> View<'_, A> {
    fn snapshot(&self, who: Principal, now: u64, promoted: bool) -> Result<Profile> {
        let data = self.memory.read()?;
        let Some(row) = data.cards.get(&who).filter(|c| !reducer::expired(c, now)) else {
            return Ok(empty(who, 8, promoted));
        };
        let principal = who.to_text();
        Ok(Profile {
            owner: who,
            code: 0,
            promoted,
            username: names::name(row.choices[row.changes as usize]),
            short_id: principal
                .split('-')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase(),
            created_ns: row.created_ns,
            changes: row.changes,
            revision: row.revision,
            last: row.last.as_str().to_owned(),
            recent: row.recent.iter().map(|s| s.as_str().to_owned()).collect(),
        })
    }

    fn deadline(&self) -> Result<Option<u64>> {
        let d = self.memory.read()?;
        Ok(d.drafts
            .first_key_value()
            .map(|(&(seen, _), _)| seen.saturating_add(GRACE).max(d.next_sweep_ns)))
    }
}

impl View<'_, Scope<'_>> {
    fn wake(&self) {
        if let Some(lease) = self.service.profile_wake.get() {
            lease.changed();
        }
    }

    fn edit(&self, a: Request) -> Result<Profile> {
        let before = if a.funded { None } else { self.deadline()? };
        let handler = pure(self.memory, reducer::decide, reducer::apply);
        let decision = dispatch(&a, &handler)?;
        let mut result = self.snapshot(a.who, a.now, a.funded)?;
        if let Err(code) = decision {
            result.code = code;
        } else if !a.funded
            && let Some(next) = self.deadline()?
            && before.is_none_or(|old| next < old)
        {
            // A previously scheduled early alarm re-reads the live index.
            // Only an earlier deadline or a newly nonempty queue needs a wake.
            self.wake();
        }
        Ok(result)
    }

    fn sweep(&self, now: u64) -> Result<()> {
        dispatch(
            &Maintenance::Expire(now),
            &pure(self.memory, reducer::maintain, reducer::commit),
        )?
    }

    pub(crate) fn promote(&self, who: Principal, now: u64) -> Result<()> {
        if !self
            .memory
            .read()?
            .cards
            .get(&who)
            .is_some_and(|row| row.touch != 0)
        {
            return Ok(());
        }
        dispatch(
            &Maintenance::Credit(who, now),
            &pure(self.memory, reducer::maintain, reducer::commit),
        )??;
        // Removing a draft cannot bring the next deadline forward.
        Ok(())
    }
}

pub(crate) fn read(who: Principal, now: u64) -> Profile {
    root::read(|app| {
        let promoted = app.venue().inspect(|d| funded(d, who))?;
        Ok(app.profiles().snapshot(who, now, promoted)?)
    })
}

fn edit(who: Principal, now: u64, edit: Edit) -> Profile {
    root::with(|app| {
        let funded = app.venue().inspect(|d| funded(d, who))?;
        Ok(app.profiles().edit(Request {
            who,
            now,
            funded,
            edit,
        })?)
    })
}

pub(crate) fn open(
    who: Principal,
    now: u64,
    draws: Option<[u32; 6]>,
    last: String,
    recent: Vec<String>,
) -> Profile {
    edit(who, now, Edit::Open(draws, Settings { last, recent }))
}

#[cdk_rsx::query]
fn my_profile() -> Profile {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return empty(who, 1, false);
    }
    read(who, api::time())
}

#[cdk_rsx::update]
async fn open_profile(last: String, recent: Vec<String>) -> Profile {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return empty(who, 1, false);
    }
    let start = api::time();
    let data = Settings { last, recent };
    let prior = read(who, start);
    if !data.valid() {
        return Profile { code: 5, ..prior };
    }
    if prior.code == 0 {
        return open(who, start, None, data.last, data.recent);
    }
    // No Store view lives across the call. A credit can land in the meantime.
    // Recheck the latest profile and eligibility before installing a name.
    let draws = names::draw(who).await;
    if !crate::allowed(who) {
        return empty(who, 1, false);
    }
    open(who, api::time(), draws, data.last, data.recent)
}

#[cdk_rsx::update]
fn regenerate_name(expected: u64) -> Profile {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return empty(who, 1, false);
    }
    edit(who, api::time(), Edit::Rename(expected))
}

#[cdk_rsx::update]
fn save_preferences(expected: u64, last: String, recent: Vec<String>) -> Profile {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return empty(who, 1, false);
    }
    edit(
        who,
        api::time(),
        Edit::Save(expected, Settings { last, recent }),
    )
}

#[cfg(test)]
mod tests;

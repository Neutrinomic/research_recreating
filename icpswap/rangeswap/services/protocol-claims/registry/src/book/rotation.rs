//! The only new durable fact is an authenticated change of active pool code.
//! Never reuse a pending batch's history cursor across images.
use super::*;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct RequestPin {
    pub revision: u16,
    pub creation: u64,
    pub pool: Principal,
    pub from: [u8; 32],
    pub to: [u8; 32],
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Evidence {
    pub checked: Checked,
    pub prior_hash: [u8; 32],
    pub prior_at: u64,
    pub upgraded_at: u64,
    pub upgraded_by: Principal,
    pub deployed_version: u64,
    pub before: u64,
    pub after: u64,
    pub activation: u64,
}

// Exact admission anchor and governance-issued intermediate deployment.
// Existing Evidence retains the true immediate predecessor hash and time.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Link {
    pub initial_hash: [u8; 32],
    pub initial_at: u64,
    pub initial_version: u64,
    pub prior_version: u64,
    pub prior_by: Principal,
}

// One extra authenticated intermediate between admission and the prior
// pin. No change to Link or Evidence, both of which already have receipts.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Hop {
    pub hash: [u8; 32],
    pub at: u64,
    pub version: u64,
    pub by: Principal,
}

// This temporary observation is never deserialized or stored. The durable
// actions each carry an exact fixed number of intermediates.
pub(crate) type Trail = Option<(Link, Vec<Hop>)>;

// Only a reviewed contiguous route can extend an admission anchor.
// Return the exact predecessor of the older of two consecutive images.
pub(crate) fn anchor(from: [u8; 32], to: [u8; 32]) -> Option<[u8; 32]> {
    use crate::observation::{
        CANDIDATE9, CANDIDATE10, CANDIDATE11, CANDIDATE12, CANDIDATE13, CANDIDATE14, CANDIDATE15,
        UPGRADE910, UPGRADE911, UPGRADE1011, UPGRADE1112, UPGRADE1213, UPGRADE91112, UPGRADE101112,
        UPGRADE111213, UPGRADE121314, UPGRADE9111213, UPGRADE10111213, UPGRADE11121314,
        UPGRADE911121314, UPGRADE1011121314,
    };
    match (from, to) {
        (CANDIDATE14, CANDIDATE15) => Some(CANDIDATE13),
        (UPGRADE910, UPGRADE911) => Some(CANDIDATE9),
        (UPGRADE1011, UPGRADE101112) => Some(CANDIDATE10),
        (UPGRADE911, UPGRADE91112) => Some(UPGRADE910),
        (UPGRADE1112, UPGRADE111213) => Some(CANDIDATE11),
        (UPGRADE101112, UPGRADE10111213) => Some(UPGRADE1011),
        (UPGRADE91112, UPGRADE9111213) => Some(UPGRADE911),
        (UPGRADE1213, UPGRADE121314) => Some(CANDIDATE12),
        (UPGRADE111213, UPGRADE11121314) => Some(UPGRADE1112),
        (UPGRADE10111213, UPGRADE1011121314) => Some(UPGRADE101112),
        (UPGRADE9111213, UPGRADE911121314) => Some(UPGRADE91112),
        _ => None,
    }
}

impl Data {
    fn check_upgrade(&self, a: Authority, r: RequestPin) -> Verdict<(Principal, u64)> {
        if !self.governor(a) {
            return Err(UNAUTHORIZED);
        }
        if r.creation == 0 || !valid(r.pool) || r.from == [0; 32] || r.from == r.to {
            return Err(INVALID);
        }
        if r.revision != self.changes {
            return Err(CONFLICT);
        }
        if self.changes >= EDITS || self.locked(r.creation) {
            return Err(BUSY);
        }
        // A release approval never enrolls a new history decoder.
        if self.hash != r.to || !crate::observation::upgrade_target(r.from, r.to) {
            return Err(DISABLED);
        }
        let p = self.by_creation(r.creation).ok_or(MISSING)?;
        let row = self.item(r.creation).ok_or(MISSING)?;
        if p.phase != ACTIVE
            || p.hash != r.from
            || p.id != r.pool
            || row.req.kind != CREATE
            || row.state != DONE
            || row.creation != r.creation
            || row.pool != p.id
            || row.owner != p.creator
        {
            return Err(CONFLICT);
        }
        Ok((self.governance, row.timestamp))
    }

    // Current release policy is narrower than the historical journal.
    // Previously unknown hashes could enter a candidate8 or candidate9
    // rotation. Preserve those saved records but require an exact pair for
    // every new admission, including older pool versions.
    pub(super) fn check_live_upgrade(
        &self,
        a: Authority,
        r: RequestPin,
    ) -> Verdict<(Principal, u64)> {
        let facts = self.check_upgrade(a, r)?;
        if !crate::observation::live_pair(r.from, r.to) {
            return Err(DISABLED);
        }
        Ok(facts)
    }

    pub(super) fn record_upgrade(
        &self,
        a: Authority,
        r: RequestPin,
        e: Evidence,
        link: Option<(Link, &[Hop])>,
    ) -> Verdict<(usize, [u8; 32])> {
        let (governance, admitted) = self.check_upgrade(a, r)?;
        self.verify(r.pool, e.checked)?;
        let ordered = match link {
            None => e.prior_at < admitted,
            Some((l, hops)) => {
                // Check the whole decreasing chain again when replaying. An
                // isolated pair check would allow a missing or crossed hop.
                let (mut prev, mut next) = (r.from, r.to);
                let (mut at, mut version) = (e.prior_at, l.prior_version);
                for step in hops {
                    if anchor(prev, next) != Some(step.hash)
                        || step.by != governance
                        || !(admitted < step.at && step.at < at)
                        || !(l.initial_version < step.version && step.version < version)
                    {
                        return Err(CONFLICT);
                    }
                    (prev, next) = (step.hash, prev);
                    (at, version) = (step.at, step.version);
                }
                anchor(prev, next) == Some(l.initial_hash)
                    && l.prior_by == governance
                    && l.initial_at < admitted
                    && admitted < e.prior_at
                    && e.prior_at < e.upgraded_at
                    && l.initial_version > 0
                    && l.initial_version < l.prior_version
                    && l.prior_version < e.deployed_version
            }
        };
        if !ordered
            || e.prior_hash != r.from
            || e.upgraded_by != governance
            || admitted >= e.upgraded_at
            || e.deployed_version == 0
            || e.deployed_version > e.before
            || e.before.checked_add(1) != Some(e.after)
            || e.activation != r.creation
        {
            return Err(CONFLICT);
        }
        let index = self
            .pools
            .iter()
            .position(|p| p.creation == r.creation)
            .ok_or(MISSING)?;
        Ok((index, r.to))
    }
}

impl<A: Access> View<'_, A> {
    pub fn check_upgrade(&self, a: Authority, r: RequestPin) -> Result<Verdict<(Principal, u64)>> {
        Ok(self.memory.read()?.check_live_upgrade(a, r))
    }
}

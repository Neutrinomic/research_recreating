//! Proposed versions are per target and the policy revision is local.
//! Validation conveys no authority. A batch can only dispatch its own
//! next step, using the originally authenticated caller and fresh status.
use super::*;

pub const ACCESS: u8 = 1;
pub const MODE: u8 = 2;
pub const ORDERS: u8 = 3;
pub const RETIRE: u8 = 4;
pub const WAITING: u8 = 1;
pub const SENT: u8 = 2;
pub const APPLIED: u8 = 3;
pub const REFUSED_STEP: u8 = 4;
pub const SKIPPED: u8 = 5;

impl Roles {
    pub fn new(admins: &[Principal], validators: &[Principal]) -> Verdict<Self> {
        if admins.len() > 8 || validators.len() > 8 {
            return Err(INVALID);
        }
        let mut r = Self::default();
        for group in [admins, validators] {
            for (i, p) in group.iter().enumerate() {
                if !valid(*p) || group[..i].contains(p) {
                    return Err(INVALID);
                }
            }
        }
        if admins.iter().any(|a| validators.contains(a)) {
            return Err(INVALID);
        }
        r.admins[..admins.len()].copy_from_slice(admins);
        r.validators[..validators.len()].copy_from_slice(validators);
        Ok(r)
    }
}

impl Proposal {
    pub fn new(
        id: u64,
        stamp: u16,
        op: u8,
        value: u8,
        subject: Principal,
        targets: &[u64],
        versions: &[u64],
    ) -> Verdict<Self> {
        if id == 0
            || targets.is_empty()
            || targets.len() > 8
            || versions.len() != targets.len()
            || versions.contains(&0)
        {
            return Err(INVALID);
        }
        let valid_args = match op {
            ACCESS => valid(subject) && matches!(value, 0 | 3),
            MODE => subject == Principal::anonymous() && value <= 2,
            ORDERS => subject == Principal::anonymous() && value <= 1,
            RETIRE => subject == Principal::anonymous() && value == 0,
            _ => false,
        };
        if !valid_args
            || targets
                .iter()
                .enumerate()
                .any(|(i, id)| *id == 0 || targets[..i].contains(id))
        {
            return Err(INVALID);
        }
        let mut p = Self {
            id,
            stamp,
            op,
            value,
            subject,
            n: targets.len() as u8,
            ..Self::default()
        };
        p.targets[..targets.len()].copy_from_slice(targets);
        p.versions[..targets.len()].copy_from_slice(versions);
        Ok(p)
    }
    pub fn indices(self) -> std::ops::Range<usize> {
        0..self.n as usize
    }
}

impl Controls {
    pub(super) fn governor(&self, a: Authority) -> bool {
        self.changes > 0 && valid(a.caller) && (a.controller || a.caller == self.governance)
    }
    fn may_review(&self, a: Authority) -> bool {
        self.governor(a)
            || (valid(a.caller)
                && (self.roles.admins.contains(&a.caller)
                    || self.roles.validators.contains(&a.caller)))
    }
    pub(super) fn validate_staff(&self, r: Roles) -> Verdict<()> {
        let n = r.admins.iter().take_while(|p| valid(**p)).count();
        let m = r.validators.iter().take_while(|p| valid(**p)).count();
        if Roles::new(&r.admins[..n], &r.validators[..m])? != r {
            return Err(INVALID);
        }

        if self.changes == 0 {
            return Err(DISABLED);
        }
        if r.admins
            .iter()
            .chain(&r.validators)
            .any(|p| valid(*p) && [self.governance, self.ledger, self.operator].contains(p))
        {
            return Err(INVALID);
        }
        Ok(())
    }
    // Current admission is stricter than the journal's historical rule.
    // The registry invokes set_mode as a pool controller, so delegating even
    // mode 0 or 1 could lift a controller's freeze.
    pub(super) fn live_permission(&self, a: Authority, p: Proposal) -> Verdict<()> {
        if p.op == MODE && !self.governor(a) {
            return Err(UNAUTHORIZED);
        }
        self.batch_permission(a, p, false)
    }
    // Preserve accepted BatchStart, BatchSend and BatchObserved records from
    // earlier releases. Replaying a record never sends a new pool call.
    fn batch_permission(&self, a: Authority, p: Proposal, review: bool) -> Verdict<()> {
        let delegated = (p.op == ORDERS || (p.op == MODE && p.value < 2))
            && self.roles.admins.contains(&a.caller);
        if !valid(a.caller)
            || !(self.governor(a)
                || delegated
                || (review && self.roles.validators.contains(&a.caller)))
        {
            return Err(UNAUTHORIZED);
        }
        if p.op == ACCESS && [self.governance, self.ledger].contains(&p.subject) {
            return Err(INVALID);
        }
        Ok(())
    }
    pub(super) fn locked(&self, creation: u64) -> bool {
        self.batches.iter().any(|b| {
            b.plan
                .indices()
                .any(|i| b.plan.targets[i] == creation && matches!(b.states[i], WAITING | SENT))
        })
    }
    fn batch_index(&self, id: u64) -> Verdict<usize> {
        self.batches
            .iter()
            .position(|b| b.plan.id == id && id != 0)
            .ok_or(MISSING)
    }
    pub(super) fn proposal(&self, a: Authority, p: Proposal, review: bool) -> Verdict<()> {
        if p.n > 8
            || Proposal::new(
                p.id,
                p.stamp,
                p.op,
                p.value,
                p.subject,
                &p.targets[p.indices()],
                &p.versions[p.indices()],
            )? != p
        {
            return Err(INVALID);
        }
        self.batch_permission(a, p, review)?;
        if let Ok(i) = self.batch_index(p.id) {
            let b = self.batches[i];
            return Err(if b.caller == a.caller && b.plan == p {
                REPLAY
            } else {
                CONFLICT
            });
        }
        if p.stamp != self.changes {
            return Err(CONFLICT);
        }
        let pos = self
            .batches
            .iter()
            .position(|b| b.plan.id == 0)
            .ok_or(BUSY)?;
        if p.id != 1 + pos as u64 {
            return Err(CONFLICT);
        }
        for i in p.indices() {
            let pool = self.by_creation(p.targets[i]).ok_or(MISSING)?;
            if pool.phase != ACTIVE || self.locked(pool.creation) {
                return Err(BUSY);
            }
            if p.op == ACCESS && pool.id == p.subject {
                return Err(INVALID);
            }
        }
        Ok(())
    }
    pub(super) fn start_batch(&mut self, a: Authority, p: Proposal) -> Verdict<()> {
        self.proposal(a, p, false)?;
        let mut b = Batch {
            caller: a.caller,
            plan: p,
            ..Batch::default()
        };
        b.states[p.indices()].fill(WAITING);
        self.batches[(p.id - 1) as usize] = b;
        Ok(())
    }
    pub(super) fn batch_send(
        &mut self,
        a: Authority,
        id: u64,
        index: u8,
        c: Checked,
        version: u64,
        floor: u64,
    ) -> Verdict<()> {
        let pos = self.batch_index(id)?;
        let b = self.batches[pos];
        let p = b.plan;
        let i = index as usize;
        self.batch_permission(a, p, false)?;
        if a.caller != b.caller {
            return Err(UNAUTHORIZED);
        }
        if i >= p.n as usize
            || p.stamp != self.changes
            || b.states[i] != WAITING
            || b.states[..i].iter().any(|x| *x != APPLIED)
            || p.versions[i].checked_add(u64::from(floor != 0)) != Some(version)
        {
            return Err(CONFLICT);
        }
        let pool = self
            .pools
            .iter_mut()
            .find(|q| q.creation == p.targets[i] && q.phase == ACTIVE)
            .ok_or(MISSING)?;
        if pool.id != c.id
            || pool.hash != c.hash
            || self.governance != c.governance
            || c.hash == [0; 32]
        {
            return Err(DISABLED);
        }
        if p.op == RETIRE {
            pool.phase = RETIRING
        }
        // The current dispatcher captures a cursor on all reviewed images.
        // Sends predating support for a candidate had no cursor. Keep those
        // replayable as direct-only, never eligible for observed settlement.
        let visible = crate::observation::supports(c.hash) && p.op != RETIRE;
        let legacy_direct = matches!(
            c.hash,
            crate::observation::CANDIDATE8
                | crate::observation::CANDIDATE9
                | crate::observation::UPGRADE89
                | crate::observation::CANDIDATE10
                | crate::observation::UPGRADE910
                | crate::observation::CANDIDATE11
                | crate::observation::UPGRADE1011
                | crate::observation::UPGRADE911
                | crate::observation::CANDIDATE12
                | crate::observation::UPGRADE1112
                | crate::observation::UPGRADE101112
                | crate::observation::UPGRADE91112
                | crate::observation::CANDIDATE13
                | crate::observation::UPGRADE1213
                | crate::observation::UPGRADE111213
                | crate::observation::UPGRADE10111213
                | crate::observation::UPGRADE9111213
                | crate::observation::CANDIDATE14
                | crate::observation::CANDIDATE15
                | crate::observation::UPGRADE121314
                | crate::observation::UPGRADE11121314
                | crate::observation::UPGRADE1011121314
                | crate::observation::UPGRADE911121314
        ) && floor == 0;
        if (!legacy_direct && visible != (floor > 0)) || floor >= 4_000_000 {
            return Err(CONFLICT);
        }
        self.batches[pos].floor[i] = floor;
        self.batches[pos].states[i] = SENT;
        Ok(())
    }
    pub(super) fn batch_observed(
        &mut self,
        a: Authority,
        id: u64,
        step: u8,
        c: Checked,
        index: u64,
        digest: [u8; 32],
    ) -> Verdict<()> {
        let pos = self.batch_index(id)?;
        let b = self.batches[pos];
        let i = step as usize;
        if !self.governor(a) {
            if a.caller != b.caller || b.plan.stamp != self.changes {
                return Err(UNAUTHORIZED);
            }
            self.batch_permission(a, b.plan, false)?;
        }
        if i >= b.plan.n as usize
            || b.states[i] != SENT
            || b.floor[i] == 0
            || index < b.floor[i]
            || index >= 4_000_000
            || b.plan.op == RETIRE
            || digest == [0; 32]
        {
            return Err(CONFLICT);
        }
        let pool = self.by_creation(b.plan.targets[i]).ok_or(MISSING)?;
        if pool.phase != ACTIVE
            || pool.id != c.id
            || pool.hash != c.hash
            || !crate::observation::supports(c.hash)
            || c.governance != self.governance
        {
            return Err(DISABLED);
        }
        self.batches[pos].observed[i] = index;
        self.batch_reply(id, step, true)
    }
    pub(super) fn batch_skip(&mut self, id: u64) -> Verdict<()> {
        let pos = self.batch_index(id)?;
        let b = &mut self.batches[pos];
        if !b.states.contains(&WAITING) {
            return Err(CONFLICT);
        }
        for s in &mut b.states {
            if *s == WAITING {
                *s = SKIPPED
            }
        }
        Ok(())
    }
    pub(super) fn batch_reply(&mut self, id: u64, index: u8, accepted: bool) -> Verdict<()> {
        let pos = self.batch_index(id)?;
        let b = &mut self.batches[pos];
        let i = index as usize;
        if i >= b.plan.n as usize || b.states[i] != SENT {
            return Err(CONFLICT);
        }
        if b.plan.op == RETIRE {
            let pool = self
                .pools
                .iter_mut()
                .find(|p| p.creation == b.plan.targets[i] && p.phase == RETIRING)
                .ok_or(MISSING)?;
            pool.phase = if accepted { RETIRED } else { ACTIVE };
        }
        b.states[i] = if accepted { APPLIED } else { REFUSED_STEP };
        Ok(())
    }
    pub(super) fn recovered_retirement(&mut self, creation: u64) {
        for b in self.batches.iter_mut().filter(|b| b.plan.op == RETIRE) {
            for i in b.plan.indices() {
                if b.plan.targets[i] == creation && b.states[i] == SENT {
                    b.states[i] = APPLIED
                }
            }
        }
    }
}

impl<A: Access> View<'_, A> {
    pub fn role_list(&self, a: Authority) -> Result<Option<Roles>> {
        let d = self.memory.read()?;
        Ok(d.may_review(a).then_some(d.roles))
    }
    pub fn validate_staff(&self, a: Authority, r: Roles) -> Result<Verdict<()>> {
        let d = self.memory.read()?;
        Ok(
            if d.governor(a) || (valid(a.caller) && d.roles.validators.contains(&a.caller)) {
                d.validate_staff(r)
            } else {
                Err(UNAUTHORIZED)
            },
        )
    }
    pub fn validate_plan(&self, a: Authority, p: Proposal, review: bool) -> Result<Verdict<()>> {
        let d = self.memory.read()?;
        if !review && let Err(code) = d.live_permission(a, p) {
            return Ok(Err(code));
        }
        Ok(d.proposal(a, p, review))
    }
    pub fn authorize_send(&self, a: Authority, p: Proposal) -> Result<Verdict<()>> {
        Ok(self.memory.read()?.live_permission(a, p))
    }
    pub fn batch(&self, a: Authority, id: u64) -> Result<Option<Batch>> {
        let d = self.memory.read()?;
        Ok(if d.may_review(a) {
            d.batch_index(id).ok().map(|i| d.batches[i])
        } else {
            None
        })
    }
}

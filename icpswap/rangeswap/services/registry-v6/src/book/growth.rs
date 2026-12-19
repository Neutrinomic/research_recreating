//! Enlarge ordinary throughput while retaining a separate withdrawal and
//! entitlement tail. Historical V1 requests keep their old admission rules.
use super::*;

impl Data {
    pub(super) fn attempts(&self, owner: Principal) -> u8 {
        let s = self.summary(owner);
        u64::from(EXIT_TRIES - s.exits).min((u64::MAX - s.high).saturating_sub(u64::from(s.rights)))
            as u8
    }

    pub(super) fn terminal(&self, owner: Principal) -> bool {
        let s = self.summary(owner);
        self.count as usize >= GENERAL
            || s.exits > 0
            || u64::MAX - s.high <= u64::from(s.rights) + u64::from(EXIT_TRIES)
    }

    pub(super) fn precheck(
        &self,
        owner: Principal,
        req: Request,
        now: u64,
    ) -> Verdict<(usize, Account, usize)> {
        self.check_for(owner, req, now, false)
    }

    pub(super) fn check_for(
        &self,
        owner: Principal,
        req: Request,
        now: u64,
        legacy: bool,
    ) -> Verdict<(usize, Account, usize)> {
        if !valid(owner) || req.id == 0 || self.changes == 0 {
            return Err(INVALID);
        }
        if let Some(row) = self.request(owner, req.id) {
            return Err(if row.req == req { REPLAY } else { CONFLICT });
        }
        let idx = self.account_slot(owner);
        if idx >= if legacy { memory::v1::USERS } else { USERS } {
            return Err(BUSY);
        }
        let mut user = self.users.get(idx).copied().unwrap_or_default();
        let s = self.summary(owner);
        if user.high == 0 {
            user.high = s.high;
        }
        if req.id <= user.high {
            return Err(CONFLICT);
        }
        let n = self.count as usize;
        let (limit, tail, tries) = if legacy {
            (memory::v1::CAP, n >= memory::v1::GENERAL, 2)
        } else {
            (CAP, self.terminal(owner), EXIT_TRIES)
        };
        if n >= limit || (tail && !matches!(req.kind, RETURN | WITHDRAW)) {
            return Err(BUSY);
        }
        let room = if legacy {
            (limit - 1 - n) as u64
        } else {
            let still_owed = u64::from(s.rights)
                + u64::from(req.kind == ISSUE)
                + u64::from(self.attempts(owner));
            still_owed.saturating_sub(u64::from(
                req.kind == RETURN || (tail && req.kind == WITHDRAW),
            ))
        };
        if req.id > u64::MAX - room || req.expires <= now || req.expires - now > 3_600_000_000_000 {
            return Err(INVALID);
        }
        if tail
            && req.kind == WITHDRAW
            && (user.free != req.amount || s.pending != 0 || s.rights != 0 || s.exits >= tries)
        {
            return Err(BUSY);
        }
        if matches!(req.kind, STAGE | PULL | WITHDRAW)
            && (req.fee != self.fee
                || req.amount == 0
                || (req.kind != PULL && req.amount <= self.fee)
                || (req.kind != WITHDRAW && req.amount > 1_000_000_000_000))
        {
            return Err(INVALID);
        }
        if matches!(req.kind, STAGE | PULL) && s.funding {
            return Err(BUSY);
        }
        Ok((idx, user, n))
    }
}

#[cdk_rsx::dto]
pub struct GrowthCapacity {
    pub row_limit: u32,
    pub ordinary_limit: u32,
    pub owner_limit: u32,
    pub pool_limit: u32,
    pub rights_limit: u32,
    pub exit_limit: u32,
    pub records: u64,
    pub owners: u32,
    pub rights: u32,
    pub ordinary_remaining: u32,
    pub exit_attempts: u8,
}

#[cdk_rsx::query]
fn growth_capacity() -> GrowthCapacity {
    let owner = cdk_rsx::api::msg_caller();
    crate::root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        let records = app
            .history()
            .stats(0)?
            .expect("registry journal")
            .next_index;
        let room = if d.terminal(owner) || d.account_slot(owner) >= USERS {
            0
        } else {
            (GENERAL as u32) - u32::from(d.count)
        };
        Ok(GrowthCapacity {
            row_limit: CAP as u32,
            ordinary_limit: GENERAL as u32,
            owner_limit: USERS as u32,
            pool_limit: POOLS as u32,
            rights_limit: MAX_RIGHTS as u32,
            exit_limit: u32::from(EXIT_TRIES),
            records,
            owners: d.owners.len() as u32,
            rights: d.rights.len() as u32,
            ordinary_remaining: room,
            exit_attempts: d.attempts(owner),
        })
    })
}

// A single owner-scoped query replaces scanning thousands of private
// receipts. The creation helper rechecks its height when signing.
#[cdk_rsx::dto]
pub struct GrowthReview {
    pub funding: bool,
    pub pending: u32,
    pub rights: u32,
    pub matching: bool,
    pub high: u64,
    pub records: u64,
    pub admissions: u32,
}
#[cdk_rsx::query]
fn growth_review(a: Principal, b: Principal, tier: u32) -> Option<GrowthReview> {
    let owner = cdk_rsx::api::msg_caller();
    if !valid(owner) {
        return None;
    }
    let pair = canonical(a, b, tier)?;
    crate::root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        let s = d.summary(owner);
        Ok(Some(GrowthReview {
            funding: s.funding,
            pending: u32::from(s.pending),
            rights: u32::from(s.rights),
            matching: d.linked_right(owner, pair),
            high: s.high,
            records: app
                .history()
                .stats(0)?
                .expect("registry journal")
                .next_index,
            admissions: u32::from(d.count),
        }))
    })
}

//! Last-resort owner withdrawal after definitive ordinary refusals.
//! The private append-only sequence never consumes a regular wallet slot.
use super::*;

pub const COOLDOWN: u8 = 11;
pub const LIMIT: u8 = 12;
const SECOND: u64 = 1_000_000_000;
pub(super) const LIFETIME: u64 = 300 * SECOND;

#[cdk_rsx::dto]
pub struct ExitStatus {
    pub owner: Principal,
    pub ledger: Principal,
    pub fee: u64,
    pub revision: u16,
    pub available: u64,
    pub high: u64,
    pub pending: u32,
    pub rights: u32,
    pub remaining: u8,
    pub next_sequence: u32,
    pub protected: u32,
    pub shared: u32,
    pub allowance: u32,
    pub anchor: u64,
    pub retry_after: u64,
    pub now: u64,
    pub code: u8,
}

impl ExitRow {
    pub fn transfer(self, pool: Principal) -> ledger::Transfer {
        let q = self.terms;
        let mut memo = [0; 24];
        memo[..8].copy_from_slice(b"rsxext01");
        memo[8..16].copy_from_slice(&self.ordinal.to_be_bytes());
        memo[16..].copy_from_slice(&u64::from(q.sequence).to_be_bytes());
        ledger::Transfer {
            ledger: q.ledger,
            pool,
            owner: q.owner,
            kind: 2,
            subaccount: None,
            amount: q.gross - q.fee,
            fee: q.fee,
            memo,
            created_at: self.created,
        }
    }
}

impl Data {
    // Includes supplemental reservations so an intervening recovery
    // invalidates a treasury balance probe even after its callback.
    pub(super) fn stamp(&self) -> u16 {
        self.count
            .checked_add(self.exits.len() as u16)
            .expect("bounded admissions")
    }
    pub(super) fn exit_row(&self, owner: Principal, seq: u32) -> Option<ExitRow> {
        self.exits.get(&(owner, seq)).copied()
    }
    pub(super) fn exit_status(&self, owner: Principal, now: u64) -> Option<ExitStatus> {
        let s = self.summary(owner);
        if !valid(owner) || !s.funded {
            return None;
        }
        let available = self.users[self.account(owner)?].free;
        let ordinary = self.request(owner, s.high)?;
        let last = self.latest.get(&owner).copied().unwrap_or(0);
        let protected = PROTECTED.saturating_sub(last);
        let shared = SHARED - self.shared_used;
        let remaining = self.attempts(owner);
        let prior = self.exit_row(owner, last);
        let anchor = prior.map_or(ordinary.timestamp, |row| row.resolved);
        let delay = if last == 0 {
            60
        } else if protected > 0 {
            900
        } else {
            86400
        };
        let retry_after = anchor.saturating_add(delay * SECOND);
        let code = if self.changes == 0 || !valid(self.ledger) {
            DISABLED
        } else if s.pending != 0
            || s.rights != 0
            || s.funding
            || s.exits == 0
            || remaining != 0
            || !self.terminal(owner)
            || ordinary.req.kind != WITHDRAW
            || ordinary.state != REFUSED
            || ordinary.req.amount != available
            || last != 0 && !prior.is_some_and(|p| p.state == REFUSED && p.terms.gross == available)
        {
            BUSY
        } else if available <= self.fee {
            INSUFFICIENT
        } else if protected + shared == 0 {
            LIMIT
        } else if now < retry_after {
            COOLDOWN
        } else {
            0
        };
        Some(ExitStatus {
            owner,
            ledger: self.ledger,
            fee: self.fee,
            revision: self.changes,
            available,
            high: s.high,
            pending: u32::from(s.pending),
            rights: u32::from(s.rights),
            remaining,
            next_sequence: last + 1,
            protected,
            shared,
            allowance: protected + shared,
            anchor,
            retry_after,
            now,
            code,
        })
    }

    pub(super) fn start_exit(&self, caller: Principal, q: ExitTerms, now: u64) -> Verdict<ExitRow> {
        if q.owner != caller || !valid(caller) {
            return Err(UNAUTHORIZED);
        }
        if let Some(old) = self.exit_row(caller, q.sequence) {
            return Err(if old.terms == q { REPLAY } else { CONFLICT });
        }
        let status = self.exit_status(caller, now).ok_or(MISSING)?;
        if status.code != 0 {
            return Err(status.code);
        }
        if q.sequence != status.next_sequence
            || q.revision != status.revision
            || q.anchor != status.anchor
        {
            return Err(CONFLICT);
        }
        if q.ledger != self.ledger
            || q.fee != self.fee
            || q.gross != status.available
            || q.expires <= now
            || q.expires - now > LIFETIME
        {
            return Err(INVALID);
        }
        if self.exits.len() >= EXTRA {
            return Err(LIMIT);
        }
        Ok(ExitRow {
            terms: q,
            ordinal: self.exits.len() as u64 + 1,
            created: now,
            resolved: 0,
            state: PENDING,
            block: 0,
        })
    }

    pub(super) fn finish_exit(
        &self,
        owner: Principal,
        seq: u32,
        accepted: bool,
        block: u64,
        now: u64,
    ) -> Verdict<ExitRow> {
        let row = self.exit_row(owner, seq).ok_or(MISSING)?;
        if row.state != PENDING || self.latest.get(&owner) != Some(&seq) {
            return Err(USED);
        }
        if now < row.created || (!accepted && block != 0) || (accepted && self.block_seen(block)) {
            return Err(CONFLICT);
        }
        Ok(ExitRow {
            state: if accepted { DONE } else { REFUSED },
            resolved: now,
            block,
            ..row
        })
    }

    pub(super) fn apply_exit(&mut self, row: ExitRow) {
        let q = row.terms;
        let owner = q.owner;
        let slot = self.account(owner).expect("funded owner");
        let mut user = self.users[slot];
        let mut s = self.summary(owner);
        let previous = self.exits.insert((owner, q.sequence), row);
        if row.state == PENDING {
            assert!(previous.is_none());
            assert_eq!(
                self.latest.insert(owner, q.sequence).unwrap_or(0) + 1,
                q.sequence
            );
            if q.sequence > PROTECTED {
                self.shared_used += 1;
            }
            assert_eq!((user.free, s.pending), (q.gross, 0));
            user.free = 0;
            s.pending = 1;
            self.transfers += 1;
        } else {
            let prev = previous.expect("existing reservation");
            assert_eq!((prev.state, prev.terms), (PENDING, q));
            assert_eq!((user.free, s.pending), (0, 1));
            self.transfers -= 1;
            s.pending = 0;
            if row.state == DONE {
                assert!(self.receipts.insert(row.block));
            } else {
                assert_eq!(row.state, REFUSED);
                user.free = q.gross;
            }
        }
        self.stats.insert(owner, s);
        self.save_user(slot, user);
    }
}

impl<A: Access> View<'_, A> {
    pub fn stamp(&self) -> Result<u16> {
        Ok(self.memory.read()?.stamp())
    }
    pub fn exit_status(&self, owner: Principal, now: u64) -> Result<Option<ExitStatus>> {
        Ok(self.memory.read()?.exit_status(owner, now))
    }
    pub fn exit_row(&self, owner: Principal, seq: u32) -> Result<Option<ExitRow>> {
        Ok(self.memory.read()?.exit_row(owner, seq))
    }
    pub fn check_exit(
        &self,
        caller: Principal,
        q: ExitTerms,
        now: u64,
    ) -> Result<Verdict<ExitRow>> {
        Ok(self.memory.read()?.start_exit(caller, q, now))
    }
}

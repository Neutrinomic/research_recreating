//! Only a consumed right creates revenue. Unexplained deposits, refundable
//! rights, pending transfers and credits never become distributable income.
use super::*;

#[derive(Clone, Copy, Debug, Default)]
pub struct Totals {
    pub free: u64,
    pub rights: u64,
    pub earned: u64,
    pub paid: u64,
    pub pending: bool,
    pub stamp: u16,
}
impl Spend {
    pub fn transfer(self, pool: Principal, ledger: Principal) -> ledger::Transfer {
        let mut memo = [0; 24];
        memo[..8].copy_from_slice(b"rsxtre01");
        memo[8..16].copy_from_slice(&self.id.to_be_bytes());
        memo[16..].copy_from_slice(&self.time.to_be_bytes());
        ledger::Transfer {
            ledger,
            pool,
            owner: self.recipient,
            kind: 2,
            subaccount: None,
            amount: self.gross - self.fee,
            fee: self.fee,
            memo,
            created_at: self.time,
        }
    }
}
impl Data {
    pub(super) fn totals(&self) -> Verdict<Totals> {
        let mut t = Totals {
            stamp: self.stamp(),
            ..Totals::default()
        };
        t.free = self.free;
        t.rights = self.escrow;
        t.earned = self.earned;
        t.pending = self.transfers != 0;
        for s in &self.spends {
            if s.state == PENDING {
                t.pending = true
            }
            if s.state == DONE {
                t.paid = t.paid.checked_add(s.gross).ok_or(INVALID)?
            }
        }
        Ok(t)
    }
    pub(super) fn block_seen(&self, block: u64) -> bool {
        self.receipts.contains(&block)
            || self
                .spends
                .iter()
                .any(|s| s.state == DONE && s.block == block)
    }
    fn check_spend(&self, caller: Principal, s: Spend, physical: bool) -> Verdict<usize> {
        if !valid(caller) || caller != self.governance {
            return Err(UNAUTHORIZED);
        }
        if let Some(old) = self.spends.iter().find(|row| s.id != 0 && row.id == s.id) {
            return Err(
                if (old.recipient, old.gross, old.fee) == (s.recipient, s.gross, s.fee) {
                    REPLAY
                } else {
                    CONFLICT
                },
            );
        }
        if s.id == 0
            || !valid(s.recipient)
            || s.recipient == self.ledger
            || s.gross <= s.fee
            || s.fee != self.fee
        {
            return Err(INVALID);
        }
        let i = self.spends.iter().position(|row| row.id == 0).ok_or(BUSY)?;
        if s.id != i as u64 + 1 || s.stamp != self.stamp() {
            return Err(CONFLICT);
        }
        let t = self.totals()?;
        if t.pending {
            return Err(BUSY);
        }
        if t.earned.checked_sub(t.paid).ok_or(INVALID)? < s.gross {
            return Err(INSUFFICIENT);
        }
        if physical
            && s.balance.checked_sub(s.gross).ok_or(INSUFFICIENT)?
                < t.free.checked_add(t.rights).ok_or(INVALID)?
        {
            return Err(INSUFFICIENT);
        }
        Ok(i)
    }
    pub(super) fn spend(&self, caller: Principal, s: Spend) -> Verdict<Change> {
        let i = self.check_spend(caller, s, true)?;
        Ok(Change::Spend(
            i,
            Spend {
                state: PENDING,
                block: 0,
                ..s
            },
        ))
    }
    pub(super) fn settle_spend(&self, id: u64, accepted: bool, block: u64) -> Verdict<Change> {
        if accepted && self.block_seen(block) {
            return Err(CONFLICT);
        }
        let i = self
            .spends
            .iter()
            .position(|s| s.id == id && s.state == PENDING)
            .ok_or(MISSING)?;
        let mut s = self.spends[i];
        s.state = if accepted { DONE } else { REFUSED };
        s.block = block;
        Ok(Change::Spend(i, s))
    }
}

impl<A: Access> View<'_, A> {
    pub fn totals(&self, caller: Principal) -> Result<Verdict<Totals>> {
        let d = self.memory.read()?;
        Ok(if valid(caller) && caller == d.governance {
            d.totals()
        } else {
            Err(UNAUTHORIZED)
        })
    }
    pub fn check_spend(
        &self,
        caller: Principal,
        s: Spend,
        physical: bool,
    ) -> Result<Verdict<usize>> {
        Ok(self.memory.read()?.check_spend(caller, s, physical))
    }
    pub fn spent(&self, caller: Principal, id: u64) -> Result<Option<Spend>> {
        let d = self.memory.read()?;
        Ok(d.spends
            .iter()
            .find(|s| caller == d.governance && valid(caller) && s.id == id && id != 0)
            .copied())
    }
    pub fn accounts(&self, caller: Principal) -> Result<Vec<Account>> {
        let d = self.memory.read()?;
        Ok(d.users
            .iter()
            .filter(|u| valid(caller) && caller == d.governance && u.high != 0)
            .copied()
            .collect())
    }
    pub fn filtered(
        &self,
        caller: Principal,
        owner: Principal,
        kind: u8,
        after: u64,
        limit: u8,
    ) -> Result<Vec<Row>> {
        let d = self.memory.read()?;
        if !valid(caller) || (caller != owner && caller != d.governance) {
            return Ok(vec![]);
        }
        use std::ops::Bound::{Excluded, Included};
        Ok(d.filtered
            .range((
                Excluded((owner, kind, after)),
                Included((owner, kind, u64::MAX)),
            ))
            .take(limit.min(32) as usize)
            .map(|&(_, _, ticket)| {
                let mut row = d.item(ticket).expect("retained receipt");
                if kind == CREATE {
                    let issue = d.item(row.req.link).expect("retained issuance");
                    row.req.amount = issue.req.amount;
                    row.req.pair = issue.req.pair;
                }
                row
            })
            .collect())
    }
}

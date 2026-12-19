//! Optional admission preconditions for the existing route-5 withdrawal.
//! The caller signs the destination implicitly. There is no custom subaccount.
use super::*;

#[cdk_rsx::dto]
pub struct GuardedWithdrawal {
    pub id: u64,
    pub zero_for_one: bool,
    pub ledger: Principal,
    pub amount: u64,
    pub fee0: u64,
    pub fee1: u64,
    pub expires: u64,
    /// 0 = prefix, 1 = continued ordinary, 2 = protected.
    pub storage_mode: u8,
    pub attempts: u8,
    pub available: u64,
    pub reserved: u64,
    pub pending: u16,
    pub epoch: u64,
}

impl GuardedWithdrawal {
    pub(crate) fn intent(&self) -> crate::Intent {
        crate::Intent {
            route: WITHDRAW,
            id: self.id,
            zero_for_one: self.zero_for_one,
            amount: self.amount,
            minimum: 0,
            partial: false,
            fee0: self.fee0,
            fee1: self.fee1,
            expires: self.expires,
            subaccount: vec![],
        }
    }

    pub(crate) fn terms(&self) -> Terms {
        Terms {
            route: WITHDRAW,
            id: self.id,
            zero_for_one: self.zero_for_one,
            amount: self.amount,
            fees: [self.fee0, self.fee1],
            expires: self.expires,
            ..Default::default()
        }
    }

    pub(crate) fn valid_preview(&self) -> bool {
        self.storage_mode <= 2
            && self.epoch != 0
            && (1..=EXIT_TRIES).contains(&self.attempts)
            && self.amount <= self.available
            && (self.storage_mode != 2 || self.amount == self.available)
            && (self.storage_mode == 2 || self.attempts == EXIT_TRIES)
            && (self.attempts != 1 || (self.reserved == 0 && self.pending == 0))
    }

    // Only a new admission needs the preconditions. For existing owner IDs
    // the original book checks full Terms equality (including the destination)
    // before freshness. A duplicate cannot consume another row or attempt.
    pub(super) fn current(&self, d: &Data, owner: Principal, records: u64) -> bool {
        let i = self.terms().input();
        if self.ledger != d.ledgers[i] {
            return false;
        }
        if d.find(owner, self.id).is_some() {
            return true;
        }
        let Some(u) = d.user(owner) else {
            return false;
        };
        let a = d.accounts[u];
        let mode = if (d.count as usize) < GENERAL {
            0
        } else if d.continuation(owner, records, self.id) {
            1
        } else {
            2
        };
        self.valid_preview()
            && self.storage_mode == mode
            && self.epoch == d.epoch
            && a.high.checked_add(1) == Some(self.id)
            && self.attempts == EXIT_TRIES - a.exits[i]
            && self.available == a.available[i]
            && self.reserved == a.reserved[i]
            && self.pending == a.pending_funding
    }
}

impl<A: Access> View<'_, A> {
    pub(crate) fn current_exit(
        &self,
        guard: &GuardedWithdrawal,
        owner: Principal,
        records: u64,
    ) -> Result<bool> {
        let data = self.memory.read()?;
        Ok(guard.current(&data, owner, records))
    }
}

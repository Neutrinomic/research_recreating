//! An independent path for tokens still in a depositor's staging subaccount.
//! A pending inbound sweep has first claim until its result is known.
use super::*;

impl Data {
    fn can_return_stage(&self, owner: Principal) -> bool {
        let user = self.user(owner);
        self.permitted(owner, true)
            && (self.mode == 1
                || self.policy.retired
                || self.count as usize >= GENERAL
                || (user.is_none() && self.accounts.len() >= USERS))
            && user.is_none_or(|i| self.accounts[i].pending_funding == 0)
    }
}

impl<A: Access> View<'_, A> {
    pub fn can_return_stage(&self, owner: Principal) -> Result<bool> {
        Ok(self.memory.read()?.can_return_stage(owner))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_returns_need_an_exit_condition_and_clear_funding() {
        let owner = Principal::from_slice(&[42, 1]);
        let mut d = Data::empty();
        d.epoch = 1;
        d.count = (GENERAL - 1).try_into().unwrap();
        assert!(!d.can_return_stage(owner));
        d.count += 1;
        assert!(d.can_return_stage(owner));
        d.count = 0;
        d.mode = 1;
        assert!(d.can_return_stage(owner));
        d.save_account(Account::empty(owner));
        d.accounts[0].pending_funding = 1;
        assert!(!d.can_return_stage(owner));
        d.accounts[0].pending_funding = 0;
        d.policy.retired = true;
        assert!(d.can_return_stage(owner));
        d.mode = 2;
        assert!(!d.can_return_stage(owner));
        d.mode = 1;
        d.policy.roles[0] = AccessRule {
            principal: owner,
            role: policy::DENY,
        };
        assert!(!d.can_return_stage(owner));
    }

    #[test]
    fn full_account_admission_allows_a_new_depositor_to_exit() {
        let mut d = Data::empty();
        d.epoch = 1;
        for i in 1..=USERS {
            d.save_account(Account::empty(Principal::from_slice(&i.to_be_bytes())));
        }
        assert!(!d.can_return_stage(d.accounts[0].owner));
        assert!(d.can_return_stage(Principal::from_slice(&[42, 1])));
    }
}

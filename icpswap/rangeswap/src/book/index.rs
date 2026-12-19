use super::*;

// On each index the high bits select the owner (or token) and the low
// bits are the exact request, order or block number. Block zero is valid.
pub(super) fn key(group: u16, number: u64) -> u128 {
    (u128::from(group) << 64) | u128::from(number)
}

impl Account {
    pub(super) fn empty(owner: Principal) -> Self {
        Self {
            owner,
            high: 0,
            available: [0; 2],
            reserved: [0; 2],
            pending_funding: 0,
            exits: [0; 2],
        }
    }
}

impl Data {
    pub(super) fn user(&self, owner: Principal) -> Option<usize> {
        self.owners.get(&owner).copied().map(usize::from)
    }
    pub(super) fn find(&self, owner: Principal, id: u64) -> Option<u32> {
        self.requests
            .get(&key(*self.owners.get(&owner)?, id))
            .copied()
    }
    pub(super) fn planned_user(&self, owner: Principal) -> Decision<(usize, Account)> {
        if let Some(i) = self.user(owner) {
            return Ok((i, self.accounts[i]));
        }
        if self.accounts.len() >= USERS {
            return Err(BUSY);
        }
        Ok((self.accounts.len(), Account::empty(owner)))
    }
    pub(super) fn save_account(&mut self, acct: Account) -> u16 {
        if let Some(i) = self.user(acct.owner) {
            self.accounts[i] = acct;
            i as u16
        } else {
            let i = self.accounts.len();
            assert!(i < USERS);
            self.accounts.push(acct);
            assert!(self.owners.insert(acct.owner, i as u16).is_none());
            i as u16
        }
    }

    pub(super) fn save_row(&mut self, slot: u32, row: Row, mut account: Account) {
        let old = self.rows.get(&slot).copied().unwrap_or_default();
        if slot == self.count {
            if row.terms.route == renewal::ROUTE {
                self.index_renewal(slot, &row);
            } else {
                assert!(
                    self.requests
                        .insert(key(row.user, row.terms.id), slot)
                        .is_none()
                );
            }
            if row.order != 0 && matches!(row.command.op, positions::CANCEL | positions::EXECUTE) {
                assert!(
                    self.order_exits
                        .insert(key(row.user, row.order), slot)
                        .is_none()
                );
            }
            self.count += 1;
        } else {
            assert!(slot < self.count && row.user == old.user && row.terms == old.terms);
        }
        // Market changes have already committed in this same reducer turn.
        self.transactions.observe(slot, &old, &row, &self.market);
        self.project_pending(slot, &old, &row);
        account.pending_funding = account
            .pending_funding
            .checked_sub(u16::from(old.decision == PENDING))
            .expect("funding index")
            + u16::from(row.decision == PENDING);
        for i in 0..3 {
            let previous = old.legs[i];
            let next = row.legs[i];
            let asset = row.asset(i);
            if previous.state == PAID {
                assert_eq!(previous, next, "immutable ledger result");
            } else if next.state == PAID {
                assert!(
                    self.receipts
                        .insert(key(asset as u16, next.block), slot)
                        .is_none()
                );
            }
            if i == 0 {
                continue;
            }
            let held = |leg: Payment| match leg.state {
                RESERVED | SENT | FEE_HOLD | DISPUTED => leg.gross,
                _ => 0,
            };
            account.reserved[asset] = account.reserved[asset]
                .checked_sub(held(previous))
                .and_then(|v| v.checked_add(held(next)))
                .expect("reservation index");
        }
        assert_eq!(self.save_account(account), row.user);
        self.rows.insert(slot, row);
    }
}

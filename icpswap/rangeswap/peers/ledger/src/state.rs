use super::history::History;
use candid::{Nat, Principal};
use icrc_ledger_types::{
    icrc1::{
        account::Account,
        transfer::{Memo, TransferArg, TransferError},
    },
    icrc2::{
        allowance::Allowance,
        approve::{ApproveArgs, ApproveError},
        transfer_from::{TransferFromArgs, TransferFromError},
    },
};
use std::collections::BTreeMap;

pub const WINDOW_NS: u64 = 86_400_000_000_000;
pub const DRIFT_NS: u64 = 60_000_000_000;

#[derive(Default, Debug, PartialEq, Eq)]
pub enum Fault {
    #[default]
    None,
    Refuse,
    LoseReply,
}

#[derive(Default)]
pub(super) struct Ledger {
    pub fee: Nat,
    pub next_fault: Fault,
    pub next_delay: u8,
    pub history: History,
    pub supply: Nat,
    balances: BTreeMap<Account, Nat>,
    grants: BTreeMap<(Account, Account), Allowance>,
}

#[derive(Debug)]
pub struct Commit {
    pub block: Nat,
    pub lose_reply: bool,
    pub delay: u8,
}

#[derive(Clone)]
pub enum Action {
    Send {
        to: Account,
        spender: Option<Account>,
    },
    Approve {
        spender: Account,
        expected: Option<Nat>,
        expires_at: Option<u64>,
    },
}

#[derive(Clone)]
pub struct Tx {
    pub from: Account,
    pub action: Action,
    pub amount: Nat,
    pub fee: Option<Nat>,
    pub memo: Option<Memo>,
    pub created_at_time: Option<u64>,
}

impl Tx {
    pub fn transfer(caller: Principal, arg: TransferArg) -> Self {
        Self {
            from: Account {
                owner: caller,
                subaccount: arg.from_subaccount,
            },
            action: Action::Send {
                to: arg.to,
                spender: None,
            },
            amount: arg.amount,
            fee: arg.fee,
            memo: arg.memo,
            created_at_time: arg.created_at_time,
        }
    }

    pub fn pull(caller: Principal, arg: TransferFromArgs) -> Self {
        let spender = Account {
            owner: caller,
            subaccount: arg.spender_subaccount,
        };
        Self {
            from: arg.from,
            action: Action::Send {
                to: arg.to,
                spender: Some(spender),
            },
            amount: arg.amount,
            fee: arg.fee,
            memo: arg.memo,
            created_at_time: arg.created_at_time,
        }
    }

    pub fn approve(caller: Principal, arg: ApproveArgs) -> Self {
        Self {
            from: Account {
                owner: caller,
                subaccount: arg.from_subaccount,
            },
            action: Action::Approve {
                spender: arg.spender,
                expected: arg.expected_allowance,
                expires_at: arg.expires_at,
            },
            amount: arg.amount,
            fee: arg.fee,
            memo: arg.memo,
            created_at_time: arg.created_at_time,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    BadFee(Nat),
    Duplicate(Nat),
    Future(u64),
    TooOld,
    Funds(Nat),
    Allowance(Nat),
    Changed(Nat),
    Expired(u64),
    Invalid(&'static str),
}

// Keep the wire types precise. An ICRC-1 client cannot decode an ICRC-2 error variant.
macro_rules! icrc_errors {
    ($error:ident, $($case:pat => $result:expr),*) => {
        impl From<Refusal> for $error {
            fn from(refusal: Refusal) -> Self {
                match refusal {
                    Refusal::BadFee(expected_fee) => Self::BadFee { expected_fee },
                    Refusal::Duplicate(duplicate_of) => Self::Duplicate { duplicate_of },
                    Refusal::Future(ledger_time) => Self::CreatedInFuture { ledger_time },
                    Refusal::TooOld => Self::TooOld,
                    Refusal::Funds(balance) => Self::InsufficientFunds { balance },
                    Refusal::Invalid(message) => Self::GenericError {
                        error_code: 1u8.into(), message: message.into(),
                    },
                    $($case => $result,)*
                    _ => unreachable!("wrong error for this ICRC method"),
                }
            }
        }
    };
}

icrc_errors!(TransferError,);
icrc_errors!(TransferFromError,
    Refusal::Allowance(allowance) => Self::InsufficientAllowance { allowance }
);
icrc_errors!(ApproveError,
    Refusal::Changed(current_allowance) => Self::AllowanceChanged { current_allowance },
    Refusal::Expired(ledger_time) => Self::Expired { ledger_time }
);

impl Ledger {
    pub fn mint(&mut self, to: Account, amount: Nat) {
        self.supply += amount.clone();
        *self.balances.entry(to).or_default() += amount;
    }

    pub fn balance(&self, account: Account) -> Nat {
        self.balances.get(&account).cloned().unwrap_or_default()
    }

    pub fn allowance(&self, from: Account, spender: Account, now: u64) -> Allowance {
        self.grants
            .get(&(from, spender))
            .filter(|a| a.expires_at.is_none_or(|expires| now < expires))
            .cloned()
            .unwrap_or(Allowance {
                allowance: Nat::default(),
                expires_at: None,
            })
    }

    pub fn apply(&mut self, tx: Tx, now: u64) -> Result<Commit, Refusal> {
        if tx.memo.as_ref().is_some_and(|memo| memo.0.len() > 32) {
            return Err(Refusal::Invalid("memo exceeds 32 bytes"));
        }
        if let Some(ts) = tx.created_at_time {
            if ts < now.saturating_sub(WINDOW_NS) {
                return Err(Refusal::TooOld);
            }
            if ts > now.saturating_add(DRIFT_NS) {
                return Err(Refusal::Future(now));
            }
            if let Some(block) = self.history.duplicate(&tx) {
                return Err(Refusal::Duplicate(block));
            }
        }
        if tx.fee.as_ref().is_some_and(|fee| fee != &self.fee) {
            return Err(Refusal::BadFee(self.fee.clone()));
        }
        let debit = match tx.action {
            Action::Send { .. } => tx.amount.clone() + self.fee.clone(),
            Action::Approve { .. } => self.fee.clone(),
        };
        let balance = self.balance(tx.from);
        if balance < debit {
            return Err(Refusal::Funds(balance));
        }
        let grant = match tx.action {
            Action::Approve {
                spender,
                ref expected,
                expires_at,
            } => {
                if spender.owner == tx.from.owner {
                    return Err(Refusal::Invalid("cannot approve own principal"));
                }
                if expires_at.is_some_and(|expires| expires <= now) {
                    return Err(Refusal::Expired(now));
                }
                let current = self.allowance(tx.from, spender, now).allowance;
                if expected.as_ref().is_some_and(|amount| amount != &current) {
                    return Err(Refusal::Changed(current));
                }
                Some((
                    spender,
                    Allowance {
                        allowance: tx.amount.clone(),
                        expires_at,
                    },
                ))
            }
            Action::Send {
                spender: Some(spender),
                ..
            } if spender.owner != tx.from.owner => {
                let mut grant = self.allowance(tx.from, spender, now);
                if grant.allowance < debit {
                    return Err(Refusal::Allowance(grant.allowance));
                }
                grant.allowance -= debit.clone();
                Some((spender, grant))
            }
            Action::Send { .. } => None,
        };

        // Take controls only for an otherwise valid transfer. Refusal cannot burn
        // a fee, decrement an allowance or leave a receipt.
        let mut lose_reply = false;
        let mut delay = 0;
        if let Action::Send { to, .. } = tx.action {
            delay = std::mem::take(&mut self.next_delay);
            match std::mem::take(&mut self.next_fault) {
                Fault::Refuse => return Err(Refusal::Invalid("injected final refusal")),
                Fault::LoseReply => lose_reply = true,
                Fault::None => (),
            }
            *self.balances.entry(to).or_default() += tx.amount.clone();
        }
        *self.balances.entry(tx.from).or_default() -= debit;
        self.supply -= self.fee.clone();
        if let Some((spender, allowance)) = grant {
            self.grants.insert((tx.from, spender), allowance);
        }
        let block = self.history.append(tx, self.fee.clone(), now);
        Ok(Commit {
            block,
            lose_reply,
            delay,
        })
    }
}

//! Local ICRC-3 pages plus a caller-scoped index for the fixture's reconciliation query.
use super::state::{Action, Tx};
use candid::{CandidType, Nat, Principal};
use icrc_ledger_types::{
    icrc::generic_value::{Hash, ICRC3Map, ICRC3Value as Value, Value as LegacyValue},
    icrc1::{account::Account, transfer::Memo},
    icrc3::blocks::{BlockWithId, GetBlocksRequest, GetBlocksResult},
};
use std::collections::BTreeMap;

#[derive(Clone, Debug, CandidType)]
pub struct Receipt {
    pub block: Nat,
    pub from: Account,
    pub to: Account,
    pub spender: Option<Account>,
    pub amount: Nat,
    pub fee: Nat,
    pub memo: Memo,
    pub created_at_time: Option<u64>,
}

#[derive(Default)]
pub(super) struct History {
    blocks: Vec<BlockWithId>,
    // Only timestamped transactions participate in deduplication.
    dedup: BTreeMap<Hash, Nat>,
    // A second use of the same (caller, memo) makes the lookup ambiguous.
    receipts: BTreeMap<(Principal, Memo), Option<Receipt>>,
}

fn account(account: Account) -> Value {
    // Preserve None versus an explicitly supplied all-zero subaccount in history.
    LegacyValue::from(account).into()
}

impl Tx {
    fn value(&self) -> Value {
        let mut fields = ICRC3Map::from([
            ("from".into(), account(self.from)),
            ("amt".into(), Value::Nat(self.amount.clone())),
        ]);
        match self.action {
            Action::Send { to, spender } => {
                fields.insert("op".into(), Value::Text("xfer".into()));
                fields.insert("to".into(), account(to));
                if let Some(spender) = spender {
                    fields.insert("spender".into(), account(spender));
                }
            }
            Action::Approve {
                spender,
                ref expected,
                expires_at,
            } => {
                fields.insert("op".into(), Value::Text("approve".into()));
                fields.insert("spender".into(), account(spender));
                if let Some(amount) = expected {
                    fields.insert("expected_allowance".into(), Value::Nat(amount.clone()));
                }
                if let Some(time) = expires_at {
                    fields.insert("expires_at".into(), Value::Nat(time.into()));
                }
            }
        }
        if let Some(ref fee) = self.fee {
            fields.insert("fee".into(), Value::Nat(fee.clone()));
        }
        if let Some(ref memo) = self.memo {
            fields.insert("memo".into(), Value::Blob(memo.0.clone()));
        }
        if let Some(ts) = self.created_at_time {
            fields.insert("ts".into(), Value::Nat(ts.into()));
        }
        Value::Map(fields)
    }
}

impl History {
    pub fn duplicate(&self, tx: &Tx) -> Option<Nat> {
        tx.created_at_time?;
        self.dedup.get(&tx.value().hash()).cloned()
    }

    pub fn append(&mut self, tx: Tx, fee: Nat, now: u64) -> Nat {
        let id = Nat::from(self.blocks.len());
        let value = tx.value();
        if tx.created_at_time.is_some() {
            self.dedup.insert(value.clone().hash(), id.clone());
        }
        let kind = match tx.action {
            Action::Send { to, spender } => {
                if let Some(memo) = tx.memo {
                    let caller = spender.unwrap_or(tx.from).owner;
                    let receipt = Receipt {
                        block: id.clone(),
                        from: tx.from,
                        to,
                        spender,
                        amount: tx.amount,
                        fee: fee.clone(),
                        memo: memo.clone(),
                        created_at_time: tx.created_at_time,
                    };
                    self.receipts
                        .entry((caller, memo))
                        .and_modify(|r| *r = None)
                        .or_insert(Some(receipt));
                }
                if spender.is_some() { "2xfer" } else { "1xfer" }
            }
            Action::Approve { .. } => "2approve",
        };
        let mut fields = ICRC3Map::from([
            ("btype".into(), Value::Text(kind.into())),
            ("ts".into(), Value::Nat(now.into())),
            ("tx".into(), value),
        ]);
        if tx.fee.is_none() {
            fields.insert("fee".into(), Value::Nat(fee));
        }
        if let Some(prev) = self.blocks.last() {
            let hash = prev.block.clone().hash();
            fields.insert("phash".into(), Value::Blob(hash.to_vec().into()));
        }
        self.blocks.push(BlockWithId {
            id: id.clone(),
            block: Value::Map(fields),
        });
        id
    }

    pub fn lookup(&self, caller: Principal, memo: Memo) -> Option<Receipt> {
        self.receipts.get(&(caller, memo))?.clone()
    }

    pub fn page(&self, requests: Vec<GetBlocksRequest>) -> GetBlocksResult {
        const MAX_BLOCKS: usize = 100;
        let mut blocks = Vec::new();
        for request in requests {
            let Ok(start) = usize::try_from(request.start.0) else {
                continue;
            };
            let length = usize::try_from(request.length.0).unwrap_or(usize::MAX);
            let take = length.min(MAX_BLOCKS - blocks.len());
            blocks.extend(self.blocks.iter().skip(start).take(take).cloned());
            if blocks.len() == MAX_BLOCKS {
                break;
            }
        }
        GetBlocksResult {
            log_length: Nat::from(self.blocks.len()),
            blocks,
            archived_blocks: Vec::new(),
        }
    }
}

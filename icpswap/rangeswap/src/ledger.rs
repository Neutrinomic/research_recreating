//! External ledgers use Candid. Only the pool's pinned peer can answer a
//! transfer or supply evidence. This module has no balance or retry logic.

use candid::{CandidType, DecoderConfig, Int, Nat, encode_one};
use cdk_rsx::{
    Principal,
    call::{Call, CallErrorExt, CallFailed},
    wire,
};
use serde::{Deserialize, de::DeserializeOwned};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Transfer {
    pub ledger: Principal,
    pub pool: Principal,
    pub owner: Principal,
    /// 0 sweeps staging, 1 spends an allowance, 2 pays the owner,
    /// 3 returns an unrelated token directly from staging to its owner.
    pub kind: u8,
    pub subaccount: Option<[u8; 32]>,
    /// Amount received by the destination. The source also pays the fee.
    pub amount: u64,
    pub fee: u64,
    pub memo: [u8; 24],
    pub created_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Paid(u64),
    FeeChanged,
    Refused,
    Unknown,
}

pub(crate) fn staged(owner: Principal) -> [u8; 32] {
    let bytes = owner.as_slice();
    let mut subaccount = [0; 32];
    subaccount[0] = bytes.len() as u8;
    subaccount[1..1 + bytes.len()].copy_from_slice(bytes);
    subaccount
}

// Keep an explicitly supplied all-zero subaccount distinct from None.
#[derive(Clone, Copy, CandidType, Deserialize, Debug, PartialEq, Eq)]
struct Account {
    owner: Principal,
    subaccount: Option<[u8; 32]>,
}

#[derive(CandidType, Deserialize)]
struct TransferArgs {
    from_subaccount: Option<[u8; 32]>,
    to: Account,
    amount: Nat,
    fee: Option<Nat>,
    created_at_time: Option<u64>,
    memo: Option<[u8; 24]>,
}

#[derive(CandidType, Deserialize)]
struct TransferFromArgs {
    spender_subaccount: Option<[u8; 32]>,
    from: Account,
    to: Account,
    amount: Nat,
    fee: Option<Nat>,
    created_at_time: Option<u64>,
    memo: Option<[u8; 24]>,
}

impl Transfer {
    fn parties(&self) -> Option<(Account, Account, Option<Account>)> {
        let vault = Account {
            owner: self.pool,
            subaccount: None,
        };
        let wallet = Account {
            owner: self.owner,
            subaccount: self.subaccount,
        };
        match self.kind {
            0 if self.subaccount.is_none() => {
                let source = Account {
                    subaccount: Some(staged(self.owner)),
                    ..vault
                };
                Some((source, vault, None))
            }
            1 if self.subaccount.is_none() && self.owner != self.pool => {
                Some((wallet, vault, Some(vault)))
            }
            2 => Some((vault, wallet, None)),
            3 if self.subaccount.is_none() && self.owner != self.pool => Some((
                Account {
                    subaccount: Some(staged(self.owner)),
                    ..vault
                },
                wallet,
                None,
            )),
            _ => None,
        }
    }

    /// Use the same encoder when saving the request and when dispatching it.
    pub(crate) fn encoded(&self) -> Option<(&'static str, Vec<u8>)> {
        let (from, to, spender) = self.parties()?;
        let amount = self.amount.into();
        let fee = Some(self.fee.into());
        let created_at_time = Some(self.created_at);
        let memo = Some(self.memo);
        if let Some(spender) = spender {
            let args = TransferFromArgs {
                spender_subaccount: spender.subaccount,
                from,
                to,
                amount,
                fee,
                created_at_time,
                memo,
            };
            Some(("icrc2_transfer_from", encode_one(args).ok()?))
        } else {
            let args = TransferArgs {
                from_subaccount: from.subaccount,
                to,
                amount,
                fee,
                created_at_time,
                memo,
            };
            Some(("icrc1_transfer", encode_one(args).ok()?))
        }
    }
}

async fn call(ledger: Principal, method: &str, bytes: Vec<u8>) -> Option<Vec<u8>> {
    invoke(ledger, method, bytes).await.ok()
}

async fn invoke(ledger: Principal, method: &str, bytes: Vec<u8>) -> Result<Vec<u8>, CallFailed> {
    let response = Call::bounded_wait(ledger, method)
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 16 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(bytes)
        .await?;
    Ok(response.into_bytes())
}

fn decode<T: CandidType + DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    let mut limits = DecoderConfig::new();
    limits
        .set_decoding_quota(128 * 1024)
        .set_max_header_len(4096)
        .set_max_type_len(128)
        // A mismatched optional field must never turn into a default account.
        .set_skipping_quota(0)
        .set_full_error_message(false);
    candid::utils::decode_one_with_config(bytes, &limits).ok()
}

#[derive(CandidType, Deserialize)]
enum TransferError {
    BadFee { expected_fee: Nat },
    BadBurn { min_burn_amount: Nat },
    InsufficientFunds { balance: Nat },
    InsufficientAllowance { allowance: Nat },
    TooOld,
    CreatedInFuture { ledger_time: u64 },
    TemporarilyUnavailable,
    Duplicate { duplicate_of: Nat },
    GenericError { error_code: Nat, message: String },
}

fn classify(kind: u8, reply: &[u8]) -> Outcome {
    match decode::<Result<Nat, TransferError>>(reply) {
        Some(Ok(block)) => u64::try_from(block.0).map_or(Outcome::Unknown, Outcome::Paid),
        // A duplicate may refer to a successful transfer. Verify its identity.
        Some(Err(TransferError::Duplicate { .. })) | None => Outcome::Unknown,
        Some(Err(TransferError::InsufficientAllowance { .. })) if kind != 1 => Outcome::Unknown,
        Some(Err(TransferError::BadFee { .. })) if kind == 2 => Outcome::FeeChanged,
        Some(Err(_)) => Outcome::Refused,
    }
}

pub(crate) async fn vault_balance(ledger: Principal) -> Option<u64> {
    let source = Account {
        owner: cdk_rsx::api::canister_self(),
        subaccount: None,
    };
    let balance = call(ledger, "icrc1_balance_of", encode_one(source).ok()?).await?;
    decode::<Nat>(&balance)?.0.try_into().ok()
}

/// Always inspect the pool's caller-derived subaccount, never the default vault.
pub(crate) async fn staged_balance(ledger: Principal, owner: Principal) -> Option<(u64, u64)> {
    let source = Account {
        owner: cdk_rsx::api::canister_self(),
        subaccount: Some(staged(owner)),
    };
    let balance = call(ledger, "icrc1_balance_of", encode_one(source).ok()?).await?;
    let fee = call(ledger, "icrc1_fee", b"DIDL\0\0".to_vec()).await?;
    Some((
        decode::<Nat>(&balance)?.0.try_into().ok()?,
        decode::<Nat>(&fee)?.0.try_into().ok()?,
    ))
}

pub(crate) async fn current_fee(ledger: Principal) -> Option<u64> {
    let reply = call(ledger, "icrc1_fee", b"DIDL\0\0".to_vec()).await?;
    decode::<Nat>(&reply)?.0.try_into().ok()
}

pub(crate) async fn original_fee(ledger: Principal, fee: u64) -> bool {
    let Some(reply) = call(ledger, "icrc1_fee", b"DIDL\0\0".to_vec()).await else {
        return false;
    };
    decode::<Nat>(&reply) == Some(Nat::from(fee))
}

pub(crate) async fn send(t: Transfer) -> Outcome {
    let Some((method, args)) = t.encoded() else {
        return Outcome::Unknown;
    };
    if t.pool != cdk_rsx::api::canister_self() {
        return Outcome::Unknown;
    }
    match invoke(t.ledger, method, args).await {
        Ok(reply) => classify(t.kind, &reply),
        Err(error) => dispatch_failure(&error),
    }
}

// Sole dispatch for this memo. Never use a later call to infer what
// happened to an earlier one. The pinned CDK treats truncation, timeout
// (SYS_UNKNOWN), canister errors and explicit peer rejects as ambiguous.
fn dispatch_failure(error: &CallFailed) -> Outcome {
    if error.is_clean_reject() {
        Outcome::Refused
    } else {
        Outcome::Unknown
    }
}

/// The fixture's lookup is scoped to the calling pool and its unique memo.
#[derive(CandidType, Deserialize)]
struct Receipt {
    block: Nat,
    from: Account,
    to: Account,
    spender: Option<Account>,
    amount: Nat,
    fee: Nat,
    memo: [u8; 24],
    created_at_time: Option<u64>,
}

#[derive(CandidType, Deserialize, Debug, PartialEq, Eq)]
struct Range {
    start: Nat,
    length: Nat,
}

#[derive(CandidType, Deserialize)]
struct Blocks {
    log_length: Nat,
    blocks: Vec<Block>,
    archived_blocks: Vec<Archived>,
}

candid::define_function!(ReadBlocks : (Vec<Range>) -> (Blocks) query);

#[derive(CandidType, Deserialize)]
struct Archived {
    args: Vec<Range>,
    callback: ReadBlocks,
}

#[derive(CandidType, Deserialize)]
struct Block {
    id: Nat,
    block: Value,
}

#[derive(CandidType, Deserialize, PartialEq, Eq)]
enum Value {
    Nat(Nat),
    Int(Int),
    Text(String),
    Blob(Vec<u8>),
    Array(Vec<Value>),
    Map(Vec<(String, Value)>),
}

impl Value {
    fn account(account: Account) -> Self {
        let mut parts = vec![Self::Blob(account.owner.as_slice().to_vec())];
        if let Some(subaccount) = account.subaccount {
            parts.push(Self::Blob(subaccount.to_vec()));
        }
        Self::Array(parts)
    }

    fn into_map(self) -> Option<BTreeMap<String, Self>> {
        let Self::Map(fields) = self else { return None };
        let count = fields.len();
        let map: BTreeMap<_, _> = fields.into_iter().collect();
        // A second value for the same key makes the evidence ambiguous.
        (map.len() == count).then_some(map)
    }
}

impl Receipt {
    fn matches(&self, t: &Transfer) -> bool {
        t.parties() == Some((self.from, self.to, self.spender))
            && self.amount == t.amount
            && self.fee == t.fee
            && self.memo == t.memo
            && self.created_at_time == Some(t.created_at)
    }

    #[cfg(test)]
    fn verify_local(self, history: Blocks) -> Option<u64> {
        let len = history.log_length.clone();
        self.verify_page(history, len)
    }
    fn verify_page(self, mut history: Blocks, ledger_length: Nat) -> Option<u64> {
        if history.blocks.len() != 1 || !history.archived_blocks.is_empty() {
            return None;
        }
        let entry = history.blocks.pop()?;
        if entry.id != self.block || entry.id >= ledger_length {
            return None;
        }
        let mut block = entry.block.into_map()?;
        let btype = if self.spender.is_some() {
            "2xfer"
        } else {
            "1xfer"
        };
        // The DFINITY ICRC ledger identifies transfers through tx.op and
        // tx.spender. Other implementations also set btype. A supplied
        // type must agree with the exact request, including the spender.
        if block
            .remove("btype")
            .is_some_and(|kind| kind != Value::Text(btype.into()))
            || !matches!(block.remove("ts")?, Value::Nat(_))
            || block.contains_key("fee")
        {
            return None;
        }
        let tx = block.remove("tx")?.into_map()?;
        let mut expected = BTreeMap::from([
            ("op".into(), Value::Text("xfer".into())),
            ("from".into(), Value::account(self.from)),
            ("to".into(), Value::account(self.to)),
            ("amt".into(), Value::Nat(self.amount)),
            ("fee".into(), Value::Nat(self.fee)),
            ("memo".into(), Value::Blob(self.memo.to_vec())),
            ("ts".into(), Value::Nat(self.created_at_time?.into())),
        ]);
        if let Some(spender) = self.spender {
            expected.insert("spender".into(), Value::account(spender));
        }
        if tx != expected {
            return None;
        }
        self.block.0.try_into().ok()
    }
}

/// Fixture convenience. Treat a lookup only as a candidate block number.
pub(crate) async fn reconcile(t: Transfer) -> Option<u64> {
    if t.pool != cdk_rsx::api::canister_self() {
        return None;
    }
    let reply = call(t.ledger, "lookup_transfer", encode_one(t.memo).ok()?).await?;
    let receipt = decode::<Option<Receipt>>(&reply)??;
    if !receipt.matches(&t) {
        return None;
    }
    reconcile_at(t, receipt.block.0.try_into().ok()?).await
}

// An index supplied by a caller is a hint, never a verdict. Read from the
// pinned ledger in an update and follow at most one exact delegated range.
// Never accept an archive principal, method, or block bytes from a client.
fn archive_for(page: &Blocks, t: Transfer, index: u64) -> Option<Principal> {
    let [a] = page.archived_blocks.as_slice() else {
        return None;
    };
    let [r] = a.args.as_slice() else { return None };
    let target = a.callback.0.principal;
    (page.blocks.is_empty()
        && page.log_length > index
        && r.start == index
        && r.length == 1u64
        && a.callback.0.method == "icrc3_get_blocks"
        && !target.as_slice().is_empty()
        && target != Principal::anonymous()
        && target != t.pool
        && target != t.ledger)
        .then_some(target)
}

pub(crate) async fn reconcile_at(t: Transfer, index: u64) -> Option<u64> {
    if t.pool != cdk_rsx::api::canister_self() {
        return None;
    }
    let (from, to, spender) = t.parties()?;
    let expected = Receipt {
        from,
        to,
        spender,
        amount: t.amount.into(),
        fee: t.fee.into(),
        memo: t.memo,
        created_at_time: Some(t.created_at),
        block: index.into(),
    };
    let args = encode_one(vec![Range {
        start: index.into(),
        length: 1u64.into(),
    }])
    .ok()?;
    let mut page = decode::<Blocks>(&call(t.ledger, "icrc3_get_blocks", args.clone()).await?)?;
    let ledger_length = page.log_length.clone();
    if !page.archived_blocks.is_empty() {
        let archive = archive_for(&page, t, index)?;
        page = decode(&call(archive, "icrc3_get_blocks", args).await?)?;
        // An archive's own log_length may be scoped to its local segment.
        // The global bound was checked on the authoritative ledger response.
        if page.log_length == 0u64 {
            return None;
        }
    }
    expected.verify_page(page, ledger_length)
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_a_clean_failure_of_the_original_dispatch_establishes_no_effect() {
        use cdk_rsx::call::{CallPerformFailed, CallRejected, ResponseLimitExceeded};
        for code in [1, 2, 3, 4, 5, 6, 0, 42] {
            let error = CallFailed::from(CallRejected::with_rejection(code, "not used".into()));
            assert_eq!(
                dispatch_failure(&error),
                if matches!(code, 1..=3) {
                    Outcome::Refused
                } else {
                    Outcome::Unknown
                }
            );
        }
        assert_eq!(
            dispatch_failure(&CallFailed::from(CallPerformFailed)),
            Outcome::Refused
        );
        assert_eq!(
            dispatch_failure(&CallFailed::from(ResponseLimitExceeded {
                actual: 80,
                limit: 64
            })),
            Outcome::Unknown
        );
    }
    use super::*;

    fn transfer(kind: u8) -> Transfer {
        Transfer {
            ledger: Principal::from_slice(&[1]),
            pool: Principal::from_slice(&[2]),
            owner: Principal::from_slice(&[3, 5]),
            kind,
            subaccount: None,
            amount: 98,
            fee: 2,
            memo: [42; 24],
            created_at: 300,
        }
    }

    #[test]
    fn staged_sweep_uses_the_pool_as_both_account_owners() {
        let t = transfer(0);
        let (method, bytes) = t.encoded().unwrap();
        assert_eq!(method, "icrc1_transfer");
        assert_eq!(t.encoded().unwrap().1, bytes);
        let arg: TransferArgs = decode(&bytes).unwrap();
        let mut expected = [0; 32];
        expected[..3].copy_from_slice(&[2, 3, 5]);
        assert_eq!(arg.from_subaccount, Some(expected));
        assert_eq!(arg.to.owner, t.pool);
        assert_eq!(arg.to.subaccount, None);
        assert_eq!(arg.amount, 98u64);
        assert_eq!(arg.fee, Some(2u64.into()));
        assert_eq!(arg.memo, Some(t.memo));
        assert_eq!(arg.created_at_time, Some(t.created_at));
    }

    #[test]
    fn foreign_recovery_is_a_direct_sweep_to_the_same_owner() {
        let mut t = transfer(3);
        let (method, bytes) = t.encoded().unwrap();
        assert_eq!(method, "icrc1_transfer");
        let a: TransferArgs = decode(&bytes).unwrap();
        assert_eq!(a.from_subaccount, Some(staged(t.owner)));
        assert_eq!(
            a.to,
            Account {
                owner: t.owner,
                subaccount: None
            }
        );
        assert_eq!(a.amount, 98u64);
        assert_eq!(a.fee, Some(2u64.into()));
        assert!(!sweep().matches(&t));
        t.subaccount = Some([0; 32]);
        assert!(t.encoded().is_none());
    }

    #[test]
    fn only_a_payout_can_target_an_explicit_subaccount() {
        let mut t = transfer(1);
        let (method, bytes) = t.encoded().unwrap();
        assert_eq!(method, "icrc2_transfer_from");
        let pull: TransferFromArgs = decode(&bytes).unwrap();
        assert_eq!(pull.spender_subaccount, None);
        assert_eq!(pull.from.owner, t.owner);
        assert_eq!(pull.from.subaccount, None);
        assert_eq!(pull.to.owner, t.pool);
        assert_eq!(pull.to.subaccount, None);
        t.subaccount = Some([0; 32]);
        assert!(t.encoded().is_none());
        t.kind = 2;
        let payout: TransferArgs = decode(&t.encoded().unwrap().1).unwrap();
        assert_eq!(payout.from_subaccount, None);
        assert_eq!(payout.to.owner, t.owner);
        assert_eq!(payout.to.subaccount, Some([0; 32]));

        #[derive(CandidType)]
        struct RawAccount<T> {
            owner: Principal,
            subaccount: Option<T>,
        }
        let owner = t.owner;
        let wrong_type = RawAccount {
            owner,
            subaccount: Some(5u64),
        };
        assert!(decode::<Account>(&encode_one(wrong_type).unwrap()).is_none());
        for n in [0, 31, 33] {
            let raw = RawAccount {
                owner,
                subaccount: Some(vec![0u8; n]),
            };
            assert!(decode::<Account>(&encode_one(raw).unwrap()).is_none());
        }
    }

    #[test]
    fn only_conclusive_ledger_replies_settle() {
        use TransferError::*;
        let outcome = |reply: Result<Nat, TransferError>| classify(1, &encode_one(reply).unwrap());
        assert_eq!(outcome(Ok(0u64.into())), Outcome::Paid(0));
        assert_eq!(outcome(Ok((1u128 << 64).into())), Outcome::Unknown);
        assert_eq!(
            outcome(Err(InsufficientAllowance {
                allowance: 0u64.into()
            })),
            Outcome::Refused
        );
        assert_eq!(
            outcome(Err(Duplicate {
                duplicate_of: 0u64.into()
            })),
            Outcome::Unknown
        );
        assert_eq!(classify(2, b"missing"), Outcome::Unknown);
        let extra = candid::encode_args((Ok::<Nat, TransferError>(0u64.into()), 1u8)).unwrap();
        assert_eq!(classify(2, &extra), Outcome::Unknown);
    }

    fn sweep() -> Receipt {
        let t = transfer(0);
        let (from, to, spender) = t.parties().unwrap();
        Receipt {
            block: 0u64.into(),
            from,
            to,
            spender,
            amount: t.amount.into(),
            fee: t.fee.into(),
            memo: t.memo,
            created_at_time: Some(t.created_at),
        }
    }

    #[test]
    fn a_matching_amount_does_not_identify_a_transfer() {
        let t = transfer(0);
        let bytes = encode_one(Some(sweep())).unwrap();
        let r = decode::<Option<Receipt>>(&bytes).unwrap().unwrap();
        assert!(r.matches(&t));
        assert!(!r.matches(&Transfer {
            created_at: 301,
            ..t
        }));
        assert!(!r.matches(&Transfer {
            owner: t.ledger,
            ..t
        }));
        assert!(!r.matches(&Transfer {
            memo: [47; 24],
            ..t
        }));
        assert!(!r.matches(&Transfer { fee: 1, ..t }));
        assert!(!r.matches(&transfer(1)));
        assert!(
            !Receipt {
                spender: Some(r.to),
                ..sweep()
            }
            .matches(&t)
        );
        assert!(
            !Receipt {
                to: Account {
                    subaccount: Some([0; 32]),
                    ..r.to
                },
                ..sweep()
            }
            .matches(&t)
        );
    }

    #[test]
    fn block_zero_must_be_local_unique_and_exact() {
        use Value::{Blob, Map, Nat, Text};
        let page = |memo: u8| {
            let r = sweep();
            let tx = Map(vec![
                ("op".into(), Text("xfer".into())),
                ("from".into(), Value::account(r.from)),
                ("to".into(), Value::account(r.to)),
                ("amt".into(), Nat(98u64.into())),
                ("fee".into(), Nat(2u64.into())),
                ("ts".into(), Nat(300u64.into())),
                ("memo".into(), Blob(vec![memo; 24])),
            ]);
            let block = Map(vec![
                ("btype".into(), Text("1xfer".into())),
                ("ts".into(), Nat(350u64.into())),
                ("tx".into(), tx),
            ]);
            Blocks {
                log_length: 1u64.into(),
                blocks: vec![Block {
                    id: 0u64.into(),
                    block,
                }],
                archived_blocks: vec![],
            }
        };
        let bytes = encode_one(page(42)).unwrap();
        assert_eq!(sweep().verify_local(decode(&bytes).unwrap()), Some(0));
        assert_eq!(sweep().verify_local(page(43)), None);
        let mut wrong = page(42);
        wrong.blocks[0].id = 1u64.into();
        assert_eq!(sweep().verify_local(wrong), None);
        let mut archived = page(42);
        archived.archived_blocks.push(Archived {
            args: vec![],
            callback: ReadBlocks::new(transfer(0).ledger, "icrc3_get_blocks".into()),
        });
        assert_eq!(sweep().verify_local(archived), None);
        let mut ambiguous = page(42);
        let Map(fields) = &mut ambiguous.blocks[0].block else {
            unreachable!()
        };
        fields.push(("btype".into(), Text("1xfer".into())));
        assert_eq!(sweep().verify_local(ambiguous), None);
    }
}

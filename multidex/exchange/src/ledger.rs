//! Outbound Candid adapter to the configured ICRC ledger. Only the recorded
//! exchange owner chooses the ledger, beneficiary, amount and creation time.
//! No public endpoint accepts a method name, raw arguments or response bytes.

use crate::state::{ASSETS, DECIMALS, FEE, SYMBOL, Transfer};
use candid::{CandidType, DecoderConfig, de::IDLDeserialize, encode_args, encode_one};
use cdk_rsx::{Principal, api, call::Call, wire};
use serde::{Deserialize, de::DeserializeOwned};

const MAX_REQUEST: usize = 4 * 1024;
const MAX_REPLY: usize = 64 * 1024;
const WAIT_SECONDS: u32 = 30;
/// Persist this value at admission. Existing requests keep their original
/// encoding even when a later release admits a different version.
pub(crate) const CODEC_V1: u8 = 1;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Paid(u64),
    /// A definitive refusal of this attempt only. The caller must retain
    /// any uncertainty from a previously dispatched attempt.
    Refused,
    /// Insufficient backing reported by the pinned ledger for an exchange
    /// payout. A customer failing to fund a pull never produces this signal.
    Deficit,
    /// Keep the reservation until an authenticated outcome is available.
    Unknown,
}

/// V1 spender encoding. ICRC-2 also includes the owner's source account. Each
/// player can give a specific request its own spender subaccount.
pub(crate) fn spender(key: u64) -> [u8; 32] {
    let mut bytes = [0; 32];
    bytes[24..].copy_from_slice(&key.to_be_bytes());
    bytes
}

/// V1 memo encoding, also used to check ICRC-3 evidence for V1 requests.
pub(crate) fn memo(key: u64) -> Vec<u8> {
    let mut bytes = b"MDX1".to_vec();
    bytes.extend_from_slice(&key.to_be_bytes());
    bytes
}

#[derive(CandidType, Deserialize)]
struct Standard {
    name: String,
    url: String,
}

#[derive(CandidType, Deserialize)]
struct Account {
    owner: Principal,
    subaccount: Option<Vec<u8>>,
}

impl Account {
    fn default_of(owner: Principal) -> Self {
        Self {
            owner,
            subaccount: None,
        }
    }
}

#[derive(CandidType, Deserialize)]
struct TransferArg {
    from_subaccount: Option<Vec<u8>>,
    to: Account,
    amount: u128,
    fee: Option<u128>,
    memo: Option<Vec<u8>>,
    created_at_time: Option<u64>,
}

#[derive(CandidType, Deserialize)]
struct TransferFromArgs {
    spender_subaccount: Option<Vec<u8>>,
    from: Account,
    to: Account,
    amount: u128,
    fee: Option<u128>,
    memo: Option<Vec<u8>>,
    created_at_time: Option<u64>,
}

// The transfer-from error vocabulary includes every ICRC-1 transfer error.
// An allowance error on an ICRC-1 transfer is an unexpected reply.
#[derive(CandidType, Deserialize)]
enum TransferError {
    BadFee { expected_fee: u128 },
    BadBurn { min_burn_amount: u128 },
    InsufficientFunds { balance: u128 },
    InsufficientAllowance { allowance: u128 },
    TooOld,
    CreatedInFuture { ledger_time: u64 },
    Duplicate { duplicate_of: u128 },
    TemporarilyUnavailable,
    GenericError { error_code: u128, message: String },
}

type TransferResult = Result<u128, TransferError>;

pub(crate) fn decode<T: CandidType + DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    if bytes.len() > MAX_REPLY {
        return None;
    }
    let mut config = DecoderConfig::new();
    config
        .set_max_header_len(8 * 1024)
        .set_max_type_len(128)
        .set_decoding_quota(128 * 1024)
        .set_skipping_quota(4096)
        .set_full_error_message(false);
    let mut decoder = IDLDeserialize::new_with_config(bytes, &config).ok()?;
    // The pinned methods return exactly one value. Reject missing or
    // unexpected return values as well as trailing bytes.
    if decoder.is_done() {
        return None;
    }
    let value = decoder.get_value::<T>().ok()?;
    if !decoder.is_done() {
        return None;
    }
    decoder.done().ok()?;
    Some(value)
}

fn valid_principal(p: Principal) -> bool {
    p != Principal::anonymous() && p != Principal::management_canister()
}

/// The IC ties a response to this outgoing call. Bound its size before
/// copying callback data, then separately bound Candid decoding.
pub(crate) async fn call<T: CandidType + DeserializeOwned>(
    ledger: Principal,
    method: &str,
    request: &[u8],
) -> Option<T> {
    if ledger.as_slice().last() != Some(&1)
        || ledger == api::canister_self()
        || request.len() > MAX_REQUEST
    {
        return None;
    }
    let response = Call::bounded_wait(ledger, method)
        .change_timeout(WAIT_SECONDS)
        .with_raw_args(request)
        .with_response_limits(wire::Limits {
            bytes: MAX_REPLY,
            ..wire::DEFAULT_LIMITS
        })
        .await
        .ok()?;
    decode(&response.into_bytes())
}

fn supports(standards: &[Standard]) -> bool {
    standards.len() <= 64
        && ["ICRC-1", "ICRC-2", "ICRC-3"]
            .iter()
            .all(|required| standards.iter().any(|entry| entry.name == *required))
}

/// The controller pins the ledger principal. Matching metadata checks
/// configuration consistency only. Exclude its minting principal from use.
pub(crate) async fn profile(ledger: Principal, asset: u8) -> Option<Principal> {
    let i = asset as usize;
    let expected = *SYMBOL.get(i)?;
    let args = encode_args(()).ok()?;
    if call::<String>(ledger, "icrc1_symbol", &args).await? != expected
        || call::<u8>(ledger, "icrc1_decimals", &args).await? != DECIMALS[i]
        || call::<u128>(ledger, "icrc1_fee", &args).await? != FEE[i]
        || !supports(&call::<Vec<Standard>>(ledger, "icrc1_supported_standards", &args).await?)
    {
        return None;
    }
    let mint = call::<Option<Account>>(ledger, "icrc1_minting_account", &args).await??;
    if mint.owner == api::canister_self() || mint.subaccount.is_some_and(|s| s.len() != 32) {
        return None;
    }
    Some(mint.owner)
}

pub(crate) async fn balance(ledger: Principal, owner: Principal) -> Option<u128> {
    let args = encode_one(Account::default_of(owner)).ok()?;
    call(ledger, "icrc1_balance_of", &args).await
}

fn prepare(reserve: Principal, who: Principal, tx: &Transfer) -> Option<(&'static str, Vec<u8>)> {
    if !valid_principal(who)
        || who == reserve
        || tx.key == 0
        || tx.amount == 0
        || tx.created == 0
        || tx.asset as usize >= ASSETS
        || tx.amount.checked_add(tx.fee).is_none()
    {
        return None;
    }
    match tx.codec {
        CODEC_V1 => prepare_v1(reserve, who, tx),
        _ => None,
    }
}

// Keep the method names, Candid layouts, spender, memo and timestamp mapping
// together for this version. Never reprice an accepted transfer on a retry.
fn prepare_v1(
    reserve: Principal,
    who: Principal,
    tx: &Transfer,
) -> Option<(&'static str, Vec<u8>)> {
    let fee = Some(tx.fee);
    let memo = Some(memo(tx.key));
    let created_at_time = Some(tx.created);
    let amount = tx.amount;
    match tx.kind {
        1 if tx.destination == reserve => Some((
            "icrc2_transfer_from",
            encode_one(TransferFromArgs {
                spender_subaccount: Some(spender(tx.key).to_vec()),
                from: Account::default_of(who),
                to: Account::default_of(reserve),
                fee,
                amount,
                memo,
                created_at_time,
            })
            .ok()?,
        )),
        2 if tx.destination == who => Some((
            "icrc1_transfer",
            encode_one(TransferArg {
                from_subaccount: None,
                to: Account::default_of(who),
                fee,
                amount,
                memo,
                created_at_time,
            })
            .ok()?,
        )),
        _ => None,
    }
}

fn classify(kind: u8, reply: Option<TransferResult>) -> Outcome {
    use TransferError::*;
    match reply {
        Some(
            Ok(index)
            | Err(Duplicate {
                duplicate_of: index,
            }),
        ) => u64::try_from(index).map_or(Outcome::Unknown, Outcome::Paid),
        Some(Err(InsufficientFunds { .. })) if kind == 2 => Outcome::Deficit,
        Some(Err(
            BadFee { .. }
            | BadBurn { .. }
            | InsufficientFunds { .. }
            | TooOld
            | CreatedInFuture { .. },
        )) => Outcome::Refused,
        Some(Err(InsufficientAllowance { .. })) if kind == 1 => Outcome::Refused,
        _ => Outcome::Unknown,
    }
}

/// Use the immutable dated request every time, including after an unknown
/// transport outcome. The caller checks timing, permission and block reuse
/// in durable state. The local adapter never initiates a retry itself.
pub(crate) async fn send(ledger: Principal, who: Principal, tx: Transfer) -> Outcome {
    let Some((method, request)) = prepare(api::canister_self(), who, &tx) else {
        return Outcome::Unknown;
    };
    classify(tx.kind, call(ledger, method, &request).await)
}

#[cfg(test)]
mod tests;

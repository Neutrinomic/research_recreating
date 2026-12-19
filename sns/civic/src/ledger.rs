//! Candid is confined to the boundary with the external ledgers and CIV index.
//! Store keeps both the authorization and the exact encoded transfer for retries.
use crate::types::Network;
use candid::{CandidType, DecoderConfig, Nat};
use cdk_rsx::{Principal, call::Call, wire};
use serde::{Deserialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};

pub use crate::history::verify;

#[cdk_rsx::dto]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub id: u64,
    pub ledger: Principal,
    pub sender: Principal,
    pub from: Vec<u8>,
    pub to: Principal,
    pub sub: Vec<u8>,
    pub gross: u64,
    pub fee: u64,
    pub memo: Vec<u8>,
    pub created_at_time: u64,
    pub attempts: u32,
    pub last_attempt: u64,
    pub block: Option<u64>,
    pub failed: bool,
}

pub fn staking(owner: Principal) -> Vec<u8> {
    subaccount(b"civic/stake/v1\0", owner)
}

// SNS new_neuron_id uses the neuron-stake domain for the child. Existing
// primary accounts keep their Civic address across a retained upgrade.
pub(crate) fn child(owner: Principal, memo: u64) -> Vec<u8> {
    Sha256::new()
        .chain_update(b"\x0cneuron-stake")
        .chain_update(owner.as_slice())
        .chain_update(memo.to_be_bytes())
        .finalize()
        .to_vec()
}

// Governance's default account remains a spend-only treasury. The CIV
// ledger must pin this exact subaccount before accepting a rewarded sale.
const MINT: [u8; 32] = [0x52; 32];

pub(crate) fn mint() -> Vec<u8> {
    MINT.to_vec()
}

pub fn escrow(owner: Principal) -> Vec<u8> {
    subaccount(b"civic/swap/v1\0", owner)
}

fn subaccount(domain: &[u8], owner: Principal) -> Vec<u8> {
    Sha256::new()
        .chain_update(domain)
        .chain_update(owner.as_slice())
        .finalize()
        .to_vec()
}

#[derive(CandidType, Deserialize, Eq, PartialEq)]
struct Account {
    owner: Principal,
    subaccount: Option<Vec<u8>>,
}

fn sub(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    match bytes.len() {
        0 => Ok(None),
        32 => Ok(Some(bytes.to_vec())),
        _ => Err("ledger subaccount must be 32 bytes or empty".into()),
    }
}

#[derive(CandidType, Deserialize)]
struct TransferArg {
    from_subaccount: Option<Vec<u8>>,
    to: Account,
    amount: Nat,
    fee: Option<Nat>,
    memo: Option<Vec<u8>>,
    created_at_time: Option<u64>,
}

impl Payment {
    pub(crate) fn is_mint(&self) -> bool {
        self.from == MINT
    }

    pub(crate) fn net(&self) -> Result<u64, String> {
        if self.memo.is_empty() || self.memo.len() > 32 {
            return Err("invalid transfer memo".into());
        }
        if self.is_mint() != (self.fee == 0) {
            return Err("only a dedicated mint may have a zero fee".into());
        }
        self.gross
            .checked_sub(self.fee)
            .filter(|v| *v > 0)
            .ok_or_else(|| "payment must exceed the ledger fee".into())
    }
}

pub fn encode(p: &Payment) -> Result<Vec<u8>, String> {
    candid::encode_one(TransferArg {
        from_subaccount: sub(&p.from)?,
        to: Account {
            owner: p.to,
            subaccount: sub(&p.sub)?,
        },
        amount: p.net()?.into(),
        fee: Some(p.fee.into()),
        memo: Some(p.memo.clone()),
        created_at_time: Some(p.created_at_time),
    })
    .map_err(|_| "cannot encode ledger payment".into())
}

fn decode<T: CandidType + DeserializeOwned>(bytes: &[u8]) -> Result<T, String> {
    let mut config = DecoderConfig::new();
    config
        .set_decoding_quota(500_000)
        .set_skipping_quota(16_384)
        .set_max_type_len(128)
        .set_full_error_message(false);
    candid::decode_one_with_config(bytes, &config).map_err(|_| "invalid ledger response".into())
}

// One receipt or balance at a time. Bound raw replies before allocating in the
// callback. Limit Candid traversal separately from the RSX Wire byte budget.
pub(crate) async fn request<T: CandidType + DeserializeOwned>(
    target: Principal,
    method: &'static str,
    args: Vec<u8>,
) -> Result<T, String> {
    let reply = Call::bounded_wait(target, method)
        .with_response_limits(wire::Limits {
            bytes: 64 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(args)
        .await
        .map_err(|_| "ledger call unavailable")?;
    decode(&reply.into_bytes())
}

#[derive(CandidType, Deserialize)]
enum IndexError {
    IndexPrincipalNotSet,
    GenericError {
        error_code: Nat,
        description: String,
    },
}

/// Check the configured pair in both directions. Never follow a returned
/// principal to choose the next target or consult the index for a receipt.
pub(crate) async fn verify_index(token: Principal, index: Principal) -> Result<(), String> {
    let args = candid::encode_args(()).map_err(|_| "cannot encode index request")?;
    let result: Result<Principal, IndexError> =
        request(token, "icrc106_get_index_principal", args.clone()).await?;
    if result.ok() != Some(index) {
        return Err("ledger does not name the configured CIV index".into());
    }
    if request::<Principal>(index, "ledger_id", args).await? != token {
        return Err("CIV index names a different ledger".into());
    }
    Ok(())
}

fn narrow(n: Nat) -> Result<u64, String> {
    u64::try_from(n.0).map_err(|_| "ledger value exceeds u64".into())
}

pub async fn balance(ledger: Principal, owner: Principal, account: Vec<u8>) -> Result<u64, String> {
    let args = candid::encode_one(Account {
        owner,
        subaccount: sub(&account)?,
    })
    .map_err(|_| "cannot encode ledger account")?;
    narrow(request(ledger, "icrc1_balance_of", args).await?)
}

pub async fn fee(ledger: Principal) -> Result<u64, String> {
    let args = candid::encode_args(()).map_err(|_| "cannot encode ledger request")?;
    narrow(request(ledger, "icrc1_fee", args).await?)
}

pub(crate) async fn total_supply(ledger: Principal) -> Result<u64, String> {
    let args = candid::encode_args(()).map_err(|_| "cannot encode ledger request")?;
    narrow(request(ledger, "icrc1_total_supply", args).await?)
}

// A legacy or zero-rate launch must retain the original unused issuer.
// Matching a ledger account cannot attest the ledger's controller custody.
pub(crate) fn fixed_issuer() -> Principal {
    Principal::self_authenticating(b"civic-local-unused-mint")
}

fn check_minter(actual: Option<Account>, reward_issuer: Option<Principal>) -> Result<(), String> {
    let expected = match reward_issuer {
        Some(owner) => Account {
            owner,
            subaccount: Some(mint()),
        },
        None => Account {
            owner: fixed_issuer(),
            subaccount: None,
        },
    };
    if actual != Some(expected) {
        return Err("unexpected CIV minting account".into());
    }
    Ok(())
}

pub(crate) async fn verify_minter(
    ledger: Principal,
    reward_issuer: Option<Principal>,
) -> Result<(), String> {
    let args = candid::encode_args(()).map_err(|_| "cannot encode ledger request")?;
    check_minter(
        request(ledger, "icrc1_minting_account", args).await?,
        reward_issuer,
    )
}

fn check_supply(supply: u64, expected: u64) -> Result<(), String> {
    if supply != expected {
        return Err("unexpected CIV supply".into());
    }
    Ok(())
}

pub(crate) async fn verify_issuance(c: &Network, rewards_enabled: bool) -> Result<(), String> {
    verify_minter(c.token, rewards_enabled.then_some(c.governance)).await?;
    check_supply(total_supply(c.token).await?, c.pool + c.reserve)
}

pub(crate) async fn reward_supply(c: &Network) -> Result<u64, String> {
    if !crate::reward_parameters().enabled() {
        return Err("voting rewards disabled".into());
    }
    verify_minter(c.token, Some(c.governance)).await?;
    if decimals(c.token).await? != 8 || fee(c.token).await? != c.token_fee {
        return Err("CIV decimals or fee disagree with reward terms".into());
    }
    // Supply moves with transfer fees and confirmed mints. Only the sale
    // preflight should demand an exact match to the initial allocation.
    total_supply(c.token).await
}

pub async fn decimals(ledger: Principal) -> Result<u8, String> {
    let args = candid::encode_args(()).map_err(|_| "cannot encode ledger request")?;
    request(ledger, "icrc1_decimals", args).await
}

#[derive(CandidType, Deserialize)]
enum TransferError {
    BadFee { expected_fee: Nat },
    BadBurn { min_burn_amount: Nat },
    InsufficientFunds { balance: Nat },
    TooOld,
    CreatedInFuture { ledger_time: u64 },
    TemporarilyUnavailable,
    Duplicate { duplicate_of: Nat },
    GenericError { error_code: Nat, message: String },
}

#[derive(Debug, Eq, PartialEq)]
pub enum Outcome {
    Paid(u64),
    Declined,
    Unknown,
}

// Declined describes this attempt only. The workflow retains an earlier
// uncertain debit even if a subsequent attempt returns TooOld or BadFee.
fn classify(reply: Result<Result<Nat, TransferError>, String>) -> Outcome {
    use TransferError::*;
    match reply {
        Ok(
            Ok(index)
            | Err(Duplicate {
                duplicate_of: index,
            }),
        ) => narrow(index).map(Outcome::Paid).unwrap_or(Outcome::Unknown),
        Err(_) | Ok(Err(GenericError { .. })) => Outcome::Unknown,
        Ok(Err(
            BadFee { .. }
            | BadBurn { .. }
            | InsufficientFunds { .. }
            | TooOld
            | CreatedInFuture { .. }
            | TemporarilyUnavailable,
        )) => Outcome::Declined,
    }
}

pub async fn transfer(ledger: Principal, bytes: Vec<u8>) -> Outcome {
    classify(request(ledger, "icrc1_transfer", bytes).await)
}

#[cfg(test)]
pub(crate) fn sample() -> Payment {
    let owner = Principal::from_slice(&[42, 1]);
    Payment {
        id: 1,
        ledger: Principal::from_slice(&[2, 1]),
        sender: Principal::from_slice(&[3, 1]),
        from: escrow(owner),
        to: owner,
        sub: vec![],
        gross: 20_001,
        fee: 10_000,
        memo: vec![5; 32],
        created_at_time: 1_779_283_212_013_908_710,
        attempts: 1,
        last_attempt: 1_779_283_212_013_908_710,
        block: None,
        failed: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn genesis_checks_full_mint_identity_and_exact_supply() {
        let pinned = Principal::self_authenticating(b"civic-local-unused-mint");
        let governance = sample().sender;
        let account = |owner, subaccount| Some(Account { owner, subaccount });
        assert!(check_minter(account(pinned, None), None).is_ok());
        assert!(check_minter(None, None).is_err());
        assert!(check_minter(account(pinned, Some(vec![1; 32])), None).is_err());
        assert!(check_minter(account(Principal::anonymous(), None), None).is_err());
        assert!(check_minter(account(governance, Some(mint())), None).is_err());
        assert!(check_minter(account(governance, Some(mint())), Some(governance)).is_ok());
        for actual in [
            None,
            account(governance, None),
            account(governance, Some(vec![0; 32])),
            account(governance, Some(vec![0x52; 31])),
            account(governance, Some(staking(governance))),
            account(pinned, None),
            account(pinned, Some(mint())),
        ] {
            assert!(check_minter(actual, Some(governance)).is_err());
        }
        assert!(check_supply(10, 10).is_ok());
        for actual in [9, 11] {
            assert!(check_supply(actual, 10).is_err());
        }
    }

    #[test]
    fn child_matches_sns_stake_domain_with_big_endian_nonce() {
        let owner = Principal::from_slice(&[42, 1]);
        let nonce = 0x0123_4567_89ab_cdef;
        let sub = child(owner, nonce);
        // Independent SHA-256 vector over the length, domain, principal and memo.
        assert_eq!(
            sub,
            [
                21, 133, 2, 119, 232, 48, 40, 102, 90, 38, 70, 187, 163, 243, 177, 118, 169, 119,
                28, 170, 241, 15, 26, 68, 153, 130, 186, 111, 150, 180, 81, 91
            ]
        );
        assert_ne!(sub, child(owner, nonce + 1));
        assert_ne!(sub, child(sample().sender, nonce));
        assert_ne!(sub, staking(owner));
        assert_ne!(sub, escrow(owner));
        assert_ne!(sub, mint());
    }

    #[test]
    fn mint_is_a_zero_fee_request_from_the_dedicated_subaccount() {
        let mut p = sample();
        p.from = mint();
        assert!(encode(&p).is_err());
        p.fee = 0;
        p.sub = vec![3; 32];
        let request = encode(&p).unwrap();
        let arg: TransferArg = decode(&request).unwrap();
        assert_eq!(arg.from_subaccount, Some(vec![0x52; 32]));
        assert_eq!(arg.fee, Some(0u64.into()));
        assert_eq!(arg.amount, Nat::from(p.gross));
        assert_eq!(arg.to.owner, p.to);
        assert_eq!(arg.to.subaccount.as_ref(), Some(&p.sub));
        assert_eq!(arg.memo.as_ref(), Some(&p.memo));
        assert_eq!(arg.created_at_time, Some(p.created_at_time));
        p.attempts += 1;
        p.last_attempt += 1;
        assert_eq!(encode(&p).unwrap(), request);
        p.from.clear();
        assert!(encode(&p).is_err());
        p.from = child(p.to, 1);
        assert!(encode(&p).is_err());
    }

    #[test]
    fn original_transfer_bytes_bind_terms_but_ignore_attempt_counter() {
        let mut p = sample();
        let original = encode(&p).unwrap();
        let arg: TransferArg = decode(&original).unwrap();
        assert_eq!(arg.from_subaccount.as_ref(), Some(&p.from));
        assert_eq!(arg.to.owner, p.to);
        assert!(arg.to.subaccount.is_none());
        assert_eq!(arg.amount, Nat::from(10_001u64));
        assert_eq!(arg.fee, Some(p.fee.into()));
        assert_eq!(arg.created_at_time, Some(p.created_at_time));
        assert_eq!(arg.memo.as_ref(), Some(&p.memo));
        p.attempts += 1;
        p.last_attempt += 360_000_000_000;
        assert_eq!(encode(&p).unwrap(), original);
        p.sub = staking(p.to);
        assert_ne!(p.from, p.sub);
        assert_ne!(encode(&p).unwrap(), original);
        p.sub.pop();
        assert!(encode(&p).is_err());
        p.sub.clear();
        p.gross = p.fee;
        assert!(encode(&p).is_err());
        p.gross = 1;
        assert!(encode(&p).is_err());
    }

    #[test]
    fn only_a_conclusive_ledger_reply_resolves_a_first_attempt() {
        let outcome = |reply: Result<Nat, TransferError>| {
            classify(decode(&candid::encode_one(reply).unwrap()))
        };
        assert_eq!(outcome(Ok(0u64.into())), Outcome::Paid(0));
        assert_eq!(
            outcome(Err(TransferError::Duplicate {
                duplicate_of: 42u64.into()
            })),
            Outcome::Paid(42)
        );
        assert_eq!(
            outcome(Err(TransferError::InsufficientFunds {
                balance: 0u64.into()
            })),
            Outcome::Declined
        );
        assert_eq!(
            outcome(Err(TransferError::GenericError {
                error_code: 1u64.into(),
                message: "unsure".into()
            })),
            Outcome::Unknown
        );
        assert_eq!(outcome(Ok(u128::MAX.into())), Outcome::Unknown);
        assert_eq!(classify(decode(b"broken")), Outcome::Unknown);
        assert_eq!(classify(Err("timeout".into())), Outcome::Unknown);
    }
}

//! Peer schemas are private. Field order must match the installed pool Wire contract.
use crate::{
    SECOND,
    desk::{Command, Route},
    ledger,
};
use candid::{CandidType, Nat, encode_one};
use cdk_rsx::{Principal, api, call::Call, wire};
use serde::{Deserialize, de::DeserializeOwned};
#[cdk_rsx::dto]
pub struct Intent {
    pub id: u64,
    pub route: u8,
    pub zero_for_one: bool,
    pub amount: u64,
    pub minimum: u64,
    pub partial: bool,
    pub fee0: u64,
    pub fee1: u64,
    pub expires: u64,
    pub subaccount: Vec<u8>,
}
#[cdk_rsx::dto]
pub struct Quote {
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
    pub tick: i32,
    pub residual: u64,
    pub net: u64,
    pub sqrt: Vec<u64>,
}
#[cdk_rsx::dto]
pub struct Balance {
    pub available0: u64,
    pub available1: u64,
    pub reserved0: u64,
    pub reserved1: u64,
    pub high: u64,
}
#[cdk_rsx::dto]
pub struct Metadata {
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub fee0: u64,
    pub fee1: u64,
    pub tick: i32,
    pub sqrt: Vec<u64>,
    pub growth0: Vec<u64>,
    pub growth1: Vec<u64>,
    pub inventory0: u64,
    pub inventory1: u64,
    pub records: u64,
    pub mode: u8,
}
#[cdk_rsx::dto]
#[derive(Default)]
pub struct Leg {
    pub state: u8,
    pub gross: u64,
    pub fee: u64,
    pub block: Option<u64>,
    pub execution: Option<u64>,
}
#[cdk_rsx::dto]
#[derive(Default)]
pub struct Status {
    pub id: u64,
    pub route: u8,
    pub zero_for_one: bool,
    pub requested: u64,
    pub partial: bool,
    pub expires: u64,
    pub subaccount: Vec<u8>,
    pub minimum: u64,
    pub decision: u8,
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
    pub tick: i32,
    pub settled: bool,
    pub funding: Leg,
    pub output: Leg,
    pub refund: Leg,
}

const PEER_REPLY: wire::Limits = wire::Limits {
    bytes: 16 * 1024,
    allocation: 128 * 1024,
    nodes: 8192,
    ..wire::DEFAULT_LIMITS
};

// The decoded registry page contains up to 32 entries. At maximum principal
// widths the pinned 64-bit Wire decoder charges 231,872 traversal bytes.
// Keep byte, node, depth and all other peers' limits unchanged.
const REGISTRY_PAGE_REPLY: wire::Limits = wire::Limits {
    allocation: 256 * 1024,
    ..PEER_REPLY
};

fn call(peer: Principal, method: &'static str) -> Call<'static, 'static> {
    Call::bounded_wait(peer, method)
        .change_timeout(30)
        .with_response_limits(PEER_REPLY)
}

pub async fn metadata(r: Route) -> Option<Metadata> {
    let m: Metadata = call(r.pool, "metadata").await.ok()?.wire().ok()?;
    (m.ledger0 == r.token0
        && m.ledger1 == r.token1
        && m.sqrt.len() == 3
        && m.fee0 <= 1_000_000_000
        && m.fee1 <= 1_000_000_000)
        .then_some(m)
}
pub async fn balances(r: Route) -> Option<Balance> {
    call(r.pool, "balances").await.ok()?.wire().ok()
}
pub async fn quote(r: Route, left: bool, amount: u64) -> Option<Quote> {
    call(r.pool, "quote")
        .with_args(&(left, amount))
        .await
        .ok()?
        .wire()
        .ok()
}
pub async fn submit(r: Route, intent: Intent) -> Option<u8> {
    call(r.pool, "submit")
        .with_arg(intent)
        .await
        .ok()?
        .wire()
        .ok()
}
pub async fn operation(r: Route, id: u64) -> Option<Status> {
    call(r.pool, "operation")
        .with_arg(id)
        .await
        .ok()?
        .wire()
        .ok()
}
pub async fn progress(r: Route, id: u64, leg: u8, state: u8) {
    if state == 3 {
        let _ = call(r.pool, "reconcile").with_args(&(id, leg)).await;
    } else if matches!(state, 1 | 7) {
        let _ = call(r.pool, "resume").with_arg(id).await;
    }
}
pub async fn reconcile_at(r: Route, id: u64, leg: u8, block: u64) -> bool {
    let response = call(r.pool, "reconcile_at")
        .with_args(&(id, leg, block))
        .await;
    response.ok().and_then(|r| r.wire().ok()).unwrap_or(false)
}

#[derive(CandidType)]
struct Account {
    owner: Principal,
    subaccount: Option<[u8; 32]>,
}
fn wallet(owner: Principal) -> Account {
    Account {
        owner,
        subaccount: None,
    }
}
#[derive(CandidType)]
struct Approve {
    from_subaccount: Option<[u8; 32]>,
    spender: Account,
    amount: Nat,
    expected_allowance: Option<Nat>,
    expires_at: Option<u64>,
    fee: Option<Nat>,
    memo: Option<[u8; 24]>,
    created_at_time: Option<u64>,
}
#[derive(CandidType, Deserialize)]
enum ApprovalError {
    BadFee { expected_fee: Nat },
    InsufficientFunds { balance: Nat },
    AllowanceChanged { current_allowance: Nat },
    Expired { ledger_time: u64 },
    TooOld,
    CreatedInFuture { ledger_time: u64 },
    Duplicate { duplicate_of: Nat },
    TemporarilyUnavailable,
    GenericError { error_code: Nat, message: String },
}
#[derive(CandidType)]
struct Grant {
    account: Account,
    spender: Account,
}
#[derive(CandidType, Deserialize)]
struct Allowance {
    allowance: Nat,
    expires_at: Option<u64>,
}

async fn read<R: CandidType + DeserializeOwned>(
    peer: Principal,
    method: &'static str,
    data: Vec<u8>,
) -> Option<R> {
    let bytes = call(peer, method)
        .take_raw_args(data)
        .await
        .ok()?
        .into_bytes();
    let mut limits = candid::DecoderConfig::new();
    limits
        .set_decoding_quota(128 * 1024)
        .set_max_header_len(4096)
        .set_max_type_len(128)
        .set_skipping_quota(0)
        .set_full_error_message(false);
    candid::utils::decode_one_with_config(&bytes, &limits).ok()
}
pub async fn balance(
    token: Principal,
    owner: Principal,
    subaccount: Option<[u8; 32]>,
) -> Option<u64> {
    let data = encode_one(Account { owner, subaccount }).ok()?;
    read::<Nat>(token, "icrc1_balance_of", data)
        .await?
        .0
        .try_into()
        .ok()
}
pub async fn fee(token: Principal) -> Option<u64> {
    read::<Nat>(token, "icrc1_fee", b"DIDL\0\0".to_vec())
        .await?
        .0
        .try_into()
        .ok()
}
fn memo(id: u64) -> [u8; 24] {
    let mut bytes = [0; 24];
    bytes[..16].copy_from_slice(b"rsx-fee-action-1");
    bytes[16..].copy_from_slice(&id.to_be_bytes());
    bytes
}
pub fn transfer(c: Command, r: Route) -> ledger::Transfer {
    let owner = api::canister_self();
    ledger::Transfer {
        ledger: r.token(c.side),
        pool: owner,
        owner: c.recipient,
        kind: 2,
        subaccount: (c.kind == crate::CONVERT).then(|| ledger::staged(owner)),
        amount: c.sent_amount,
        fee: c.fee(c.side),
        memo: memo(c.id),
        created_at: c.sent_at,
    }
}
pub async fn approve(c: Command, r: Route) -> ledger::Outcome {
    let args = Approve {
        from_subaccount: None,
        spender: wallet(r.pool),
        // Limit approval to a single pull including its transfer fee.
        amount: c.sent_amount.into(),
        expected_allowance: Some(0u64.into()),
        expires_at: Some(c.sent_at.saturating_add(600 * SECOND)),
        fee: Some(c.fee(c.side).into()),
        memo: Some(memo(c.id)),
        created_at_time: Some(c.sent_at),
    };
    let Ok(data) = encode_one(args) else {
        return ledger::Outcome::Unknown;
    };
    match read::<Result<Nat, ApprovalError>>(r.token(c.side), "icrc2_approve", data).await {
        Some(Ok(n)) => {
            n.0.try_into()
                .map_or(ledger::Outcome::Unknown, ledger::Outcome::Paid)
        }
        Some(Err(ApprovalError::Duplicate { .. })) | None => ledger::Outcome::Unknown,
        Some(Err(_)) => ledger::Outcome::Refused,
    }
}
// The only spender is the configured pool. An exact live approval suffices
// to let it attempt a pull. Its presence does not identify a ledger block.
pub async fn exact_grant(c: Command, r: Route) -> bool {
    let Ok(data) = encode_one(Grant {
        account: wallet(api::canister_self()),
        spender: wallet(r.pool),
    }) else {
        return false;
    };
    let Some(a) = read::<Allowance>(r.token(c.side), "icrc2_allowance", data).await else {
        return false;
    };
    a.allowance == c.sent_amount
        && a.expires_at == Some(c.sent_at.saturating_add(600 * SECOND))
        && a.expires_at.is_some_and(|t| t > api::time())
}

#[cfg_attr(test, derive(serde::Serialize, Debug, PartialEq))]
#[derive(Deserialize)]
pub struct Entry {
    pub id: Principal,
    pub creation: u64,
    pub phase: u8,
    pub hash: Vec<u8>,
    pub creator: Principal,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub tier: u32,
    pub spacing: i32,
}
pub type Listing = Result<Vec<Entry>, u8>;
async fn pool_page(registry: Principal, after: u64, limit: u8) -> Listing {
    call(registry, "pools")
        .with_response_limits(REGISTRY_PAGE_REPLY)
        .with_args(&(3u8, after, limit))
        .await
        .map_err(|_| crate::PEER)?
        .wire()
        .map_err(|_| crate::DENIED)
}

pub async fn pools(registry: Principal) -> Listing {
    let rows = pool_page(registry, 0, crate::desk::MAX as u8).await?;
    if rows.len() > crate::desk::MAX {
        return Err(crate::LIMIT);
    }
    if rows.iter().any(|e| {
        e.hash.len() != 32
            || e.spacing <= 0
            || e.creator == Principal::anonymous()
            || [e.id, e.ledger0, e.ledger1].contains(&api::canister_self())
    }) {
        return Err(crate::DENIED);
    }
    // A longer remote page sequence is never treated as a complete snapshot.
    if rows.len() == crate::desk::MAX
        && !pool_page(registry, rows[crate::desk::MAX - 1].creation, 1)
            .await?
            .is_empty()
    {
        return Err(crate::LIMIT);
    }
    Ok(rows)
}

#[allow(dead_code)]
#[derive(Deserialize)]
pub struct PoolTerms {
    pub registry: Principal,
    pub creation: u64,
    pub creator: Principal,
    pub retired: bool,
    pub fee_ppm: u32,
    pub spacing: i32,
    pub active: Vec<u64>,
    pub orders: bool,
    pub receiver: Principal,
    pub epoch: u64,
    pub role: u8,
    pub can_deposit: bool,
    pub can_exit: bool,
    pub protocol0: u64,
    pub protocol1: u64,
    pub next_request: u64,
    pub remaining: u64,
}
pub async fn terms(pool: Principal) -> Option<PoolTerms> {
    call(pool, "pool_terms").await.ok()?.wire().ok()
}
pub async fn discharge(pool: Principal) {
    // The pool owns the cadence and destination. Read balances afterwards
    // even on refusal or a missing callback. The call alone proves no receipt.
    let _ = call(pool, "collect_protocol").await;
}

#[cfg(test)]
mod page_limits;

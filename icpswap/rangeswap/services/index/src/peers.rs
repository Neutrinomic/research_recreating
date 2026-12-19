//! Wire peers. Keep the field order identical to the pool and registry.
use super::{Token, valid};
use candid::{CandidType, DecoderConfig};
use cdk_rsx::{Principal, call::Call, wire};
use cdk_rsx_engine_nyxus::NyxusData;
use serde::de::DeserializeOwned;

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

#[cdk_rsx::dto]
pub struct PositionDetail {
    pub id: u64,
    pub owner: Principal,
    pub approved: Principal,
    pub approval_version: u64,
    pub lower: i32,
    pub upper: i32,
    pub liquidity: Vec<u64>,
    pub principal0: u64,
    pub principal1: u64,
    pub income0: u64,
    pub income1: u64,
    pub order: u64,
    pub state: u8,
    pub limit: i32,
    pub upper_order: bool,
    pub placed: u64,
}

#[cdk_rsx::dto]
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

#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, NyxusData)]
pub struct FillRecord {
    pub zero_for_one: bool,
    pub requested: u64,
    pub effective: u64,
    pub minimum: u64,
    pub swap_fee: u64,
    pub residual: u64,
    pub gross: u64,
}

#[cdk_rsx::dto]
pub struct ActivityStatus {
    pub configured: bool,
    pub consumer: bool,
    pub count: u64,
    pub confirmed: u64,
    pub pending: bool,
    pub last: Option<FillRecord>,
    pub incoming: u64,
    pub outgoing: u64,
    pub attempts: u64,
}
fn call(peer: Principal, method: &'static str) -> Call<'static, 'static> {
    Call::bounded_wait(peer, method)
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 16 * 1024,
            allocation: 128 * 1024,
            nodes: 8192,
            ..wire::DEFAULT_LIMITS
        })
}
pub async fn metadata(pool: Principal) -> Option<Metadata> {
    call(pool, "metadata").await.ok()?.wire().ok()
}
pub async fn terms(pool: Principal) -> Option<PoolTerms> {
    call(pool, "pool_terms").await.ok()?.wire().ok()
}
pub async fn entry(registry: Principal, a: Principal, b: Principal, tier: u32) -> Option<Entry> {
    call(registry, "get_pool")
        .with_args(&(a, b, tier))
        .await
        .ok()?
        .wire()
        .ok()?
}
pub async fn ids(pool: Principal, owner: Principal, after: u64, limit: u8) -> Option<Vec<u64>> {
    let ids: Vec<u64> = call(pool, "positions")
        .with_args(&(owner, after, limit))
        .await
        .ok()?
        .wire()
        .ok()?;
    (ids.len() <= usize::from(limit)
        && ids.first().is_none_or(|id| *id > after)
        && ids.windows(2).all(|pair| pair[0] < pair[1]))
    .then_some(ids)
}
pub async fn position(pool: Principal, id: u64) -> Option<PositionDetail> {
    let row: PositionDetail = call(pool, "position")
        .with_arg(id)
        .await
        .ok()?
        .wire()
        .ok()?;
    (row.id == id
        && valid(row.owner)
        && row.lower < row.upper
        && row.liquidity.len() == 2
        && row.liquidity != [0, 0])
    .then_some(row)
}
pub async fn status(pool: Principal) -> Option<ActivityStatus> {
    call(pool, "activity_status").await.ok()?.wire().ok()
}
pub async fn fill(pool: Principal, sequence: u64) -> Option<FillRecord> {
    call(pool, "activity_record")
        .with_arg(sequence)
        .await
        .ok()?
        .wire()
        .ok()?
}

async fn icrc<T: CandidType + DeserializeOwned>(
    ledger: Principal,
    method: &'static str,
) -> Option<T> {
    let bytes = call(ledger, method)
        .take_raw_args(b"DIDL\0\0".to_vec())
        .await
        .ok()?
        .into_bytes();
    let mut limits = DecoderConfig::new();
    limits
        .set_decoding_quota(128 * 1024)
        .set_max_header_len(4096)
        .set_max_type_len(128)
        .set_skipping_quota(0)
        .set_full_error_message(false);
    candid::utils::decode_one_with_config(&bytes, &limits).ok()
}
pub async fn token(id: Principal, authority: crate::operators::Permit) -> Option<Token> {
    let name: String = icrc(id, "icrc1_name").await?;
    authority.current()?;
    let symbol: String = icrc(id, "icrc1_symbol").await?;
    authority.current()?;
    if !displayable(&name, 128) || !displayable(&symbol, 32) {
        return None;
    }
    let decimals = icrc(id, "icrc1_decimals").await?;
    Some(Token {
        id,
        name,
        symbol,
        decimals,
    })
}
pub(crate) fn displayable(s: &str, bound: usize) -> bool {
    !s.trim().is_empty() && s.len()<=bound && !s.chars().any(|c| c.is_control() ||
        matches!(c,'\u{061c}'|'\u{200e}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}

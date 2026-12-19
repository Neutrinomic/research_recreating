//! A read-only view of registered RangeSwap pools. Wallet previews have no custody or transfer authority.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]
#![feature(arbitrary_self_types_pointers)]
mod consent;
mod directory;
mod operators;
mod peers;
mod root;

use cdk_rsx::{Principal, api};
use directory::{Data, FILLS, Observation, Row, Source};
use operators::Permit;
use peers::{FillRecord, Metadata, PoolTerms};

const BATCH: u8 = 8;
const ANONYMOUS: Principal = Principal::anonymous();

#[cdk_rsx::dto]
pub struct OwnerPage {
    pub owner: Principal,
    pub pools: Vec<Principal>,
    pub examined: u8,
    pub next: Option<Principal>,
}
#[cdk_rsx::dto]
pub struct Token {
    pub id: Principal,
    pub name: String,
    pub symbol: String,
    pub decimals: u8,
}
#[cdk_rsx::dto]
pub struct Display {
    pub pool: Principal,
    pub registry: Principal,
    pub creation: u64,
    pub creator: Principal,
    pub token0: Token,
    pub token1: Token,
    pub fee_ppm: u32,
    pub spacing: i32,
    pub tick: i32,
    pub sqrt: Vec<u64>,
    pub active: Vec<u64>,
    pub fee0: u64,
    pub fee1: u64,
    pub mode: u8,
    pub orders: bool,
    pub retired: bool,
    pub records: u64,
    pub high_water: u64,
    pub labels_at: u64,
    pub observed_at: u64,
    pub published: Option<u64>,
    pub published_at: u64,
    pub positions: u64,
    pub cursor: u64,
    pub dirty: bool,
}
#[cdk_rsx::dto]
pub struct Item {
    pub sequence: u64,
    pub fill: FillRecord,
}
#[cdk_rsx::dto]
pub struct Totals {
    pub count: u64,
    pub observed_count: u64,
    pub observed_at: u64,
    pub saved: u64,
    pub input0: Vec<u64>,
    pub input1: Vec<u64>,
    pub output0: Vec<u64>,
    pub output1: Vec<u64>,
    pub fees0: Vec<u64>,
    pub fees1: Vec<u64>,
}
#[cdk_rsx::dto]
pub struct FillCapacity {
    pub count: u64,
    pub observed_count: u64,
    pub observed_at: u64,
    pub observed_backlog: u64,
    pub pool_limit: u64,
    pub reserved_prefix: u64,
    pub reserved_remaining: u64,
    pub shared_limit: u64,
    pub shared_remaining: u64,
    pub remaining: u64,
    pub catalog_limit: u64,
    pub catalog_count: u64,
}
fn valid(id: Principal) -> bool {
    id != ANONYMOUS && id != Principal::management_canister()
}
fn inspect<R>(f: impl FnOnce(&Data) -> R) -> R {
    root::read(|a| a.directory().inspect(f))
}
fn apply<R>(f: impl FnOnce(&mut Data) -> R) -> R {
    root::with(|a| a.directory().apply(f))
}

fn source(pool: Principal, m: &Metadata, t: &PoolTerms) -> Option<Source> {
    if !valid(m.ledger0)
        || !valid(m.ledger1)
        || m.ledger0 == m.ledger1
        || [m.ledger0, m.ledger1].contains(&pool)
        || t.epoch == 0
        || !matches!(
            (t.fee_ppm, t.spacing),
            (500, 10) | (3000, 60) | (10000, 200)
        )
        || m.mode > 2
        || m.sqrt.len() != 3
        || m.sqrt == [0, 0, 0]
        || t.active.len() != 2
    {
        return None;
    }
    Some(Source {
        pool,
        registry: t.registry,
        creation: t.creation,
        creator: t.creator,
        ledger0: m.ledger0,
        ledger1: m.ledger1,
        fee_ppm: t.fee_ppm,
        spacing: t.spacing,
    })
}
fn observe(s: Source, m: Metadata, t: PoolTerms, at: u64) -> Option<Observation> {
    if s != source(s.pool, &m, &t)? {
        return None;
    }
    Some(Observation {
        source: s,
        tick: m.tick,
        sqrt: m.sqrt.try_into().ok()?,
        active: t.active.try_into().ok()?,
        fee0: m.fee0,
        fee1: m.fee1,
        mode: m.mode,
        orders: t.orders,
        retired: t.retired,
        records: m.records,
        observed_at: at,
    })
}
fn same(s: Source, m: &Metadata) -> bool {
    m.ledger0 == s.ledger0 && m.ledger1 == s.ledger1
}
async fn admit(pool: Principal, registry: Principal) -> Option<bool> {
    let authority = Permit::controller()?;
    if !valid(pool) || pool == registry || !inspect(|d| d.has_slot_for(pool)) {
        return None;
    }
    let first = peers::metadata(pool).await?;
    authority.current()?;
    let t = peers::terms(pool).await?;
    authority.current()?;
    let s = source(pool, &first, &t)?;
    if s.registry != registry || t.retired {
        return None;
    }
    if registry == ANONYMOUS {
        if s.creation != 0 || s.creator != ANONYMOUS {
            return None;
        }
    } else {
        if !valid(registry) || s.creation == 0 || !valid(s.creator) {
            return None;
        }
        let entry = peers::entry(registry, s.ledger0, s.ledger1, s.fee_ppm).await?;
        authority.current()?;
        if entry.phase != 3
            || entry.id != pool
            || entry.creation != s.creation
            || entry.creator != s.creator
            || entry.ledger0 != s.ledger0
            || entry.ledger1 != s.ledger1
            || entry.tier != s.fee_ppm
            || entry.spacing != s.spacing
            || entry.hash.len() != 32
        {
            return None;
        }
    }
    let a = peers::token(s.ledger0, authority).await?;
    authority.current()?;
    let b = peers::token(s.ledger1, authority).await?;
    authority.current()?;
    let last = peers::metadata(pool).await?;
    authority.current()?;
    if first.records != last.records {
        return None;
    }
    let m = observe(s, last, t, api::time())?;
    Some(apply(|d| d.register(m, a, b)))
}
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn register(pool: Principal, registry: Principal) -> bool {
    admit(pool, registry).await.unwrap_or(false)
}
#[cdk_rsx::query]
fn pools(after: Option<Principal>, limit: u8) -> Vec<Principal> {
    inspect(|d| d.list(after, limit))
}
#[cdk_rsx::query]
fn metadata(pool: Principal) -> Option<Display> {
    inspect(|d| Some(d.get(pool)?.display()))
}
#[cdk_rsx::query]
fn get_pool(a: Principal, b: Principal, tier: u32) -> Option<Display> {
    inspect(|d| Some(d.resolve(a, b, tier)?.display()))
}
#[cdk_rsx::query]
fn get_user_pools(owner: Principal) -> Vec<Principal> {
    inspect(|d| d.user_pools(owner))
}
#[cdk_rsx::query]
fn owner_pools_page(owner: Principal, after: Option<Principal>, limit: u8) -> Option<OwnerPage> {
    inspect(|d| d.owner_page(owner, after, limit))
}
#[cdk_rsx::query]
fn positions(
    pool: Principal,
    owner: Principal,
    revision: u64,
    after: u64,
    limit: u8,
) -> Option<Vec<Row>> {
    inspect(|d| d.get(pool)?.snapshot.page(owner, revision, after, limit))
}
#[cdk_rsx::update]
fn follow(pool: Principal, show: bool) -> bool {
    apply(|d| d.follow(api::msg_caller(), pool, show))
}
async fn checked_remove(owner: Principal, pool: Principal) -> Option<bool> {
    let (s, version) = apply(|d| d.begin_remove(owner, pool, api::time()))?;
    let m = peers::metadata(pool).await?;
    if !same(s, &m) || !peers::ids(pool, owner, 0, 1).await?.is_empty() {
        return None;
    }
    let last = peers::metadata(pool).await?;
    if !same(s, &last) || m.records != last.records {
        return None;
    }
    Some(apply(|d| d.remove(owner, pool, version, m.records)))
}
#[cdk_rsx::update]
async fn remove_if_empty(pool: Principal) -> bool {
    checked_remove(api::msg_caller(), pool)
        .await
        .unwrap_or(false)
}

async fn scan(pool: Principal, limit: u8) -> Option<bool> {
    let authority = Permit::capture()?;
    if !(1..=BATCH).contains(&limit) {
        return None;
    }
    let (previous, generation, cursor) = inspect(|d| {
        let p = d.get(pool)?;
        Some((p.latest, p.snapshot.generation, p.snapshot.cursor))
    })?;
    let m = peers::metadata(pool).await?;
    authority.current()?;
    if !same(previous.source, &m) || m.records < previous.records {
        return None;
    }
    let after = if previous.records == m.records {
        cursor
    } else {
        0
    };
    let t = peers::terms(pool).await?;
    authority.current()?;
    let ids = peers::ids(pool, ANONYMOUS, after, limit).await?;
    authority.current()?;
    let last = ids.len() < usize::from(limit);
    let mut rows = Vec::with_capacity(ids.len());
    for id in ids {
        rows.push(peers::position(pool, id).await?.into());
        authority.current()?;
    }
    let end = peers::metadata(pool).await?;
    authority.current()?;
    if m.records != end.records {
        return None;
    }
    let current = observe(previous.source, end, t, api::time())?;
    authority.current()?;
    Some(apply(|d| {
        d.get_mut(pool)
            .is_some_and(|p| p.commit_page(generation, current, after, rows, last))
    }))
}
#[cdk_rsx::update(guard=operators::guard)]
async fn refresh(pool: Principal, limit: u8) -> bool {
    scan(pool, limit).await.unwrap_or(false)
}

async fn collect(pool: Principal, limit: u8) -> Option<bool> {
    let authority = Permit::capture()?;
    if !(1..=BATCH).contains(&limit) {
        return None;
    }
    let (s, base, high_water) = inspect(|d| {
        let p = d.get(pool)?;
        Some((p.latest.source, p.feed.count(), p.high_water))
    })?;
    let m = peers::metadata(pool).await?;
    authority.current()?;
    let t = peers::terms(pool).await?;
    authority.current()?;
    if s != source(pool, &m, &t)? || m.records < high_water {
        return None;
    }
    let status = peers::status(pool).await?;
    authority.current()?;
    let observed_at = api::time();
    if status.consumer
        || !(base..=FILLS).contains(&status.count)
        || status.last.is_some() != (status.count != 0)
    {
        return None;
    }
    // Compare the boundary record on every reconnect. If the pool reports
    // different data at the same sequence, preserve the original prefix.
    let boundary = if base == 0 {
        None
    } else if status.count == base {
        status.last
    } else {
        Some(peers::fill(pool, base).await?)
    };
    authority.current()?;
    let room = inspect(|d| {
        if !d.get(pool)?.feed.matches_boundary(base, boundary) {
            return None;
        }
        Some(d.capacity(pool)?.remaining)
    })?;
    if room == 0 && base < status.count {
        return None;
    }
    let mut items = Vec::new();
    let end = status.count.min(base + room.min(u64::from(limit)));
    for sequence in base + 1..=end {
        let fill = peers::fill(pool, sequence).await?;
        authority.current()?;
        if sequence == status.count && status.last != Some(fill) {
            return None;
        }
        items.push(Item { sequence, fill });
    }
    authority.current()?;
    Some(apply(|d| {
        d.import_page(pool, base, status.count, observed_at, m.records, items)
    }))
}
#[cdk_rsx::update(guard=operators::guard)]
async fn ingest(pool: Principal, limit: u8) -> bool {
    collect(pool, limit).await.unwrap_or(false)
}
#[cdk_rsx::query]
fn fill_capacity(pool: Principal) -> Option<FillCapacity> {
    inspect(|d| d.capacity(pool))
}
#[cdk_rsx::query]
fn totals(pool: Principal) -> Option<Totals> {
    inspect(|d| Some(d.get(pool)?.feed.totals()))
}
#[cdk_rsx::query]
fn activity(pool: Principal, after: u64, limit: u8) -> Vec<Item> {
    inspect(|d| {
        d.get(pool)
            .map_or_else(Vec::new, |p| p.feed.page(after, limit))
    })
}
#[cdk_rsx::query]
fn pending(pool: Principal, limit: Option<u8>) -> Vec<Item> {
    inspect(|d| {
        d.get(pool).map_or_else(Vec::new, |p| {
            p.feed.page(p.feed.saved, limit.unwrap_or(100))
        })
    })
}
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn acknowledge(pool: Principal, sequence: u64) -> bool {
    apply(|d| {
        d.get_mut(pool)
            .is_some_and(|p| p.feed.acknowledge(sequence))
    })
}

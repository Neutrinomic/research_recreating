//! A replacement that cancelled its parent has one permanent result,
//! even if the new placement was refused. Legacy cancellations supply
//! no refusal terms. Never infer a new receipt during conversion.
pub(crate) use super::v9::{
    Archive, Closed, Direct, OpenStage, Partial, Pool, PoolMove, Print, Seal, Stage,
};
use super::{v1, v2, v3, v4, v5, v6, v7, v8, v9};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

/// Indexed by (owner seat, successor key). Code zero means the successor
/// was placed. Any recorded nonzero code is a refusal after cancellation.
#[repr(C)]
#[derive(NyxusData, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Replacement {
    pub(in crate::venue) rule: u8,
    pub(in crate::venue) old_key: u64,
    pub(in crate::venue) asset: u8,
    pub(in crate::venue) side: u8,
    pub(in crate::venue) amount: u128,
    pub(in crate::venue) price: u128,
    pub(in crate::venue) deadline_ns: u64,
    pub(in crate::venue) code: u8,
    pub(in crate::venue) revision: u64,
    pub(in crate::venue) when_ns: u64,
}

#[repr(C)]
#[derive(NyxusData)]
pub(crate) struct Data {
    pub(in crate::venue) economy: v1::Data,
    pub(in crate::venue) hard_deadline: u64,
    pub(in crate::venue) replaced_key: [u64; 128],
    pub(crate) archive: Archive,
    pub(in crate::venue) direct: Map<(u8, u64), Direct>,
    pub(in crate::venue) partial: Map<(u8, u64), Partial>,
    /// (seat, request key) and (seat, private ordinal) respectively.
    pub(in crate::venue) stages: Map<(u8, u64), Stage>,
    pub(in crate::venue) stage_keys: Map<(u8, u64), u64>,
    pub(in crate::venue) stage_totals: [u64; 16],
    pub(in crate::venue) stage_head: u64,
    pub(in crate::venue) pending: [OpenStage; 128],
    pub(in crate::venue) stage_count: u8,
    /// Each waiting limit may need a second decision to close the remainder.
    /// This count is checked against the bounded active prefix at rebind.
    pub(in crate::venue) waiting_limits: u8,
    pub(in crate::venue) seals: Map<(u8, u64), Seal>,
    pub(in crate::venue) seal_counts: [u16; 16],
    pub(in crate::venue) pools: Map<u64, Pool>,
    /// (seat, request key) and (seat, creation ordinal) respectively.
    pub(in crate::venue) pool_keys: Map<(u8, u64), PoolMove>,
    pub(in crate::venue) pool_ids: Map<(u8, u8), u64>,
    pub(in crate::venue) pool_counts: [u8; 16],
    pub(in crate::venue) pool_closures: [u16; 16],
    pub(in crate::venue) pool_head: u64,
    pub(in crate::venue) funded_pools: u16,
    /// Sum of pool cash in native ckUSDC atoms, outside wallet free cash.
    pub(in crate::venue) pool_cash: u128,
    pub(in crate::venue) replacements: Map<(u8, u64), Replacement>,
    /// Independent per-code totals for rebind. One decision per accepted action.
    pub(in crate::venue) replacement_counts: [u32; 13],
}

#[cdk_rsx_store::memory(
    owner = crate::venue,
    sources = [include_str!("../../state.rs"), include_str!("../../spot.rs"),
               include_str!("../../spot/query/deadlines.rs")]
)]
pub(crate) struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(
        &KEY,
        convert(
            v1::Data::default(),
            None,
            [0; 128],
            None,
            Map::new(),
            Map::new(),
        )?,
    )
}

fn convert(
    economy: v1::Data,
    saved_deadline: Option<u64>,
    replaced_key: [u64; 128],
    saved_archive: Option<Archive>,
    direct: Map<(u8, u64), Direct>,
    partial: Map<(u8, u64), Partial>,
) -> Result<Data> {
    let count = checked_head(&economy, &replaced_key)?;
    let hard_deadline = economy.books.hard_deadline();
    if saved_deadline.is_some_and(|old| old != hard_deadline) {
        return Err(Error::Conversion);
    }
    // Only v1 and v2 have contiguous slot IDs. Move v3+ indexes, v4+
    // direct receipts and v5 paired receipts intact, without scanning them.
    Ok(Data {
        economy,
        hard_deadline,
        replaced_key,
        archive: saved_archive.unwrap_or_else(|| Archive::empty(count)),
        direct,
        partial,
        stages: Map::new(),
        stage_keys: Map::new(),
        stage_totals: [0; 16],
        stage_head: 0,
        pending: [OpenStage::default(); 128],
        stage_count: 0,
        waiting_limits: 0,
        seals: Map::new(),
        seal_counts: [0; 16],
        pools: Map::new(),
        pool_keys: Map::new(),
        pool_ids: Map::new(),
        pool_counts: [0; 16],
        pool_closures: [0; 16],
        pool_head: 0,
        funded_pools: 0,
        pool_cash: 0,
        replacements: Map::new(),
        replacement_counts: [0; 13],
    })
}

fn checked_head(economy: &v1::Data, parents: &[u64; 128]) -> Result<u64> {
    let count = economy.head_order();
    if count > 128 || parents[count as usize..].iter().any(|key| *key != 0) {
        return Err(Error::Conversion);
    }
    Ok(count)
}

// Convert each retained owner directly. Never install an intermediate version.
macro_rules! migrate {
    ($name:ident, $source:ident, |$d:ident| $convert:expr) => {
        pub(crate) fn $name<'s>(
            u: &Upgrade<'s>,
            source: Detached<'s, $source::Memory>,
        ) -> Result<Detached<'s, Memory>> {
            u.convert(
                source,
                &$source::KEY,
                &KEY,
                |_, $d| $convert,
                |_, _, _| Ok(()),
            )
        }
    };
}

migrate!(migrate_v1, v1, |d| convert(
    d,
    None,
    [0; 128],
    None,
    Map::new(),
    Map::new()
));
migrate!(migrate_v2, v2, |d| convert(
    d.economy,
    Some(d.hard_deadline),
    d.replaced_key,
    None,
    Map::new(),
    Map::new()
));
migrate!(migrate_v3, v3, |d| convert(
    d.economy,
    Some(d.hard_deadline),
    d.replaced_key,
    Some(d.archive),
    Map::new(),
    Map::new()
));
migrate!(migrate_v4, v4, |d| convert(
    d.economy,
    Some(d.hard_deadline),
    d.replaced_key,
    Some(d.archive),
    d.direct,
    Map::new()
));
migrate!(migrate_v5, v5, |d| convert(
    d.economy,
    Some(d.hard_deadline),
    d.replaced_key,
    Some(d.archive),
    d.direct,
    d.partial
));

// v6 only admitted short FOK orders. v7 permits short and extended
// authorizations for both FOK and limit. Validate the original policy and
// protected journal count before moving the queue. Rebind separately checks
// the customer indexes, timing and wallet holds.
fn checked_stages(
    stages: &Map<(u8, u64), Stage>,
    pending: &[OpenStage; 128],
    count: u8,
    expected: u8,
    extended: bool,
) -> Result<()> {
    let live = pending.get(..usize::from(count)).ok_or(Error::Conversion)?;
    let mut limits = 0;
    for row in live {
        let ticket = stages.get(&(row.owner, row.key)).ok_or(Error::Conversion)?;
        match ticket.status {
            1 => (),
            33 if extended => (),
            17 | 49 if extended => limits += 1,
            _ => return Err(Error::Conversion),
        }
    }
    if limits != expected {
        return Err(Error::Conversion);
    }
    Ok(())
}

macro_rules! staged {
    ($d:ident, $limits:expr, $extended:expr, $seals:expr, $counts:expr) => {{
        checked_head(&$d.economy, &$d.replaced_key)?;
        checked_stages(&$d.stages, &$d.pending, $d.stage_count, $limits, $extended)?;
        Ok(Data {
            economy: $d.economy,
            hard_deadline: $d.hard_deadline,
            replaced_key: $d.replaced_key,
            archive: $d.archive,
            direct: $d.direct,
            partial: $d.partial,
            stages: $d.stages,
            stage_keys: $d.stage_keys,
            stage_totals: $d.stage_totals,
            stage_head: $d.stage_head,
            pending: $d.pending,
            stage_count: $d.stage_count,
            waiting_limits: $limits,
            seals: $seals,
            seal_counts: $counts,
            pools: Map::new(),
            pool_keys: Map::new(),
            pool_ids: Map::new(),
            pool_counts: [0; 16],
            pool_closures: [0; 16],
            pool_head: 0,
            funded_pools: 0,
            pool_cash: 0,
            replacements: Map::new(),
            replacement_counts: [0; 13],
        })
    }};
}

migrate!(migrate_v6, v6, |d| staged!(
    d,
    0,
    false,
    Map::new(),
    [0; 16]
));
migrate!(migrate_v7, v7, |d| staged!(
    d,
    d.waiting_limits,
    true,
    Map::new(),
    [0; 16]
));

// The v8 closure index moves intact. Check its bounded count before the
// transfer. Rebind validates owners, exact terms and retired transfer keys.
fn checked_seals(counts: &[u16; 16], seals: &Map<(u8, u64), Seal>) -> Result<()> {
    if counts.iter().any(|&count| count > 128)
        || counts.iter().map(|&n| usize::from(n)).sum::<usize>() != seals.len()
    {
        return Err(Error::Conversion);
    }
    Ok(())
}

fn from_v8(d: v8::Data) -> Result<Data> {
    checked_seals(&d.seal_counts, &d.seals)?;
    staged!(d, d.waiting_limits, true, d.seals, d.seal_counts)
}

migrate!(migrate_v8, v8, |d| from_v8(d));

// Check the fixed counters and at most 16 × 64 pool rows. The full receipt
// and private journal checks run once at rebind, with the retired key index.
fn checked_pools(d: &v9::Data) -> Option<()> {
    let seats = usize::from(d.economy.count);
    if seats > d.pool_counts.len()
        || d.pool_head > 1024
        || d.pool_head as usize != d.pools.len()
        || d.pool_ids.len() != d.pools.len()
        || d.pool_keys.len() as u64 > d.economy.revision
        || d.economy.revision.checked_add(u64::from(d.funded_pools))? > crate::history::MAX_RECORDS
        || d.pool_closures.iter().any(|&n| n > 128)
        || d.pool_closures[seats..].iter().any(|&n| n != 0)
    {
        return None;
    }
    let mut counts = [0u8; 16];
    let mut funded = 0u16;
    let mut cash = 0u128;
    for id in 1..=d.pool_head {
        let p = d.pools.get(&id)?;
        if p.owner == 0 || p.owner > d.economy.count || p.created_key == 0 {
            return None;
        }
        let count = &mut counts[usize::from(p.owner - 1)];
        *count = count.checked_add(1)?;
        let creation = d.pool_keys.get(&(p.owner, p.created_key))?;
        if *count > 64
            || d.pool_ids.get(&(p.owner, *count)) != Some(&id)
            || (creation.op, creation.pool_id) != (1, id)
        {
            return None;
        }
        cash = cash.checked_add(p.cash)?;
        funded += u16::from(p.cash != 0);
    }
    let closed = d
        .pool_closures
        .iter()
        .map(|&n| usize::from(n))
        .sum::<usize>();
    (counts == d.pool_counts
        && cash == d.pool_cash
        && funded == d.funded_pools
        && d.pool_keys.len() >= closed + d.pools.len() + usize::from(funded))
    .then_some(())
}

fn from_v9(d: v9::Data) -> Result<Data> {
    checked_head(&d.economy, &d.replaced_key)?;
    checked_stages(&d.stages, &d.pending, d.stage_count, d.waiting_limits, true)?;
    checked_seals(&d.seal_counts, &d.seals)?;
    checked_pools(&d).ok_or(Error::Conversion)?;
    Ok(Data {
        economy: d.economy,
        hard_deadline: d.hard_deadline,
        replaced_key: d.replaced_key,
        archive: d.archive,
        direct: d.direct,
        partial: d.partial,
        stages: d.stages,
        stage_keys: d.stage_keys,
        stage_totals: d.stage_totals,
        stage_head: d.stage_head,
        pending: d.pending,
        stage_count: d.stage_count,
        waiting_limits: d.waiting_limits,
        seals: d.seals,
        seal_counts: d.seal_counts,
        pools: d.pools,
        pool_keys: d.pool_keys,
        pool_ids: d.pool_ids,
        pool_counts: d.pool_counts,
        pool_closures: d.pool_closures,
        pool_head: d.pool_head,
        funded_pools: d.funded_pools,
        pool_cash: d.pool_cash,
        replacements: Map::new(),
        replacement_counts: [0; 13],
    })
}

migrate!(migrate_v9, v9, |d| from_v9(d));

#[cfg(test)]
fn assert_empty_pools(d: &Data) {
    assert!(d.replacements.is_empty());
    assert!(d.pools.is_empty() && d.pool_ids.is_empty() && d.pool_keys.is_empty());
    assert_eq!(d.pool_counts, [0; 16]);
    assert_eq!(d.pool_closures, [0; 16]);
    assert_eq!((d.pool_head, d.funded_pools, d.pool_cash), (0, 0, 0));
}

#[cfg(test)]
pub(crate) fn assert_no_stages(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert_empty_pools(&d);
    assert!(d.seals.is_empty());
    assert_eq!(d.seal_counts, [0; 16]);
    assert!(d.stages.is_empty() && d.stage_keys.is_empty());
    assert_eq!((d.stage_head, d.stage_count), (0, 0));
    assert_eq!(d.waiting_limits, 0);
    assert_eq!(d.stage_totals, [0; 16]);
    assert!(d.pending.iter().all(|slot| *slot == OpenStage::default()));
    Ok(())
}

#[cfg(test)]
pub(crate) fn assert_fok(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
    held: Stage,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert_empty_pools(&d);
    assert!(d.seals.is_empty());
    assert_eq!(d.seal_counts, [0; 16]);
    assert_eq!((d.stage_head, d.stage_count, d.waiting_limits), (1, 1, 0));
    assert_eq!(d.stages[&(held.owner, held.key)], held);
    assert_eq!(d.stage_keys[&(held.owner, held.ordinal)], held.key);
    assert_eq!(d.pending[0].key, held.key);
    Ok(())
}

#[cfg(test)]
pub(crate) fn assert_extended(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
    held: [Stage; 2],
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert_empty_pools(&d);
    assert!(d.seals.is_empty());
    assert_eq!(d.seal_counts, [0; 16]);
    assert_eq!((d.stage_head, d.stage_count, d.waiting_limits), (2, 2, 1));
    for (i, row) in held.iter().enumerate() {
        assert_eq!(d.stages[&(row.owner, row.key)], *row);
        assert_eq!(d.stage_keys[&(row.owner, row.ordinal)], row.key);
        assert_eq!(d.pending[i].key, row.key);
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn assert_closure(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
    key: u64,
    seal: Seal,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert_empty_pools(&d);
    assert_eq!(d.seals.len(), 1);
    assert_eq!(d.seal_counts[0], 1);
    assert_eq!(d.seal_counts[1..], [0; 15]);
    assert_eq!(d.seals[&(1, key)], seal);
    assert_eq!(d.economy.revision, seal.revision);
    Ok(())
}

// Populate the previous owner using the v11 envelope and its two-step
// replacement convention. Do not involve the new replacement reducer.
#[cfg(test)]
pub(crate) fn seed_pool(
    scope: &Scope<'_>,
    source: cdk_rsx_store::ModuleRef<v9::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[crate::Action; 12],
) -> Result<(Pool, [PoolMove; 3])> {
    use crate::{Action, engine, history::VenueLog};
    use cdk_rsx_rechain::reducer::recorded;
    use cdk_rsx_store::{binding, reducer::pure};

    assert_eq!(
        actions.map(|a| a.op),
        [1, 1, 9, 4, 10, 11, 10, 10, 11, 37, 38, 40]
    );
    let memory = binding::Memory::bind(source, &v9::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v9::Data, a: &Action| {
            if a.op < 37 {
                return Ok((engine::decide(&d.economy, a)?, *a, None));
            }
            assert_eq!(d.economy.seat(a.who), Some(1));
            let mut next = Box::new(d.economy);
            next.revision += 1;
            if a.op == 38 {
                assert_eq!(next.user(1).free[0], 250_000_000);
                next.user_mut(1).free[0] -= a.amount;
            }
            let r = PoolMove {
                op: a.op - 36,
                pool_id: u64::from(a.op != 40),
                amount: a.amount,
                wallet_after: if a.op == 40 { 0 } else { next.user(1).free[0] },
                cash_after: a.amount,
                revision: next.revision,
                when_ns: a.when,
            };
            Ok::<_, u8>((next, *a, Some(r)))
        },
        |d, (next, a, receipt)| {
            d.economy.install(next);
            if a.op == 10 {
                let i = d.archive.head as usize;
                d.archive.head += 1;
                d.archive.ids[i] = d.archive.head;
                d.replaced_key[i] = a.index;
            }
            if let Some(r) = receipt {
                assert!(d.pool_keys.insert((1, a.key), r).is_none());
                match a.op {
                    37 => {
                        let mut name = [0; 256];
                        name[..7].copy_from_slice(b"Markets");
                        let p = Pool {
                            owner: 1,
                            isolated: true,
                            name,
                            name_len: 7,
                            name_commitment: a.peer,
                            cash: 0,
                            revision: r.revision,
                            created_key: a.key,
                        };
                        d.pool_head = 1;
                        d.pool_counts[0] = 1;
                        d.pool_ids.insert((1, 1), 1);
                        d.pools.insert(1, p);
                    }
                    38 => {
                        let p = d.pools.get_mut(&1).unwrap();
                        p.cash = a.amount;
                        p.revision = r.revision;
                        d.pool_cash = a.amount;
                        d.funded_pools = 1;
                    }
                    40 => d.pool_closures[0] = 1,
                    _ => unreachable!(),
                }
            }
        },
    );
    let tree = recorded::<VenueLog, _>((
        venue,
        (reserve.view(scope).reducer(), maker.view(scope).reducer()),
    ));
    for a in actions {
        history
            .dispatch::<VenueLog, _>(a, &tree, a.when, |_, _| Ok(()))
            .unwrap()
            .unwrap();
    }
    let d = source.read(scope, &v9::KEY)?;
    Ok((d.pools[&1], [7, 8, 9].map(|key| d.pool_keys[&(1, key)])))
}

#[cfg(test)]
pub(crate) fn assert_pool(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
    before: (Pool, [PoolMove; 3]),
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert!(d.replacements.is_empty());
    assert_eq!(&d.replaced_key[..3], &[0, 3, 0]);
    assert_eq!(&d.archive.ids[..3], &[1, 2, 3]);
    assert_eq!(
        (d.archive.head, d.pool_head, d.funded_pools, d.pool_cash),
        (3, 1, 1, 50_000_000)
    );
    assert_eq!(d.pools[&1], before.0);
    assert_eq!([7, 8, 9].map(|key| d.pool_keys[&(1, key)]), before.1);
    assert_eq!(
        (d.pool_counts[0], d.pool_closures[0], d.pool_ids[&(1, 1)]),
        (1, 1, 1)
    );
    Ok(())
}

#[test]
fn rejects_broken_pool_reservations_counts_and_cash_before_converting_v9() {
    fn prior() -> v9::Data {
        let mut d = v9::Data {
            economy: v1::Data::default(),
            hard_deadline: 0,
            replaced_key: [0; 128],
            archive: Archive::empty(0),
            direct: Map::new(),
            partial: Map::new(),
            stages: Map::new(),
            stage_keys: Map::new(),
            stage_totals: [0; 16],
            stage_head: 0,
            pending: [OpenStage::default(); 128],
            stage_count: 0,
            waiting_limits: 0,
            seals: Map::new(),
            seal_counts: [0; 16],
            pools: Map::new(),
            pool_keys: Map::new(),
            pool_ids: Map::new(),
            pool_counts: [0; 16],
            pool_closures: [0; 16],
            pool_head: 1,
            funded_pools: 1,
            pool_cash: 10_000_000,
        };
        let who = cdk_rsx::Principal::from_slice(&[21, 1]);
        d.economy.count = 1;
        d.economy.user_mut(1).who = who;
        d.economy.revision = 7;
        d.pool_counts[0] = 1;
        let p = Pool {
            owner: 1,
            isolated: false,
            name: [0; 256],
            name_len: 0,
            name_commitment: crate::venue::pool::creation(who, 7, "", false, 20)
                .unwrap()
                .peer,
            cash: d.pool_cash,
            revision: 7,
            created_key: 7,
        };
        d.pools.insert(1, p);
        d.pool_ids.insert((1, 1), 1);
        let created = PoolMove {
            op: 1,
            pool_id: 1,
            amount: 0,
            wallet_after: d.pool_cash,
            cash_after: 0,
            revision: 6,
            when_ns: 20,
        };
        d.pool_keys.insert((1, 7), created);
        d.pool_keys.insert(
            (1, 8),
            PoolMove {
                op: 2,
                amount: d.pool_cash,
                wallet_after: 0,
                cash_after: d.pool_cash,
                revision: 7,
                when_ns: 21,
                ..created
            },
        );
        d
    }
    let invalid = |edit: fn(&mut v9::Data)| {
        let mut d = prior();
        edit(&mut d);
        assert!(matches!(from_v9(d), Err(Error::Conversion)));
    };
    invalid(|d| d.pool_counts[0] = 0);
    invalid(|d| d.funded_pools = 0);
    invalid(|d| d.pool_head = 2);
    invalid(|d| d.pool_cash -= 1);
    invalid(|d| d.pool_closures[0] = 1);
    invalid(|d| d.pool_closures[1] = 1);
    invalid(|d| d.pool_closures[0] = 129);
    invalid(|d| d.pools.get_mut(&1).unwrap().owner = 0);
    invalid(|d| {
        d.pool_ids.insert((1, 1), 2);
    });
    invalid(|d| {
        d.pool_keys.remove(&(1, 7));
    });
    invalid(|d| d.economy.revision = crate::history::MAX_RECORDS);
    invalid(|d| d.economy.revision = u64::MAX);
    let mut at_limit = prior();
    at_limit.economy.revision = crate::history::MAX_RECORDS - 1;
    let d = from_v9(at_limit).unwrap();
    assert!(d.replacements.is_empty());
    assert_eq!((d.pool_cash, d.funded_pools), (10_000_000, 1));
}

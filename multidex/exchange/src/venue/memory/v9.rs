//! Segregated, debt-free collateral. Pool IDs are global and never reused.
//! A customer may have 64 pools. Only nonempty pools reserve a journal
//! entry for a full return to their owner's free wallet balance.
pub(crate) use super::v8::{Archive, Closed, Direct, OpenStage, Partial, Print, Seal, Stage};
use super::{v1, v2, v3, v4, v5, v6, v7, v8};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

/// The immutable name is up to 64 Unicode scalars, encoded as UTF-8.
/// Only the first name_len bytes are significant. The suffix is zero.
#[repr(C)]
#[derive(NyxusData, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pool {
    pub(in crate::venue) owner: u8,
    pub(in crate::venue) isolated: bool,
    pub(in crate::venue) name: [u8; 256],
    pub(in crate::venue) name_len: u16,
    pub(in crate::venue) name_commitment: cdk_rsx::Principal,
    pub(in crate::venue) cash: u128,
    pub(in crate::venue) revision: u64,
    pub(in crate::venue) created_key: u64,
}

/// Store the balance immediately after each commit. Subsequent deposits,
/// holds and returns cannot change the contents of a replayed receipt.
#[repr(C)]
#[derive(NyxusData, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PoolMove {
    pub(in crate::venue) op: u8,
    pub(in crate::venue) pool_id: u64,
    pub(in crate::venue) amount: u128,
    pub(in crate::venue) wallet_after: u128,
    pub(in crate::venue) cash_after: u128,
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
macro_rules! staged {
    ($d:ident, $limits:expr, $extended:expr, $seals:expr, $counts:expr) => {{
        checked_head(&$d.economy, &$d.replaced_key)?;
        let live = $d
            .pending
            .get(..usize::from($d.stage_count))
            .ok_or(Error::Conversion)?;
        let mut limits = 0;
        for row in live {
            let ticket = $d
                .stages
                .get(&(row.owner, row.key))
                .ok_or(Error::Conversion)?;
            match ticket.status {
                1 => (),
                33 if $extended => (),
                17 | 49 if $extended => limits += 1,
                _ => return Err(Error::Conversion),
            }
        }
        if limits != $limits {
            return Err(Error::Conversion);
        }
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
            waiting_limits: limits,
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
fn from_v8(d: v8::Data) -> Result<Data> {
    if d.seal_counts.iter().any(|&count| count > 128)
        || d.seal_counts.iter().map(|&n| usize::from(n)).sum::<usize>() != d.seals.len()
    {
        return Err(Error::Conversion);
    }
    staged!(d, d.waiting_limits, true, d.seals, d.seal_counts)
}

migrate!(migrate_v8, v8, |d| from_v8(d));

#[cfg(test)]
fn assert_empty_pools(d: &Data) {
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

// Seed the previous venue directly through the original action shape.
// In particular no v9 pool logic can supply or retire a closure here.
#[cfg(test)]
pub(crate) fn seed_closure(
    scope: &Scope<'_>,
    source: cdk_rsx_store::ModuleRef<v8::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[crate::Action; 5],
) -> Result<Seal> {
    use crate::{Action, engine, history::VenueLog};
    use cdk_rsx_rechain::reducer::recorded;
    use cdk_rsx_store::{binding, reducer::pure};

    assert_eq!(actions.map(|a| a.op), [1, 1, 9, 4, 36]);
    let memory = binding::Memory::bind(source, &v8::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v8::Data, a: &Action| {
            if a.op != 36 {
                return Ok((engine::decide(&d.economy, a)?, None));
            }
            assert_eq!(d.economy.seat(a.who), Some(1));
            let mut next = Box::new(d.economy);
            next.revision += 1;
            let seal = Seal {
                asset: a.asset,
                side: a.side,
                kind: a.index.try_into().unwrap(),
                amount: a.amount,
                price: a.price,
                deadline_ns: a.extra,
                revision: next.revision,
            };
            Ok::<_, u8>((next, Some((a.key, seal))))
        },
        |d, (next, closure)| {
            d.economy.install(next);
            if let Some((key, seal)) = closure {
                assert!(d.seals.insert((1, key), seal).is_none());
                d.seal_counts[0] += 1;
            }
        },
    );
    let tree = recorded::<VenueLog, _>((
        venue,
        (reserve.view(scope).reducer(), maker.view(scope).reducer()),
    ));
    for action in actions {
        history
            .dispatch::<VenueLog, _>(action, &tree, action.when, |_, _| Ok(()))
            .unwrap()
            .unwrap();
    }
    Ok(source.read(scope, &v8::KEY)?.seals[&(1, actions[4].key)])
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

#[test]
fn rejects_broken_closure_count_or_unbacked_limit_before_converting_v8() {
    fn prior(count: u16, waiting_limits: u8) -> v8::Data {
        let mut d = v8::Data {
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
            waiting_limits,
            seals: Map::new(),
            seal_counts: [0; 16],
        };
        d.seal_counts[0] = count;
        d
    }
    assert!(matches!(from_v8(prior(1, 0)), Err(Error::Conversion)));
    assert!(matches!(from_v8(prior(0, 1)), Err(Error::Conversion)));
    assert_empty_pools(&from_v8(prior(0, 0)).unwrap());
}

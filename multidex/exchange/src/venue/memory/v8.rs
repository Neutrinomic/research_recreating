//! No prior customer has authorized a key closure. Move all old payment,
//! order and staging state intact and initialize only the new private index.
pub(crate) use super::v7::{Archive, Closed, Direct, OpenStage, Partial, Print, Stage};
use super::{v1, v2, v3, v4, v5, v6, v7};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

/// Immutable original order terms and journal revision. The map key binds
/// the permanent customer seat and request key independently of book slots.
#[repr(C)]
#[derive(NyxusData, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Seal {
    pub(in crate::venue) asset: u8,
    pub(in crate::venue) side: u8,
    pub(in crate::venue) kind: u8,
    pub(in crate::venue) amount: u128,
    pub(in crate::venue) price: u128,
    pub(in crate::venue) deadline_ns: u64,
    pub(in crate::venue) revision: u64,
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
    ($d:ident, $limits:expr, $extended:expr) => {{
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
            seals: Map::new(),
            seal_counts: [0; 16],
        })
    }};
}

migrate!(migrate_v6, v6, |d| staged!(d, 0, false));
migrate!(migrate_v7, v7, |d| staged!(d, d.waiting_limits, true));

#[cfg(test)]
pub(crate) fn assert_no_stages(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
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
    assert!(d.seals.is_empty());
    assert_eq!(d.seal_counts, [0; 16]);
    assert_eq!((d.stage_head, d.stage_count, d.waiting_limits), (1, 1, 0));
    assert_eq!(d.stages[&(held.owner, held.key)], held);
    assert_eq!(d.stage_keys[&(held.owner, held.ordinal)], held.key);
    assert_eq!(d.pending[0].key, held.key);
    Ok(())
}

#[test]
fn incompatible_active_status_or_waiting_limit_count_fails_conversion() {
    fn convert_one(status: u8, waiting_limits: u8) -> Result<Data> {
        let mut d = v7::Data {
            economy: v1::Data::default(),
            hard_deadline: 0,
            replaced_key: [0; 128],
            archive: Archive::empty(0),
            direct: Map::new(),
            partial: Map::new(),
            stages: Map::new(),
            stage_keys: Map::new(),
            stage_totals: [0; 16],
            stage_head: 1,
            pending: [OpenStage::default(); 128],
            stage_count: 1,
            waiting_limits,
        };
        d.pending[0] = OpenStage {
            owner: 1,
            key: 41,
            ..Default::default()
        };
        d.stages.insert(
            (1, 41),
            Stage {
                owner: 1,
                key: 41,
                status,
                ..Default::default()
            },
        );
        staged!(d, d.waiting_limits, true)
    }
    for (status, limits) in [(1, 1), (17, 0), (33, 1), (49, 0), (49, 2), (50, 1), (65, 0)] {
        assert!(matches!(
            convert_one(status, limits),
            Err(Error::Conversion)
        ));
    }
}

// Use the original v7 image directly. Seed the prior extended authorizations
// with fixed expected amounts independently of the current staging reducer.
#[cfg(test)]
pub(crate) fn seed_extended(
    scope: &Scope<'_>,
    source: cdk_rsx_store::ModuleRef<v7::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[crate::Action; 6],
) -> Result<[Stage; 2]> {
    use crate::{Action, engine, history::VenueLog};
    use cdk_rsx_rechain::reducer::recorded;
    use cdk_rsx_store::{binding, reducer::pure};

    assert_eq!(actions.map(|a| a.op), [1, 1, 9, 4, 35, 34]);
    let memory = binding::Memory::bind(source, &v7::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v7::Data, a: &Action| {
            let status = match a.op {
                35 => 49,
                34 => 33,
                _ => return Ok((engine::decide(&d.economy, a)?, None)),
            };
            let mut next = Box::new(d.economy);
            let held = Stage {
                owner: 1,
                asset: a.asset,
                side: a.side,
                key: a.key,
                status,
                sequence: d.stage_head + 1,
                ordinal: d.stage_head + 1,
                epoch: a.index,
                created_ns: a.when,
                deadline_ns: a.extra,
                amount: a.amount,
                price: a.price,
                reserved: 101_101_000,
                ..Stage::default()
            };
            let wallet = next.user_mut(1);
            assert_eq!(wallet.who, a.who);
            wallet.free[0] -= held.reserved;
            wallet.held[0] += held.reserved;
            next.revision += 1;
            Ok::<_, u8>((next, Some(held)))
        },
        |d, (next, parked)| {
            d.economy.install(next);
            if let Some(row) = parked {
                d.pending[d.stage_count as usize] = OpenStage {
                    owner: row.owner,
                    key: row.key,
                    asset: row.asset,
                    epoch: row.epoch,
                    created_ns: row.created_ns,
                    deadline_ns: row.deadline_ns,
                };
                d.stage_count += 1;
                d.waiting_limits += u8::from(row.status == 49);
                d.stage_head = row.sequence;
                d.stage_totals[0] = row.ordinal;
                d.stage_keys.insert((row.owner, row.ordinal), row.key);
                d.stages.insert((row.owner, row.key), row);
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
    let old = source.read(scope, &v7::KEY)?;
    Ok([
        old.stages[&(1, actions[4].key)],
        old.stages[&(1, actions[5].key)],
    ])
}

#[cfg(test)]
pub(crate) fn assert_extended(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
    held: [Stage; 2],
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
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

//! Earlier stages authorize only fill-or-kill. Retain the queue, receipts,
//! order and customer indexes, without granting partial-fill consent.
pub(crate) use super::v6::{Archive, Closed, Direct, OpenStage, Partial, Print, Stage};
use super::{v1, v2, v3, v4, v5, v6};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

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
    })
}

fn checked_head(economy: &v1::Data, parents: &[u64; 128]) -> Result<u64> {
    let count = economy.head_order();
    if count > 128 || parents[count as usize..].iter().any(|key| *key != 0) {
        return Err(Error::Conversion);
    }
    Ok(count)
}

pub(crate) fn migrate_v1<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v1::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v1::KEY,
        &KEY,
        |_, economy| convert(economy, None, [0; 128], None, Map::new(), Map::new()),
        |_, _, _| Ok(()),
    )
}

pub(crate) fn migrate_v2<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v2::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v2::KEY,
        &KEY,
        |_, d| {
            convert(
                d.economy,
                Some(d.hard_deadline),
                d.replaced_key,
                None,
                Map::new(),
                Map::new(),
            )
        },
        |_, _, _| Ok(()),
    )
}

pub(crate) fn migrate_v3<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v3::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v3::KEY,
        &KEY,
        |_, d| {
            convert(
                d.economy,
                Some(d.hard_deadline),
                d.replaced_key,
                Some(d.archive),
                Map::new(),
                Map::new(),
            )
        },
        |_, _, _| Ok(()),
    )
}

pub(crate) fn migrate_v4<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v4::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v4::KEY,
        &KEY,
        |_, d| {
            convert(
                d.economy,
                Some(d.hard_deadline),
                d.replaced_key,
                Some(d.archive),
                d.direct,
                Map::new(),
            )
        },
        |_, _, _| Ok(()),
    )
}

pub(crate) fn migrate_v5<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v5::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v5::KEY,
        &KEY,
        |_, d| {
            convert(
                d.economy,
                Some(d.hard_deadline),
                d.replaced_key,
                Some(d.archive),
                d.direct,
                d.partial,
            )
        },
        |_, _, _| Ok(()),
    )
}

pub(crate) fn migrate_v6<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v6::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v6::KEY,
        &KEY,
        |_, old| from_foks(old),
        |_, _, _| Ok(()),
    )
}

fn from_foks(old: v6::Data) -> Result<Data> {
    checked_head(&old.economy, &old.replaced_key)?;
    // Every live v6 ticket must already be a held FOK. Never reinterpret
    // an unknown source status as new customer consent. Rebinding checks
    // ordinal links, timestamps and all wallet holds before enabling timers.
    let live = old
        .pending
        .get(..usize::from(old.stage_count))
        .ok_or(Error::Conversion)?;
    if live.iter().any(|e| {
        old.stages
            .get(&(e.owner, e.key))
            .is_none_or(|s| s.status != 1)
    }) {
        return Err(Error::Conversion);
    }
    Ok(Data {
        economy: old.economy,
        hard_deadline: old.hard_deadline,
        replaced_key: old.replaced_key,
        archive: old.archive,
        direct: old.direct,
        partial: old.partial,
        stages: old.stages,
        stage_keys: old.stage_keys,
        stage_totals: old.stage_totals,
        stage_head: old.stage_head,
        pending: old.pending,
        stage_count: old.stage_count,
        waiting_limits: 0,
    })
}

#[test]
fn malformed_predecessor_cannot_create_limit_consent_or_hide_a_reservation() {
    let predecessor = |status, count, parent| {
        let mut d = v6::Data {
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
            stage_count: count,
        };
        d.pending[0] = OpenStage {
            owner: 1,
            key: 41,
            ..Default::default()
        };
        d.replaced_key[127] = parent;
        if let Some(status) = status {
            d.stages.insert(
                (1, 41),
                Stage {
                    owner: 1,
                    key: 41,
                    status,
                    ..Default::default()
                },
            );
        }
        d
    };
    for (status, count, parent) in [
        (Some(17), 1, 0), // limit status did not exist in v8
        (Some(4), 1, 0),  // already cancelled
        (None, 1, 0),     // missing receipt
        (Some(1), 129, 0),
        (Some(1), 1, 8), // replacement link outside the working book
    ] {
        assert!(matches!(
            from_foks(predecessor(status, count, parent)),
            Err(Error::Conversion)
        ));
    }
}

#[cfg(test)]
pub(crate) fn assert_no_stages(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert!(d.stages.is_empty() && d.stage_keys.is_empty());
    assert_eq!((d.stage_head, d.stage_count), (0, 0));
    assert_eq!(d.waiting_limits, 0);
    assert_eq!(d.stage_totals, [0; 16]);
    assert!(d.pending.iter().all(|slot| *slot == OpenStage::default()));
    Ok(())
}

// Construct one specific v8 image using its original, independently specified
// FOK receipt. No new staging reducer runs when populating this old owner.
#[cfg(test)]
pub(crate) fn seed_fok(
    scope: &Scope<'_>,
    source: cdk_rsx_store::ModuleRef<v6::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[crate::Action; 4],
) -> Result<Stage> {
    use crate::{Action, engine, history::VenueLog};
    use cdk_rsx_rechain::reducer::recorded;
    use cdk_rsx_store::{binding, reducer::pure};

    assert_eq!(actions.map(|a| a.op), [1, 1, 9, 29]);
    let memory = binding::Memory::bind(source, &v6::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v6::Data, a: &Action| {
            if a.op != 29 {
                return Ok((engine::decide(&d.economy, a)?, None));
            }
            let mut next = Box::new(d.economy);
            let held = Stage {
                owner: 1,
                asset: a.asset,
                side: a.side,
                key: a.key,
                status: 1,
                sequence: 1,
                ordinal: 1,
                epoch: a.index,
                created_ns: a.when,
                deadline_ns: a.extra,
                amount: a.amount,
                price: a.price,
                reserved: 202_202_000,
                ..Stage::default()
            };
            let wallet = next.user_mut(1);
            assert_eq!(wallet.who, a.who);
            assert_eq!((wallet.free[0], wallet.held[0]), (250_000_000, 0));
            wallet.free[0] -= held.reserved;
            wallet.held[0] = held.reserved;
            next.revision += 1;
            Ok::<_, u8>((next, Some(held)))
        },
        |d, (next, parked)| {
            d.economy.install(next);
            if let Some(row) = parked {
                d.pending[0] = OpenStage {
                    owner: row.owner,
                    key: row.key,
                    asset: row.asset,
                    epoch: row.epoch,
                    created_ns: row.created_ns,
                    deadline_ns: row.deadline_ns,
                };
                d.stage_count = 1;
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
    Ok(source.read(scope, &v6::KEY)?.stages[&(1, actions[3].key)])
}

#[cfg(test)]
pub(crate) fn assert_fok(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
    held: Stage,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert_eq!((d.stage_head, d.stage_count, d.waiting_limits), (1, 1, 0));
    assert_eq!(d.stages[&(held.owner, held.key)], held);
    assert_eq!(d.stage_keys[&(held.owner, held.ordinal)], held.key);
    assert_eq!(d.pending[0].key, held.key);
    Ok(())
}

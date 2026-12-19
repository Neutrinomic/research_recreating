//! Earlier versions have no customer consent to stage a trade. A conversion
//! only moves prior claims and receipts, leaving the reservation queue empty.
pub(crate) use super::v5::{Archive, Closed, Direct, Partial, Print};
use super::{v1, v2, v3, v4, v5};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

/// A permanent private authorization. Only status 1 keeps collateral held.
/// A completed or killed FOK links to the same permanent order ID after packing.
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Stage {
    pub owner: u8,
    pub asset: u8,
    pub side: u8,
    pub status: u8,
    pub source: u8,
    pub key: u64,
    pub sequence: u64,
    pub ordinal: u64,
    pub epoch: u64,
    pub created_ns: u64,
    pub deadline_ns: u64,
    pub final_ns: u64,
    pub order_id: u64,
    pub round: u64,
    pub dispatch_ns: u64,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub amount: u128,
    pub price: u128,
    pub reserved: u128,
    pub gross: u128,
    pub fee: u128,
    pub mark: u128,
}

/// In acceptance order. Only the occupied prefix is scheduled.
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct OpenStage {
    pub owner: u8,
    pub asset: u8,
    pub key: u64,
    pub epoch: u64,
    pub created_ns: u64,
    pub deadline_ns: u64,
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
    let count = economy.head_order();
    if count > 128 || replaced_key[count as usize..].iter().any(|key| *key != 0) {
        return Err(Error::Conversion);
    }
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
    })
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

// Keep the v5 key inside the venue. Test only the pre-staging actions
// present in the two predecessor images, with their real economic journal.
#[cfg(test)]
pub(crate) fn seed_v5(
    scope: &Scope<'_>,
    source: cdk_rsx_store::ModuleRef<v5::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[crate::Action],
    compact: bool,
) -> Result<(Box<v1::Data>, Partial)> {
    use crate::{Action, engine, history::VenueLog};
    use cdk_rsx_rechain::reducer::recorded;
    use cdk_rsx_store::{binding, reducer::pure};

    let memory = binding::Memory::bind(source, &v5::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v5::Data, a: &Action| {
            assert!(matches!(a.op, 1 | 9 | 10 | 27 | 28));
            assert!(!d.archive.rolls(&d.economy, a)?);
            Ok::<_, u8>((*a, engine::project(&d.economy, a)?))
        },
        |d, (a, (next, direct, partial))| {
            let first = d.economy.head_order() as usize;
            d.economy.install(next);
            for slot in first..d.economy.head_order() as usize {
                d.archive.head += 1;
                d.archive.ids[slot] = d.archive.head;
            }
            d.hard_deadline = d.economy.books.hard_deadline();
            if let Some(r) = direct {
                let seat = d.economy.seat(a.who).unwrap();
                assert!(d.direct.insert((seat, a.key), r).is_none());
            }
            if let Some(r) = partial {
                let seat = d.economy.seat(a.who).unwrap();
                assert!(d.partial.insert((seat, a.key), r).is_none());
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
    let d = &mut *source.write(scope, &v5::KEY)?;
    if compact {
        d.archive.retire(&d.economy, &mut d.replaced_key);
        d.economy = *d.economy.packed();
    }
    assert!(d.archive.check_shape(&d.economy));
    let swap = actions.iter().find(|a| a.op == 28).unwrap();
    let seat = d.economy.seat(swap.who).unwrap();
    Ok((Box::new(d.economy), d.partial[&(seat, swap.key)]))
}

#[cfg(test)]
pub(crate) fn assert_no_stages(
    scope: &impl cdk_rsx_store::Access,
    venue: cdk_rsx_store::ModuleRef<Memory>,
) -> Result<()> {
    let d = venue.read(scope, &KEY)?;
    assert!(d.stages.is_empty() && d.stage_keys.is_empty());
    assert_eq!((d.stage_head, d.stage_count), (0, 0));
    assert_eq!(d.stage_totals, [0; 16]);
    assert!(d.pending.iter().all(|slot| *slot == OpenStage::default()));
    Ok(())
}

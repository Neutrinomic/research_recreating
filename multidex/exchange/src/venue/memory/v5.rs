//! A partial pair retains the whole authorization and both execution ranges
//! under the permanent customer seat and sale key. No predecessor accepted
//! this authorization. Its receipt index starts empty on every migration.
pub(crate) use super::v4::{Archive, Closed, Direct, Print};
use super::{v1, v2, v3, v4};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Partial {
    pub source: u8,
    pub target: u8,
    pub buy_key: u64,
    pub requested: u128,
    pub floor: u128,
    pub cap: u128,
    pub absolute: u128,
    pub full: u128,
    pub deadline_ns: u64,
    pub created_ns: u64,
    pub status: u8,
    pub reason: u8,
    pub sold: u128,
    pub received: u128,
    pub sale_gross: u128,
    pub sale_fee: u128,
    pub buy_gross: u128,
    pub buy_fee: u128,
    pub residual: u128,
    pub first_fill: u64,
    pub last_sale: u64,
    pub last_fill: u64,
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
        convert(v1::Data::default(), None, [0; 128], None, Map::new())?,
    )
}

fn convert(
    economy: v1::Data,
    saved_deadline: Option<u64>,
    replaced_key: [u64; 128],
    saved_archive: Option<Archive>,
    direct: Map<(u8, u64), Direct>,
) -> Result<Data> {
    let count = economy.head_order();
    if count > 128 || replaced_key[count as usize..].iter().any(|key| *key != 0) {
        return Err(Error::Conversion);
    }
    let hard_deadline = economy.books.hard_deadline();
    if saved_deadline.is_some_and(|old| old != hard_deadline) {
        return Err(Error::Conversion);
    }
    // Only v1 and v2 have contiguous slot IDs. Move v3/v4 indexes and
    // v4 receipts unchanged. Rebinding validates the resulting working book.
    Ok(Data {
        economy,
        hard_deadline,
        replaced_key,
        archive: saved_archive.unwrap_or_else(|| Archive::empty(count)),
        direct,
        partial: Map::new(),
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
        |_, economy| convert(economy, None, [0; 128], None, Map::new()),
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
            )
        },
        |_, _, _| Ok(()),
    )
}

// Keep the predecessor's private key here. The native root fixture uses
// the original one-ticket operations and real journal before converting.
#[cfg(test)]
pub(crate) fn seed_v4(
    scope: &Scope<'_>,
    source: cdk_rsx_store::ModuleRef<v4::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[crate::Action],
) -> Result<(Box<v1::Data>, Direct)> {
    use crate::{Action, engine, history::VenueLog};
    use cdk_rsx_rechain::reducer::recorded;
    use cdk_rsx_store::{binding, reducer::pure};

    let memory = binding::Memory::bind(source, &v4::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v4::Data, a: &Action| {
            let (next, direct, partial) = engine::project(&d.economy, a)?;
            assert!(partial.is_none());
            Ok::<_, u8>((*a, next, direct))
        },
        |d, (a, next, direct)| {
            let first = d.economy.head_order() as usize;
            d.economy = *next;
            d.hard_deadline = d.economy.books.hard_deadline();
            if a.op == 10 {
                d.replaced_key[first] = a.index;
            }
            if let Some(r) = direct {
                let seat = d.economy.seat(a.who).unwrap();
                assert!(d.direct.insert((seat, a.key), r).is_none());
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
    // Compact once to put the paid receipt in the archive and move the
    // surviving replacement to slot zero before the migration.
    let d = &mut *source.write(scope, &v4::KEY)?;
    d.archive = Archive::empty(d.economy.head_order());
    d.archive.retire(&d.economy, &mut d.replaced_key);
    d.economy = *d.economy.packed();
    assert!(d.archive.check_shape(&d.economy));
    Ok((
        Box::new(d.economy),
        d.direct[&(1, actions.last().unwrap().key)],
    ))
}

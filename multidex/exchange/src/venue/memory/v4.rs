//! Direct swaps retain the submitted terms and the execution result beside
//! the existing book. None of the previous images accepted direct swaps.
pub(crate) use super::v3::{Archive, Closed, Print};
use super::{v1, v2, v3};
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

/// The map key supplies the permanent seat and the caller's request key.
/// Fill IDs are permanent execution positions, including archived fills.
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Direct {
    pub asset: u8,
    pub side: u8,
    pub exact: bool,
    pub input: u128,
    pub limit: u128,
    pub minimum: u128,
    pub deadline_ns: u64,
    pub created_ns: u64,
    pub status: u8,
    pub reason: u8,
    pub base: u128,
    pub gross: u128,
    pub fee: u128,
    pub target: u128,
    pub first_fill: u64,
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
}

#[cdk_rsx_store::memory(
    owner = crate::venue,
    sources = [include_str!("../../state.rs"), include_str!("../../spot.rs"),
               include_str!("../../spot/query/deadlines.rs")]
)]
pub(crate) struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(&KEY, convert(v1::Data::default(), None, [0; 128], None)?)
}

fn convert(
    economy: v1::Data,
    saved_deadline: Option<u64>,
    replaced_key: [u64; 128],
    saved_archive: Option<Archive>,
) -> Result<Data> {
    let count = economy.head_order();
    if count > 128 || replaced_key[count as usize..].iter().any(|key| *key != 0) {
        return Err(Error::Conversion);
    }
    let hard_deadline = economy.books.hard_deadline();
    if saved_deadline.is_some_and(|old| old != hard_deadline) {
        return Err(Error::Conversion);
    }
    // Only v1 and v2 have contiguous slot IDs. Move v3's complete archive,
    // including the permanent IDs of any surviving orders, without a scan.
    // The usual venue rebuild checks its indexes before the app is exposed.
    let archive = saved_archive.unwrap_or_else(|| Archive::empty(count));
    Ok(Data {
        economy,
        hard_deadline,
        replaced_key,
        archive,
        direct: Map::new(),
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
        |_, economy| convert(economy, None, [0; 128], None),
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
        |_, d| convert(d.economy, Some(d.hard_deadline), d.replaced_key, None),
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
            )
        },
        |_, _, _| Ok(()),
    )
}

// The v1 key stays private to this owner, including in the root migration test.
#[cfg(test)]
pub(crate) fn create_legacy_fixture<'s>(scope: &Scope<'s>) -> Result<Detached<'s, v1::Memory>> {
    scope.create(&v1::KEY, v1::Data::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Action, engine,
        state::{PRICE, SECOND},
    };
    use cdk_rsx::Principal;

    #[test]
    fn archived_fills_and_live_replacement_keep_their_permanent_ids() {
        let who = |id| Principal::from_slice(&[id, 1]);
        let btc = 100_000_000;
        let deadline = 100 * SECOND;
        let mut d = Box::new(v1::Data::default());
        d.count = 2;
        d.ledger[0] = who(3);
        d.ledger[1] = who(4);
        d.user_mut(1).who = who(1);
        d.user_mut(1).free[1] = 3 * btc;
        d.user_mut(2).who = who(2);
        d.user_mut(2).free[0] = 300_000_000;
        let sell = |key, amount| Action {
            asset: 1,
            side: 1,
            amount,
            price: 100 * PRICE,
            when: SECOND,
            extra: deadline,
            ..Action::new(who(1), 10, key)
        };
        for action in [
            sell(40, btc),
            Action {
                op: 11,
                ..sell(40, btc)
            },
            sell(41, btc),
            Action {
                index: 40,
                ..sell(42, 2 * btc)
            },
            Action {
                who: who(2),
                side: 0,
                ..sell(42, 2 * btc)
            },
        ] {
            d = engine::decide(&d, &action).unwrap();
        }
        let mut parents = [0; 128];
        parents[2] = 40;
        let mut archive = Archive::empty(d.head_order());
        archive.retire(&d, &mut parents);
        let packed = d.packed();
        let retired = archive.tickets[&(1, 41)];
        let fill = archive.fills[&2];
        let next = convert(*packed, Some(deadline), parents, Some(archive)).unwrap();
        assert!(next.economy == *packed);
        assert_eq!(next.hard_deadline, deadline);
        assert_eq!(next.replaced_key[0], 40);
        let h = &next.archive;
        assert!(h.check_shape(&next.economy));
        assert_eq!((h.head, h.through, h.ids[0]), (4, 2, 3));
        assert_eq!(h.tickets[&(1, 41)], retired);
        assert_eq!(h.by_id[&(1, 2)], 41);
        assert_eq!(h.fills[&2], fill);
        assert!(h.owned.contains(&(1, 2)) && h.owned.contains(&(2, 2)));
        assert!(h.tapes.contains(&(1, 2)));
        assert!(next.direct.is_empty());
    }

    #[test]
    fn older_images_reject_mismatched_deadlines_and_replacement_links() {
        let old = v1::Data::default();
        assert!(matches!(
            convert(old, Some(1), [0; 128], None),
            Err(Error::Conversion)
        ));
        let mut keys = [0; 128];
        keys[0] = 10;
        assert!(matches!(
            convert(old, Some(0), keys, None),
            Err(Error::Conversion)
        ));
    }
}

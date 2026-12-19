//! Slot positions may change. The retained order IDs, execution numbers
//! and per-customer keys identify the original decisions across compactions.
use super::{v1, v2};
use cdk_rsx_collections::nyxus::{Map, Set};
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

/// A retired ticket holds no collateral. Its map key contains the owner's
/// permanent seat and the original customer key. Parent zero means no replacement.
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Closed {
    pub id: u64,
    pub parent: u64,
    pub asset: u8,
    pub side: u8,
    pub kind: u8,
    pub status: u8,
    pub key: u64,
    pub route_peer: u64,
    pub amount: u128,
    pub price: u128,
    pub filled: u128,
    pub gross: u128,
    pub fee: u128,
    pub created_ns: u64,
    pub deadline_ns: u64,
}

/// Freeze both participants before either execution slot can be reused.
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Print {
    pub asset: u8,
    pub maker: u8,
    pub taker: u8,
    pub maker_key: u64,
    pub taker_key: u64,
    pub maker_side: u8,
    pub amount: u128,
    pub price: u128,
    pub gross: u128,
    pub at_ns: u64,
}

#[repr(C)]
#[derive(NyxusData)]
pub(crate) struct Archive {
    /// Permanent one-based order ID at each occupied slot. Free slots are zero.
    pub ids: [u64; 128],
    pub head: u64,
    /// Highest archived fill. Fill i in the working book has ID through + i + 1.
    pub through: u64,
    pub tickets: Map<(u8, u64), Closed>,
    /// (seat, order ID) to original key, for ordered private pages.
    pub by_id: Map<(u8, u64), u64>,
    pub fills: Map<u64, Print>,
    /// Membership by (seat, fill ID) and (market, fill ID).
    pub owned: Set<(u8, u64)>,
    pub tapes: Set<(u8, u64)>,
}

impl Archive {
    pub(crate) fn empty(head: u64) -> Self {
        let mut ids = [0; 128];
        for (i, id) in ids[..head as usize].iter_mut().enumerate() {
            *id = i as u64 + 1;
        }
        Self {
            ids,
            head,
            through: 0,
            tickets: Map::new(),
            by_id: Map::new(),
            fills: Map::new(),
            owned: Set::new(),
            tapes: Set::new(),
        }
    }
}

#[repr(C)]
#[derive(NyxusData)]
pub(crate) struct Data {
    pub(in crate::venue) economy: v1::Data,
    pub(in crate::venue) hard_deadline: u64,
    pub(in crate::venue) replaced_key: [u64; 128],
    pub(crate) archive: Archive,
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
        Data {
            economy: v1::Data::default(),
            hard_deadline: 0,
            replaced_key: [0; 128],
            archive: Archive::empty(0),
        },
    )
}

/// Both predecessors retained every order and fill in the working book.
/// Leave the fills there until the first normal compaction.
fn convert(
    economy: v1::Data,
    saved_deadline: Option<u64>,
    replaced_key: [u64; 128],
) -> Result<Data> {
    let head = economy.head_order();
    if head > 128 || replaced_key[head as usize..].iter().any(|key| *key != 0) {
        return Err(Error::Conversion);
    }
    let hard_deadline = economy.books.hard_deadline();
    if saved_deadline.is_some_and(|saved| saved != hard_deadline) {
        return Err(Error::Conversion);
    }
    Ok(Data {
        economy,
        hard_deadline,
        replaced_key,
        archive: Archive::empty(head),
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
        |_, economy| convert(economy, None, [0; 128]),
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
        |_, d| convert(d.economy, Some(d.hard_deadline), d.replaced_key),
        |_, _, _| Ok(()),
    )
}

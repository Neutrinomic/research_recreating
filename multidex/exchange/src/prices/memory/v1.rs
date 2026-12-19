//! Retained indications and immutable decision masks. A membership change
//! invalidates old rounds without walking or copying the diagnostic index.
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Result, Scope};

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Round {
    pub epoch: u64,
    pub id: u64,
    pub dispatch_ns: u64,
    pub closed_ns: u64,
    pub observed_ns: u64,
    pub candidate: u128,
    pub candidate_ns: u64,
    pub reason: u8,
    pub outcome: u8,
    pub mask: u8,
    pub decision_mask: u8,
    pub prices: [u128; 8],
    pub arrivals: [u64; 8],
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Open {
    pub id: u64,
    pub dispatch_ns: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub(crate) struct Market {
    pub latest: u64,
    pub started_ns: u64,
    pub active: [Open; 2],
    pub price: u128,
    pub source: u8,
    pub published: u64,
    pub dispatch_ns: u64,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub accepted: u64,
    pub fallbacks: u64,
    pub pending: u128,
    pub first_ns: u64,
    pub latest_ns: u64,
    pub anchor: u128,
    pub anchor_ns: u64,
    pub last_known_minute: u64,
    pub sequence: u64,
    pub rate: u64,
    pub decimals: u32,
    pub priced_seconds: u64,
    pub warning_bps: u128,
    pub warning_ns: u64,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::prices) epoch: u64,
    pub(in crate::prices) publishers: [Principal; 9],
    pub(in crate::prices) markets: [Market; 4],
    pub(in crate::prices) rounds: Map<(u8, u8), Round>,
}

#[cdk_rsx_store::memory(owner = crate::prices)]
pub struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(
        &KEY,
        Data {
            epoch: 0,
            publishers: [Principal::anonymous(); 9],
            markets: [Market::default(); 4],
            rounds: Map::new(),
        },
    )
}

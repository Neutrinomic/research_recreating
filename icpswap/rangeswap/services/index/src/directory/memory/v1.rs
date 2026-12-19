use crate::peers::FillRecord;
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, String};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(Clone, Copy, Debug, Eq, PartialEq, NyxusData)]
pub struct Source {
    pub pool: Principal,
    pub registry: Principal,
    pub creation: u64,
    pub creator: Principal,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub fee_ppm: u32,
    pub spacing: i32,
}
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Observation {
    pub source: Source,
    pub tick: i32,
    pub sqrt: [u64; 3],
    pub active: [u64; 2],
    pub fee0: u64,
    pub fee1: u64,
    pub mode: u8,
    pub orders: bool,
    pub retired: bool,
    pub records: u64,
    pub observed_at: u64,
}
#[repr(C)]
#[derive(NyxusData)]
pub struct Label {
    pub name: String,
    pub symbol: String,
    pub decimals: u8,
}
#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, Debug, Eq, PartialEq, NyxusData)]
pub struct Row {
    pub id: u64,
    pub owner: Principal,
    pub lower: i32,
    pub upper: i32,
    pub liquidity_low: u64,
    pub liquidity_high: u64,
    pub principal0: u64,
    pub principal1: u64,
    pub income0: u64,
    pub income1: u64,
    pub order: u64,
    pub state: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, Eq, PartialEq, NyxusData)]
pub struct Volume {
    pub input: [u128; 2],
    pub output: [u128; 2],
    pub fees: [u128; 2],
}
#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Feed {
    pub records: Map<u64, FillRecord>,
    pub totals: Volume,
    pub observed_count: u64,
    pub observed_at: u64,
    pub saved: u64,
}

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Snapshot {
    pub generation: u64,
    pub cursor: u64,
    pub ready: bool,
    pub published: u64,
    pub published_at: u64,
    pub visible: Map<(Principal, u64), Row>,
    pub pending: Map<(Principal, u64), Row>,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Pool {
    pub latest: Observation,
    pub high_water: u64,
    pub labels_at: u64,
    pub token0: Label,
    pub token1: Label,
    pub snapshot: Snapshot,
    pub feed: Feed,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Eq, PartialEq, NyxusData)]
pub struct Preference {
    pub version: u64,
    pub kind: u8,
    pub removed_through: u64,
    pub check_after: u64,
}

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::directory) pools: Map<Principal, Pool>,
    pub(in crate::directory) preferences: Map<(Principal, Principal), Preference>,
}

#[cdk_rsx_store::memory(owner = crate::directory)]
pub struct Memory;

use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::grants) treasuries: [Treasury; 2],
    pub(in crate::grants) records: Map<u64, Record>,
}

#[repr(C)]
#[derive(NyxusData, Default)]
pub(in crate::grants) struct Treasury {
    // Successful admission invalidates all older in-flight balance reads.
    pub generation: u64,
    pub hold: u64,
    pub recent: Vec<Charge>,
}

#[repr(C)]
#[derive(NyxusData)]
pub(in crate::grants) struct Charge {
    pub at: u64,
    pub gross: u64,
}

#[repr(C)]
#[derive(NyxusData, Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Terms {
    pub id: u64,
    pub icp: bool,
    pub owner: Principal,
    pub ledger: Principal,
    pub recipient: Principal,
    pub gross: u64,
    pub fee: u64,
    pub opening: u64,
    pub decided: u64,
}

#[repr(C)]
#[derive(NyxusData, Clone, Copy)]
pub(in crate::grants) struct Record {
    pub terms: Terms,
    pub execution: u64,
    pub operation: u64,
    pub admitted: u64,
    pub state: State,
}

#[repr(C, u8)]
#[derive(NyxusData, cdk_rsx_memory_abi::Tagged, Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::grants) enum State {
    Pending = 0,
    Confirmed { block: u64, at: u64 } = 1,
    Declined = 2,
}

#[cdk_rsx_store::memory(owner = crate::grants)]
pub struct Memory;

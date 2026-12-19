use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec as RetainedVec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Window {
    pub owner: Principal,
    pub start: u64,
    pub calls: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, NyxusData)]
pub struct Terms {
    pub id: u64,
    pub gross: u64,
    pub fee: u64,
    pub expires: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
pub struct Entry {
    pub owner: Principal,
    pub ledger: Principal,
    pub terms: Terms,
    pub sent_at: u64,
    pub state: u8,
    // Preserve the most recent paid block across a later refusal. A new
    // request on this key always dispatches strictly after the previous one.
    pub has_receipt: bool,
    pub block: u64,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::recovery) trusted: [Principal; 16],
    pub(in crate::recovery) version: u64,
    pub(in crate::recovery) quota: [Window; 128],
    pub(in crate::recovery) entries: [Entry; 128],
    pub(in crate::recovery) pair_quota: [Window; 128],
    pub(in crate::recovery) owners: [Map<Principal, u32>; 2],
    pub(in crate::recovery) staged: RetainedVec<Entry>,
    pub(in crate::recovery) receipts: Map<u128, u32>,
}

#[cdk_rsx_store::memory(owner = crate::recovery)]
pub struct Memory;

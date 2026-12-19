use crate::funds::{Flow, Key};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::funds) last_id: u64,
    pub(in crate::funds) records: Map<u64, Vec<u8>>,
    pub(in crate::funds) latest: Map<Key, u64>,
    // A settlement starts at Fund and may add only its matching Sweep.
    pub(in crate::funds) first: Map<Flow, u64>,
    // A block belongs to exactly one obligation on its originating ledger.
    pub(in crate::funds) receipts: Map<(Principal, u64), u64>,
}

#[cdk_rsx_store::memory(owner = crate::funds)]
pub struct Memory;

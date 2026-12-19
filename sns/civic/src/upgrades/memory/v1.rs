use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Data {
    pub(in crate::upgrades) jobs: Map<u64, Vec<u8>>,
    pub(in crate::upgrades) locks: Map<Principal, u64>,
    pub(in crate::upgrades) modules: Map<u64, Vec<u8>>,
    pub(in crate::upgrades) arguments: Map<u64, Vec<u8>>,
}

#[cdk_rsx_store::memory(owner = crate::upgrades)]
pub struct Memory;

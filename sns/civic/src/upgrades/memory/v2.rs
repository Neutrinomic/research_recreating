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
    // Empty bytes denote the old installation contract. Even an empty
    // fresh registry stores a nonempty encoded vector.
    pub(in crate::upgrades) custody_origins: Vec<u8>,
    pub(in crate::upgrades) custody: Map<Principal, Vec<u8>>,
    pub(in crate::upgrades) custody_decision: u8,
}

#[cdk_rsx_store::memory(owner = crate::upgrades)]
pub struct Memory;

impl From<super::v1::Data> for Data {
    fn from(old: super::v1::Data) -> Self {
        let super::v1::Data {
            jobs,
            locks,
            modules,
            arguments,
        } = old;
        Self {
            jobs,
            locks,
            modules,
            arguments,
            ..Default::default()
        }
    }
}

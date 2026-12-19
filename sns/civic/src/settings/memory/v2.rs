use cdk_rsx_collections::nyxus::Vec;
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::settings) launch: Vec<u8>,
    pub(in crate::settings) index: Vec<u8>,
}

#[cdk_rsx_store::memory(owner = crate::settings)]
pub struct Memory;

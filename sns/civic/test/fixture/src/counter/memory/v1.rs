use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::counter) count: u32,
}

#[cdk_rsx_store::memory(owner = crate::counter)]
pub struct Memory;

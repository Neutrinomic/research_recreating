use cdk_rsx_engine_nyxus::NyxusData;

// Each quota belongs to exactly one recorded domain. Reserve worst-case
// bytes per record as well as a slot, so a held release always fits.
#[repr(C)]
#[derive(NyxusData, Default, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Quota {
    pub(in crate::audit) written: u64,
    pub(in crate::audit) pending: u64,
}
#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::audit) chains: [Quota; 5],
}
#[cdk_rsx_store::memory(owner = crate::audit)]
pub struct Memory;

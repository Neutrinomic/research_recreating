use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;

pub const CAP: usize = 1000;

// This is the entire stored record. No free text, account, command ID,
// amount, block hint, callback bytes, principal or peer error is stored.
#[cdk_rsx::dto]
#[derive(Default, Copy, Clone, NyxusData)]
#[repr(C)]
pub struct AuditEntry {
    pub seq: u64,
    pub at: u64,
    pub event: u8,
    pub phase: u8,
    pub kind: u8,
    pub stage: u8,
    pub code: u8,
}

#[derive(NyxusData)]
#[repr(C)]
pub struct Data {
    pub(in crate::journal) first: Principal,
    pub(in crate::journal) legacy_binding: bool,
    pub(in crate::journal) count: u64,
    pub(in crate::journal) rows: [AuditEntry; CAP],
}

#[cdk_rsx_store::memory(owner = crate::journal)]
pub struct Memory;

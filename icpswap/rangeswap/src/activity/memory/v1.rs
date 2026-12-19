use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_reactor::Address;

/// This is the entire public projection. Never encode the private operation
/// in a Reactor request or use a trader principal as its origin.
#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, NyxusData)]
pub struct FillRecord {
    pub zero_for_one: bool,
    pub requested: u64,
    pub effective: u64,
    pub minimum: u64,
    pub swap_fee: u64,
    pub residual: u64,
    pub gross: u64,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::activity) peer: Principal,
    pub(in crate::activity) consumer: bool,
    pub(in crate::activity) count: u64,
    pub(in crate::activity) records: cdk_rsx_collections::nyxus::Map<u64, FillRecord>,
    pub(in crate::activity) confirmed: u64,
    // The operation ID is (address.canister, pending), with zero for idle.
    pub(in crate::activity) pending: u64,
    pub(in crate::activity) address: Address,
}

#[cdk_rsx_store::memory(owner = crate::activity)]
pub struct Memory;

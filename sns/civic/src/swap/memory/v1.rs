use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::Tagged;

#[repr(u8)]
#[derive(NyxusData, Tagged, Default, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    #[default]
    Pending = 0,
    Open = 1,
    Aborted = 2,
    Committed = 3,
    Live = 4,
}

// Takt and ledger operation numbers may include zero. Preserve presence
// with an explicit ABI tag instead of reserving a sentinel value.
#[repr(C, u8)]
#[derive(NyxusData, Tagged, Default, Clone, Copy, PartialEq, Eq)]
pub enum Receipt {
    #[default]
    Absent = 0,
    Id(u64) = 1,
}

impl Receipt {
    pub(in crate::swap) fn get(self) -> Option<u64> {
        match self {
            Self::Absent => None,
            Self::Id(id) => Some(id),
        }
    }
}

#[repr(C)]
#[derive(NyxusData, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct Terms {
    pub(in crate::swap) opens: u64,
    pub(in crate::swap) closes: u64,
    pub(in crate::swap) min_bid: u64,
    pub(in crate::swap) max_bid: u64,
    pub(in crate::swap) min_raise: u64,
    pub(in crate::swap) cap: u64,
    pub(in crate::swap) min_buyers: u64,
    pub(in crate::swap) pool: u64,
    pub(in crate::swap) icp_fee: u64,
    pub(in crate::swap) token_fee: u64,
}

#[repr(C)]
#[derive(NyxusData, Default, Clone, Copy)]
pub struct Book {
    pub(in crate::swap) phase: Phase,
    pub(in crate::swap) epoch: u64,
    pub(in crate::swap) terms: Terms,
    pub(in crate::swap) raised: u64,
    pub(in crate::swap) buyers: u64,
    pub(in crate::swap) settled: u64,
    pub(in crate::swap) allocated: u64,
    pub(in crate::swap) residue_pending: u64,
    pub(in crate::swap) residue_operation: Receipt,
    pub(in crate::swap) residue_paid: bool,
    pub(in crate::swap) activating: bool,
}

#[repr(C)]
#[derive(NyxusData, Default, Clone, Copy)]
pub struct Record {
    pub(in crate::swap) rank: u64,
    pub(in crate::swap) accepted: u64,
    pub(in crate::swap) execution: Receipt,
    pub(in crate::swap) funding_operation: Receipt,
    pub(in crate::swap) stake: u64,
    pub(in crate::swap) neuron: u64,
    pub(in crate::swap) sweep_operation: Receipt,
    pub(in crate::swap) refund_generation: u64,
    pub(in crate::swap) refund_pending: u64,
    pub(in crate::swap) refund_operation: Receipt,
    pub(in crate::swap) last_refund: u64,
}

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::swap) book: Book,
    pub(in crate::swap) accounts: Map<Principal, Record>,
    // Only accepted bidders appear on the public roll. An unconfirmed
    // depositor may have a refund record without occupying a neuron slot.
    pub(in crate::swap) roll: Vec<Principal>,
    pub(in crate::swap) waiting: Map<u64, Principal>,
    pub(in crate::swap) executions: Map<u64, Principal>,
}

#[cdk_rsx_store::memory(owner = crate::swap)]
pub struct Memory;

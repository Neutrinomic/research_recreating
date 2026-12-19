pub use super::v1::{Book, Phase, Record, Terms};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Set, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData, Default, Clone, Copy)]
pub struct Ticket {
    pub(in crate::swap) id: u64,
    pub(in crate::swap) amount: u64,
    pub(in crate::swap) created_ns: u64,
    pub(in crate::swap) source: [u8; 32],
    pub(in crate::swap) has_source: bool,
}

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::swap) book: Book,
    pub(in crate::swap) accounts: Map<Principal, Record>,
    pub(in crate::swap) roll: Vec<Principal>,
    pub(in crate::swap) waiting: Map<u64, Principal>,
    pub(in crate::swap) executions: Map<u64, Principal>,
    pub(in crate::swap) sequence: u64,
    pub(in crate::swap) tickets: Map<Principal, Ticket>,
    pub(in crate::swap) order: Map<u64, Principal>,
    // A ticket can be cancelled or purged after its owner sent a deposit.
    pub(in crate::swap) protected: Set<Principal>,
}

#[cdk_rsx_store::memory(owner = crate::swap)]
pub struct Memory;

impl From<super::v1::Data> for Data {
    fn from(old: super::v1::Data) -> Self {
        Self {
            book: old.book,
            accounts: old.accounts,
            roll: old.roll,
            waiting: old.waiting,
            executions: old.executions,
            ..Self::default()
        }
    }
}

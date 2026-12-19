//! Preserve all V3 records and the private transaction cut. Only successful
//! protocol collections append to this separate public projection.
pub use super::v3::*;
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec as RetainedVec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub(in crate::book) struct Claim {
    pub(in crate::book) timestamp_ns: u64,
    pub(in crate::book) amount0: u64,
    pub(in crate::book) amount1: u64,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::book) expanded: bool,
    pub(in crate::book) policy: Policy,
    pub(in crate::book) portfolio: crate::positions::Indexed,
    pub(in crate::book) work: crate::positions::Ticket,
    pub(in crate::book) work_epoch: u64,
    pub(in crate::book) ledgers: [Principal; 2],
    pub(in crate::book) fees: [u64; 2],
    pub(in crate::book) mode: u8,
    pub(in crate::book) epoch: u64,
    pub(in crate::book) accounts: RetainedVec<Account>,
    pub(in crate::book) owners: Map<Principal, u16>,
    pub(in crate::book) requests: Map<u128, u32>,
    pub(in crate::book) receipts: Map<u128, u32>,
    pub(in crate::book) order_exits: Map<u128, u32>,
    pub(in crate::book) rows: Map<u32, Row>,
    pub(in crate::book) count: u32,
    pub(in crate::book) worker_turns: u32,
    pub(in crate::book) pending: Map<u32, u8>,
    pub(in crate::book) oldest: Map<u128, u8>,
    pub(in crate::book) open_count: [u32; 36],
    pub(in crate::book) open_gross: [u64; 36],
    pub(in crate::book) market: crate::amm::Indexed,
    pub(in crate::book) inventory: [u64; 2],
    pub(in crate::book) transactions: crate::book::transactions::Queue,
    pub(in crate::book) transactions_height: u64,
    pub(in crate::book) transactions_hash: [u8; 32],
    pub(in crate::book) unindexed_records: u64,
    pub(in crate::book) prior_last_ns: u64,
    pub(in crate::book) claims: Map<u32, Claim>,
}

#[cdk_rsx_store::memory(owner = crate::book)]
pub struct Memory;

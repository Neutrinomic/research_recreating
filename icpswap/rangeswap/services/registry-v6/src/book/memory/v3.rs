//! V2 account, pool and receipt types remain authoritative. Terminal recovery
//! uses its own per-owner sequence and never writes an ordinary receipt.
pub use super::v2::{
    Account, Batch, CAP, Controls, EDITS, EXIT_TRIES, GENERAL, Job, MAX_RIGHTS, POOLS, Pair, Pool,
    Proposal, Release, Request, Roles, Row, Spend, Summary, TOKENS, Token, USERS,
};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Set, Vec as RetainedVec};
use cdk_rsx_engine_nyxus::NyxusData;
use serde::{Deserialize, Serialize};

pub const PROTECTED: u32 = 16;
pub const SHARED: u32 = 5600;
pub const EXTRA: usize = USERS * PROTECTED as usize + SHARED as usize;
const _: () = assert!(CAP + EXTRA <= u16::MAX as usize);

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, NyxusData, Serialize, Deserialize)]
pub struct ExitTerms {
    pub owner: Principal,
    pub sequence: u32,
    pub ledger: Principal,
    pub gross: u64,
    pub fee: u64,
    pub revision: u16,
    pub anchor: u64,
    pub expires: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, NyxusData)]
pub struct ExitRow {
    pub terms: ExitTerms,
    pub ordinal: u64,
    pub created: u64,
    pub resolved: u64,
    pub state: u8,
    pub block: u64,
}

#[repr(C)]
#[derive(NyxusData)]
#[cfg_attr(test, derive(Clone))]
pub struct Data {
    pub(in crate::book) controls: Controls,
    pub(in crate::book) count: u16,
    pub(in crate::book) rows: RetainedVec<Row>,
    pub(in crate::book) users: RetainedVec<Account>,
    pub(in crate::book) vacant: Set<u16>,
    pub(in crate::book) owners: Map<Principal, u16>,
    pub(in crate::book) stats: Map<Principal, Summary>,
    pub(in crate::book) requests: Map<(Principal, u64), u16>,
    pub(in crate::book) filtered: Set<(Principal, u8, u64)>,
    pub(in crate::book) receipts: Set<u64>,
    pub(in crate::book) rights: Set<(Principal, Principal, Principal, u32)>,
    pub(in crate::book) free: u64,
    pub(in crate::book) escrow: u64,
    pub(in crate::book) earned: u64,
    pub(in crate::book) transfers: u16,
    pub(in crate::book) exits: Map<(Principal, u32), ExitRow>,
    pub(in crate::book) latest: Map<Principal, u32>,
    pub(in crate::book) shared_used: u32,
}

#[cdk_rsx_store::memory(owner = crate::book)]
pub struct Memory;

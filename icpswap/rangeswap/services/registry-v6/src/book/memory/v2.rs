//! Stable V1 rows, controller facts and immutable ticket numbering. V2 stores
//! wallet evidence in retained vectors and separately ordered indexes.
pub use super::v1::{
    Account, Batch, Job, Pair, Pool, Proposal, Release, Request, Roles, Row, Spend, Token,
};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Set, Vec as RetainedVec};
use cdk_rsx_engine_nyxus::NyxusData;

pub const GENERAL: usize = 32768;
pub const USERS: usize = 1024;
pub const MAX_RIGHTS: usize = 1024;
pub const EXIT_TRIES: u8 = 4;
pub const CAP: usize = GENERAL + MAX_RIGHTS + USERS * EXIT_TRIES as usize;
pub const POOLS: usize = 128;
pub const TOKENS: usize = 128;
pub const EDITS: u16 = 4096;
const _: () = assert!(CAP <= u16::MAX as usize && POOLS <= u8::MAX as usize);
const _: () = assert!(GENERAL as u128 * 1_000_000_000_000 < u64::MAX as u128);

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Controls {
    pub(in crate::book) roles: Roles,
    pub(in crate::book) batches: [Batch; 16],
    pub(in crate::book) spends: [Spend; 16],
    pub(in crate::book) release: Release,
    pub(in crate::book) jobs: [Job; POOLS],
    pub(in crate::book) weights: [u32; POOLS],
    pub(in crate::book) ledger: Principal,
    pub(in crate::book) governance: Principal,
    pub(in crate::book) operator: Principal,
    pub(in crate::book) enabled: bool,
    pub(in crate::book) ready: bool,
    pub(in crate::book) hash: [u8; 32],
    pub(in crate::book) price: u64,
    pub(in crate::book) fee: u64,
    pub(in crate::book) changes: u16,
    pub(in crate::book) pools: [Pool; POOLS],
    pub(in crate::book) tokens: [Token; TOKENS],
}

#[repr(C)]
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, NyxusData)]
pub struct Summary {
    pub(in crate::book) high: u64,
    pub(in crate::book) pending: u16,
    pub(in crate::book) rights: u16,
    pub(in crate::book) exits: u8,
    pub(in crate::book) funding: bool,
    pub(in crate::book) funded: bool,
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
}

#[cdk_rsx_store::memory(owner = crate::book)]
pub struct Memory;

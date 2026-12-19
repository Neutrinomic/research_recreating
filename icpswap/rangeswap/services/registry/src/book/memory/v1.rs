use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use serde::{Deserialize, Serialize};

pub const GENERAL: usize = 128;
pub const CAP: usize = 256;
pub const USERS: usize = 32;
pub const POOLS: usize = 32;
pub const TOKENS: usize = 32;
pub const MAX_RIGHTS: usize = 64;

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, NyxusData, Serialize, Deserialize)]
pub struct Pair {
    pub a: Principal,
    pub b: Principal,
    pub tier: u32,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, NyxusData, Serialize, Deserialize)]
pub struct Request {
    pub id: u64,
    pub kind: u8,
    pub amount: u64,
    pub fee: u64,
    pub link: u64,
    pub pair: Pair,
    pub sqrt: [u64; 3],
    pub expires: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, NyxusData)]
pub struct Row {
    pub owner: Principal,
    pub req: Request,
    pub ticket: u64,
    pub state: u8,
    pub timestamp: u64,
    pub block: u64,
    pub slot: u8,
    pub creation: u64,
    pub pool: Principal,
    pub fees: [u64; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData)]
pub struct Account {
    pub owner: Principal,
    pub high: u64,
    pub free: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData)]
pub struct Token {
    pub ledger: Principal,
    pub fee: u64,
    pub enabled: bool,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData)]
pub struct Pool {
    pub id: Principal,
    pub pair: Pair,
    pub creator: Principal,
    pub creation: u64,
    pub phase: u8,
    pub hash: [u8; 32],
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Data {
    pub(in crate::book) roles: Roles,
    pub(in crate::book) batches: [Batch; 16],
    pub(in crate::book) spends: [Spend; 16],
    pub(in crate::book) release: Release,
    pub(in crate::book) jobs: [Job; 32],
    pub(in crate::book) weights: [u32; 32],
    pub(in crate::book) ledger: Principal,
    pub(in crate::book) governance: Principal,
    pub(in crate::book) operator: Principal,
    pub(in crate::book) enabled: bool,
    pub(in crate::book) ready: bool,
    pub(in crate::book) hash: [u8; 32],
    pub(in crate::book) price: u64,
    pub(in crate::book) fee: u64,
    pub(in crate::book) count: u16,
    pub(in crate::book) changes: u16,
    pub(in crate::book) rows: [Row; 256],
    pub(in crate::book) users: [Account; 32],
    pub(in crate::book) pools: [Pool; 32],
    pub(in crate::book) tokens: [Token; 32],
}

#[cdk_rsx_store::memory(owner = crate::book)]
pub struct Memory;

impl Default for Pair {
    fn default() -> Self {
        Self {
            a: Principal::anonymous(),
            b: Principal::anonymous(),
            tier: Default::default(),
        }
    }
}

impl Default for Row {
    fn default() -> Self {
        Self {
            owner: Principal::anonymous(),
            req: Default::default(),
            ticket: Default::default(),
            state: Default::default(),
            timestamp: Default::default(),
            block: Default::default(),
            slot: Default::default(),
            creation: Default::default(),
            pool: Principal::anonymous(),
            fees: Default::default(),
        }
    }
}

impl Default for Account {
    fn default() -> Self {
        Self {
            owner: Principal::anonymous(),
            high: Default::default(),
            free: Default::default(),
        }
    }
}

impl Default for Token {
    fn default() -> Self {
        Self {
            ledger: Principal::anonymous(),
            fee: Default::default(),
            enabled: Default::default(),
        }
    }
}

impl Default for Pool {
    fn default() -> Self {
        Self {
            id: Principal::anonymous(),
            pair: Default::default(),
            creator: Principal::anonymous(),
            creation: Default::default(),
            phase: Default::default(),
            hash: [0; 32],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, NyxusData, Serialize, Deserialize)]
pub struct Release {
    pub version: u64,
    pub hash: [u8; 32],
    pub size: u32,
    pub parts: u8,
    pub hashes: [[u8; 32]; 8],
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Debug, NyxusData)]
pub struct Job {
    pub id: u64,
    pub version: u64,
    pub requester: Principal,
    pub hash: [u8; 32],
    pub target: Principal,
    pub cycles: u64,
    pub weight: u32,
    pub phase: u8,
    pub next: u8,
    pub before: u64,
    pub after: u64,
}
impl Default for Job {
    fn default() -> Self {
        Self {
            id: 0,
            version: 0,
            requester: Principal::anonymous(),
            hash: [0; 32],
            target: Principal::anonymous(),
            cycles: 0,
            weight: 0,
            phase: 0,
            next: 0,
            before: 0,
            after: 0,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Serialize, Deserialize)]
pub struct Roles {
    pub admins: [Principal; 8],
    pub validators: [Principal; 8],
}
impl Default for Roles {
    fn default() -> Self {
        Self {
            admins: [Principal::anonymous(); 8],
            validators: [Principal::anonymous(); 8],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Serialize, Deserialize)]
pub struct Proposal {
    pub id: u64,
    pub stamp: u16,
    pub op: u8,
    pub value: u8,
    pub subject: Principal,
    pub n: u8,
    pub targets: [u64; 8],
    pub versions: [u64; 8],
}
impl Default for Proposal {
    fn default() -> Self {
        Self {
            id: 0,
            stamp: 0,
            op: 0,
            value: 0,
            subject: Principal::anonymous(),
            n: 0,
            targets: [0; 8],
            versions: [0; 8],
        }
    }
}
#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData)]
pub struct Batch {
    pub caller: Principal,
    pub plan: Proposal,
    pub states: [u8; 8],
    pub floor: [u64; 8],
    pub observed: [u64; 8],
}
impl Default for Batch {
    fn default() -> Self {
        Self {
            caller: Principal::anonymous(),
            plan: Proposal::default(),
            states: [0; 8],
            floor: [0; 8],
            observed: [0; 8],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData, Serialize, Deserialize)]
pub struct Spend {
    pub id: u64,
    pub recipient: Principal,
    pub gross: u64,
    pub fee: u64,
    pub stamp: u16,
    pub balance: u64,
    pub time: u64,
    pub state: u8,
    pub block: u64,
}
impl Default for Spend {
    fn default() -> Self {
        Self {
            id: 0,
            recipient: Principal::anonymous(),
            gross: 0,
            fee: 0,
            stamp: 0,
            balance: 0,
            time: 0,
            state: 0,
            block: 0,
        }
    }
}

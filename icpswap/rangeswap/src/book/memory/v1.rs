use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use serde::{Deserialize, Serialize};

use cdk_rsx_collections::nyxus::{Map, Vec as RetainedVec};

// Allocation ceilings for a single provisioning epoch. All entries are
// allocated on first use. These are storage guards, not throughput targets.
pub const USERS: usize = 4096;
pub const GENERAL: usize = 32768;
pub const EXIT_TRIES: u8 = 8;
pub const CAP: usize = GENERAL + 64 + 2 * USERS * EXIT_TRIES as usize;
const _: () = assert!(CAP < u32::MAX as usize);
pub const DIRECT: u8 = 0;
pub const STAGED: u8 = 1;
pub const PULL: u8 = 2;
pub const DEPOSIT: u8 = 3;
pub const DEPOSIT_FROM: u8 = 4;
pub const WITHDRAW: u8 = 5;

pub const LIQUIDITY: u8 = 6;
pub const LP_DONE: u8 = 7;
pub const PENDING: u8 = 1;
pub const FILLED: u8 = 2;
pub const REFUNDED: u8 = 3;
pub const DENIED: u8 = 4;
pub const DEPOSITED: u8 = 5;
pub const WITHDRAWING: u8 = 6;

pub const RESERVED: u8 = 1;
pub const SENT: u8 = 2;
// 3 projects an unresolved Takt call. Its reservation stays SENT.
pub const PAID: u8 = 4;
pub const RELEASED: u8 = 5;
pub const DUST: u8 = 6;
pub const FEE_HOLD: u8 = 7;
pub const DISPUTED: u8 = 8;
pub const MAX_FEE_REFUSALS: u8 = 4;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, NyxusData, Serialize, Deserialize)]
pub struct Terms {
    pub id: u64,
    pub route: u8,
    pub zero_for_one: bool,
    pub amount: u64,
    pub minimum: u64,
    pub partial: bool,
    pub fees: [u64; 2],
    pub expires: u64,
    pub custom: bool,
    pub sub: [u8; 32],
}
impl Terms {
    pub fn input(&self) -> usize {
        usize::from(!self.zero_for_one)
    }
    pub fn funded(&self) -> bool {
        matches!(self.route, STAGED | PULL | DEPOSIT | DEPOSIT_FROM)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, NyxusData, PartialEq, Eq)]
pub struct Payment {
    pub state: u8,
    pub gross: u64,
    pub fee: u64,
    pub block: u64,
    pub sent_at: u64,
    pub fee_refusals: u8,
    pub assigned: bool,
    pub execution: u64,
    pub epoch: u64,
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData, Debug, PartialEq, Eq)]
pub struct Account {
    pub owner: Principal,
    pub available: [u64; 2],
    pub high: u64,
    pub reserved: [u64; 2],
    pub pending_funding: u16,
    pub exits: [u8; 2],
}
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData, Debug, PartialEq, Eq)]
pub struct Row {
    pub created: u64,
    pub command: crate::positions::Command,
    pub position: u64,
    pub order: u64,
    pub order_state: u8,
    pub user: u16,
    pub terms: Terms,
    pub decision: u8,
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
    pub tick: i32,
    pub legs: [Payment; 3],
}
impl Row {
    pub fn asset(&self, leg: usize) -> usize {
        if self.terms.route == LIQUIDITY && leg != 0 {
            leg - 1
        } else if leg == 1 && !matches!(self.terms.route, WITHDRAW | crate::book::renewal::ROUTE) {
            1 - self.terms.input()
        } else {
            self.terms.input()
        }
    }
    pub fn settled(&self) -> bool {
        self.decision > PENDING
            && self
                .legs
                .iter()
                .all(|l| !matches!(l.state, RESERVED | SENT | FEE_HOLD | DISPUTED))
    }
}
#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::book) policy: Policy,
    pub(in crate::book) portfolio: crate::positions::Portfolio,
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
    pub(in crate::book) market: crate::amm::Market,
    pub(in crate::book) inventory: [u64; 2],
}

#[cdk_rsx_store::memory(owner = crate::book)]
pub struct Memory;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Serialize, Deserialize)]
pub struct Activation {
    pub registry: Principal,
    pub creation: u64,
    pub creator: Principal,
    pub ledgers: [Principal; 2],
    pub fees: [u64; 2],
    pub tier: u32,
    pub spacing: i32,
    pub sqrt: [u64; 3],
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
pub struct AccessRule {
    pub principal: Principal,
    pub role: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
pub struct Policy {
    pub activation: Activation,
    pub retired: bool,
    pub receiver: Principal,
    pub roles: [AccessRule; 32],
    pub changes: u16,
    pub repricings: u16,
    pub refreshed_at: u64,
    pub modes: u8,
    pub orders: bool,
    pub last_collection: u64,
}

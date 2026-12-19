use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;

pub const MAX: usize = 32;
pub const CAP: usize = 128;
pub const NEVER: Principal = Principal::anonymous();

#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Policy {
    pub icp_seconds: u64,
    pub other_seconds: u64,
    pub delay: u64,
    pub max_age: u64,
    pub slippage: u32,
    pub deviation: u32,
    pub automatic: bool,
    pub to_ics: bool,
    pub to_governance: bool,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            icp_seconds: 30 * 86400,
            other_seconds: 180 * 86400,
            delay: 1800,
            max_age: 86400,
            slippage: 500,
            deviation: 1000,
            automatic: false,
            to_ics: false,
            to_governance: false,
        }
    }
}

#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Route {
    pub pool: Principal,
    pub token0: Principal,
    pub token1: Principal,
    pub fee_ppm: u32,
    pub allowance0: bool,
    pub allowance1: bool,
    pub active: bool,
    pub listed: bool,
    pub sampled: u64,
    pub sqrt_lo: u64,
    pub sqrt_mid: u64,
    pub sqrt_hi: u64,
}

impl Default for Route {
    fn default() -> Self {
        Self {
            pool: NEVER,
            token0: NEVER,
            token1: NEVER,
            fee_ppm: 0,
            allowance0: false,
            allowance1: false,
            active: false,
            listed: true,
            sampled: 0,
            sqrt_lo: 0,
            sqrt_mid: 0,
            sqrt_hi: 0,
        }
    }
}
impl Route {
    pub fn token(&self, side: u8) -> Principal {
        if side == 0 { self.token0 } else { self.token1 }
    }
    pub fn side(&self, token: Principal) -> Option<u8> {
        (0..2).find(|s| self.token(*s) == token)
    }
}

// One command is retained until its final outcome. The ring contains
// completed commands only. Counters and IDs never wrap into a reused key.
#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Command {
    pub id: u64,
    pub actor: Principal,
    pub nonce: u64,
    pub forced: bool,
    pub started: u64,
    pub kind: u8,
    pub route: u8,
    pub side: u8,
    pub choice: u8,
    pub value: u64,
    pub amount: u64,
    pub recipient: Principal,
    pub stage: u8,
    pub code: u8,
    pub allowance: bool,
    pub sent_at: u64,
    pub sent_amount: u64,
    pub fee0: u64,
    pub fee1: u64,
    pub wallet_block: u64,
    pub wallet_ok: bool,
    pub reference: u64,
    pub quote: u64,
    pub quoted_input: u64,
    pub minimum: u64,
    pub expires: u64,
    pub pool_id: u64,
    pub deposited: u64,
    pub staged_residual: u64,
    pub output: u64,
    pub payout_block: u64,
    pub paid: u64,
    pub completed: u64,
}

impl Default for Command {
    fn default() -> Self {
        Self {
            id: 0,
            actor: NEVER,
            nonce: 0,
            forced: false,
            started: 0,
            kind: 0,
            route: 0,
            side: 0,
            choice: 0,
            value: 0,
            amount: 0,
            recipient: NEVER,
            stage: 0,
            code: 0,
            allowance: false,
            sent_at: 0,
            sent_amount: 0,
            fee0: 0,
            fee1: 0,
            wallet_block: 0,
            wallet_ok: false,
            reference: 0,
            quote: 0,
            quoted_input: 0,
            minimum: 0,
            expires: 0,
            pool_id: 0,
            deposited: 0,
            staged_residual: 0,
            output: 0,
            payout_block: 0,
            paid: 0,
            completed: 0,
        }
    }
}
impl Command {
    pub fn fee(&self, side: u8) -> u64 {
        if side == 0 { self.fee0 } else { self.fee1 }
    }
}

#[cdk_rsx::dto]
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct State {
    pub registry: Principal,
    pub synced: u64,
    pub sync_failed: bool,
    pub icp: Principal,
    pub ics: Principal,
    pub governance: Principal,
    pub count: u8,
    pub last_icp: u64,
    pub last_other: u64,
    pub last_check: u64,
    pub phase: u8,
    pub cursor: u8,
    pub next_swap: u64,
    pub include_other: bool,
    pub force: bool,
    pub automatic_id: u64,
    pub request: u64,
    pub completed: u64,
    pub lease: u64,
    pub generation: u64,
    pub policy: Policy,
    pub active: Command,
}

impl Default for State {
    fn default() -> Self {
        Self {
            registry: NEVER,
            synced: 0,
            sync_failed: false,
            icp: NEVER,
            ics: NEVER,
            governance: NEVER,
            count: 0,
            last_icp: 0,
            last_other: 0,
            last_check: 0,
            phase: 0,
            cursor: 0,
            next_swap: 0,
            include_other: false,
            force: false,
            automatic_id: 0,
            request: 0,
            completed: 0,
            lease: 0,
            generation: 0,
            policy: Policy::default(),
            active: Command::default(),
        }
    }
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::desk) state: State,
    pub(in crate::desk) routes: [Route; MAX],
    pub(in crate::desk) log: [Command; CAP],
}

#[cdk_rsx_store::memory(owner = crate::desk)]
pub struct Memory;

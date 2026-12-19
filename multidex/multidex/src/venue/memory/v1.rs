//! Bounded local simulation. Records stay in their venue's private Nyxus image.
//! Slot numbers are stable for the lifetime of a round. Zero is the dealer.
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;

pub const SEATS: usize = 16;
pub const ORDERS: usize = 128;
pub const FLOWS: usize = 128;
pub const TAPE: usize = 32;

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Player {
    pub owner: Principal,
    pub cash: u64,
    pub sol: u64,
    pub granted: u8,
    pub used: u64,
    pub lp_cash: u64,
    pub lp_sol: u64,
    pub pending_cost: u64,
    pub pending_sol: u64,
    pub deposited_sol: u64,
    pub flow_cash: i64,
    pub flow_sol: i64,
    pub retired: u64,
    pub volume: [u64; 2],
    pub samples: u8,
    pub passes: u8,
    pub level: u8,
}
impl Default for Player {
    fn default() -> Self {
        Self {
            owner: Principal::anonymous(),
            lp_cash: 0,
            lp_sol: 0,
            pending_cost: 0,
            pending_sol: 0,
            cash: 0,
            sol: 0,
            granted:0,
            used: 0,
            deposited_sol: 0,
            flow_cash: 0,
            flow_sol: 0,
            retired: 0,
            volume: [0; 2],
            samples: 0,
            passes: 0,
            level: 0,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
pub struct Ticket {
    pub kind: u8,
    pub owner: u8,
    pub key: u64,
    pub side: u8,
    pub quantity: u64,
    pub price: u64,
    pub filled: u64,
    pub fee: u64,
    pub status: u8,
    pub created_ns: u64,
    pub deadline_ns: u64,
}
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
pub struct Movement {
    pub owner: u8,
    pub key: u64,
    pub op: u8,
    pub asset: u8,
    pub amount: u64,
}
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
pub struct Trade {
    pub id: u64,
    pub price: u64,
    pub quantity: u64,
    pub buyer: u8,
    pub seller: u8,
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Market {
    pub round: u64,
    pub phase: u8,
    pub end_ns: u64,
    pub mark: u64,
    pub last_tick_ns: u64,
    pub bucket: u64,
    pub last_minute: u64,
    pub volume: [u64; 2],
    pub vault: u64,
    pub treasury: u64,
    pub dealer_cash: u64,
    pub dealer_sol: u64,
    pub count: u8,
    pub tickets: u16,
    pub movements: u16,
    pub fills: u64,
    pub players: [Player; SEATS],
    pub orders: [Ticket; ORDERS],
    pub flows: [Movement; FLOWS],
    pub trades: [Trade; TAPE],
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
pub struct ResultRow {
    pub player: u32,
    pub rank: u32,
    pub score: i64,
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Data {
    pub(crate) margin: crate::margin::State,

    pub(crate) funding: crate::funding::State,
    pub(crate) oracle: crate::oracle::State,
    pub(crate) vault: crate::vault::State,
    pub(crate) insurance: crate::insurance::State,
    pub(crate) swap: crate::swap::State,

    pub markets: [Market; 2],
    pub previous: [ResultRow; SEATS],
}

#[cdk_rsx_store::memory(owner = crate::venue)]
pub struct Memory;

use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

/// The neuron ID is the permanent index key. Keep scalar account fields
/// inline so publishing a roll does not deserialize each member separately.
#[repr(C)]
#[derive(NyxusData)]
pub struct Stake {
    pub(in crate::council) owner: Principal,
    pub(in crate::council) stake: u64,
    pub(in crate::council) delay: u64,
    pub(in crate::council) unlock: u64,
    pub(in crate::council) since: u64,
    pub(in crate::council) held: u64,
    pub(in crate::council) fees: u64,
    pub(in crate::council) follow: u64,
    pub(in crate::council) followers: Vec<u64>,
    pub(in crate::council) withdrawing: bool,
}

/// One cell in a 128-seat roll page. A stored zero is a preimage, distinct
/// from an empty cell. The permanent neuron index supplies the owner.
#[repr(C)]
#[derive(NyxusData, Default, Clone, Copy)]
pub struct Slot {
    pub(in crate::council) power: u64,
    pub(in crate::council) follow: u16,
    pub(in crate::council) start: u16,
    pub(in crate::council) count: u8,
    pub(in crate::council) vote: u8,
    pub(in crate::council) copied: bool,
    pub(in crate::council) saved: bool,
}

/// Each cell appends its ordered reverse edges once. The slice offsets
/// remain valid across later votes or preimages on the same page.
#[repr(C)]
#[derive(NyxusData, Default)]
pub struct RollPage {
    pub(in crate::council) cells: Vec<Slot>,
    pub(in crate::council) followers: Vec<u16>,
}

/// One entry per building or open proposal, at most 16. The history
/// reservation follows the proposal across publication and voting.
#[repr(C)]
#[derive(NyxusData, Clone, Copy, PartialEq, Eq)]
pub struct Active {
    pub(in crate::council) id: u64,
    pub(in crate::council) reserved: i32,
}

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::council) stats: Vec<u8>,
    pub(in crate::council) active: Vec<Active>,
    pub(in crate::council) owners: Map<Principal, u64>,
    pub(in crate::council) neurons: Map<u64, Stake>,
    pub(in crate::council) proposals: Map<u64, Vec<u8>>,
    pub(in crate::council) submitted_seats: u64,
    pub(in crate::council) pages: Map<[u64; 2], RollPage>,
    pub(in crate::council) registrations: Map<Principal, u64>,
    pub(in crate::council) allocated: u64,
    pub(in crate::council) participants: u64,
    pub(in crate::council) sequence: u64,
    pub(in crate::council) reads: Map<Principal, [u64; 2]>,
    pub(in crate::council) executions: cdk_rsx_collections::nyxus::Set<u64>,
    pub(in crate::council) epoch: Map<Principal, u64>,
    pub(in crate::council) exits: Map<Principal, Vec<u8>>,
    // Keep the revision and the old roll boundary after a disbursement.
    pub(in crate::council) motion_keys: Map<u64, Vec<u8>>,
    // Unused first attempts only. Order by decision second, then ID so
    // the next expiry never scans all historical proposals.
    pub(in crate::council) mandates: Map<[u64; 2], u8>,
}

#[cdk_rsx_store::memory(owner = crate::council)]
pub struct Memory;

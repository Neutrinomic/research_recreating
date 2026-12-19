use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

pub use super::v1::{Active, RollPage, Slot, Stake};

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
    // New installations store issuance terms here. A missing row on a
    // converted Council is the permanently disabled legacy profile.
    pub(in crate::council) launch_rewards: Vec<u8>,
    pub(in crate::council) accounts: Map<u64, Vec<u8>>,
    pub(in crate::council) children: Map<(Principal, u64), u8>,
    pub(in crate::council) vacant_children: Map<(Principal, u64), u8>,
    pub(in crate::council) child_exits: Map<u64, Vec<u8>>,
    pub(in crate::council) splits: Map<(Principal, u64), Vec<u8>>,
    pub(in crate::council) yes_owners: Map<(u64, Principal), u8>,
    pub(in crate::council) windows: Map<[u64; 2], i32>,
    pub(in crate::council) reward_state: Vec<u8>,
    pub(in crate::council) reward_polls: Map<[u64; 2], u8>,
    pub(in crate::council) reward_shares: Map<u64, Vec<u8>>,
    pub(in crate::council) maturities: Map<u64, Vec<u8>>,
    pub(in crate::council) mint_queue: Map<[u64; 2], u8>,
    // One active or latest merge per permanent neuron.
    pub(in crate::council) merges: Map<u64, Vec<u8>>,
}

#[cdk_rsx_store::memory(owner = crate::council)]
pub struct Memory;

// Move each retained tree without iterating through its contents.
impl From<super::v2::Data> for Data {
    fn from(old: super::v2::Data) -> Self {
        let super::v2::Data {
            stats,
            active,
            owners,
            neurons,
            proposals,
            submitted_seats,
            pages,
            registrations,
            allocated,
            participants,
            sequence,
            reads,
            executions,
            epoch,
            exits,
            motion_keys,
            mandates,
            launch_rewards,
            accounts,
            children,
            vacant_children,
            child_exits,
            splits,
            yes_owners,
            windows,
            reward_state,
            reward_polls,
            reward_shares,
            maturities,
            mint_queue,
        } = old;
        Self {
            stats,
            active,
            owners,
            neurons,
            proposals,
            submitted_seats,
            pages,
            registrations,
            allocated,
            participants,
            sequence,
            reads,
            executions,
            epoch,
            exits,
            motion_keys,
            mandates,
            launch_rewards,
            accounts,
            children,
            vacant_children,
            child_exits,
            splits,
            yes_owners,
            windows,
            reward_state,
            reward_polls,
            reward_shares,
            maturities,
            mint_queue,
            merges: Default::default(),
        }
    }
}

impl From<super::v1::Data> for Data {
    fn from(old: super::v1::Data) -> Self {
        super::v2::Data::from(old).into()
    }
}

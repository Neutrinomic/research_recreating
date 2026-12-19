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
    // Keep large patches out of the hot voting rows. Ranges let old
    // readers skip any number of consecutive new actions in one seek.
    pub(in crate::council) profile: Vec<u8>,
    pub(in crate::council) edits: Map<u64, Vec<u8>>,
    pub(in crate::council) edit_bytes: u64,
    pub(in crate::council) edit_runs: Map<u64, u64>,
    pub(in crate::council) rights: Map<u64, Vec<u8>>,
    pub(in crate::council) delegates: Map<(Principal, u64), u8>,
    pub(in crate::council) split_rights: Map<u64, u8>,
    pub(in crate::council) submitters: Map<u64, Principal>,
    pub(in crate::council) support: Map<u64, [u64; 2]>,
}

#[cdk_rsx_store::memory(owner = crate::council)]
pub struct Memory;

// Retain the existing indexes without visiting individual positions.
impl From<super::v4::Data> for Data {
    fn from(old: super::v4::Data) -> Self {
        Self {
            stats: old.stats,
            active: old.active,
            owners: old.owners,
            neurons: old.neurons,
            proposals: old.proposals,
            submitted_seats: old.submitted_seats,
            pages: old.pages,
            registrations: old.registrations,
            allocated: old.allocated,
            participants: old.participants,
            sequence: old.sequence,
            reads: old.reads,
            executions: old.executions,
            epoch: old.epoch,
            exits: old.exits,
            motion_keys: old.motion_keys,
            mandates: old.mandates,
            launch_rewards: old.launch_rewards,
            accounts: old.accounts,
            children: old.children,
            vacant_children: old.vacant_children,
            child_exits: old.child_exits,
            splits: old.splits,
            yes_owners: old.yes_owners,
            windows: old.windows,
            reward_state: old.reward_state,
            reward_polls: old.reward_polls,
            reward_shares: old.reward_shares,
            maturities: old.maturities,
            mint_queue: old.mint_queue,
            merges: old.merges,
            profile: old.profile,
            edits: old.edits,
            edit_bytes: old.edit_bytes,
            edit_runs: old.edit_runs,
            ..Default::default()
        }
    }
}
impl From<super::v3::Data> for Data {
    fn from(old: super::v3::Data) -> Self {
        super::v4::Data::from(old).into()
    }
}
impl From<super::v2::Data> for Data {
    fn from(old: super::v2::Data) -> Self {
        super::v4::Data::from(old).into()
    }
}
impl From<super::v1::Data> for Data {
    fn from(old: super::v1::Data) -> Self {
        super::v4::Data::from(old).into()
    }
}

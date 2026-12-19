use crate::funds::{Flow, Key, Route};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, Vec};
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData, Default)]
pub struct Data {
    pub(in crate::funds) last_id: u64,
    pub(in crate::funds) records: Map<u64, Vec<u8>>,
    pub(in crate::funds) latest: Map<Key, u64>,
    // Separate index for routes introduced by V2. Existing keys retain the
    // old layout and sort order, so upgrades do not rewrite the V1 tree.
    pub(in crate::funds) added: Map<Route, u64>,
    // Immutable first-dispatch authorizations, indexed by neuron and request.
    pub(in crate::funds) booked: Map<[u64; 2], Vec<u8>>,
    // A settlement starts at Fund and may add only its matching Sweep.
    pub(in crate::funds) first: Map<Flow, u64>,
    // Only blocked, expired sale legs may own a partial exclusion.
    // Operation -> [original creation time, replicated tip length, next exclusive end].
    pub(in crate::funds) scans: Map<u64, [u64; 3]>,
    // A block belongs to exactly one obligation on its originating ledger.
    pub(in crate::funds) receipts: Map<(Principal, u64), u64>,
}

#[cdk_rsx_store::memory(owner = crate::funds)]
pub struct Memory;

//! The private account card has no authority over the economic seat.
//! The value zero in touch identifies a permanent, credited profile.
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::{Map, String, Vec};
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Result, Scope};

#[repr(C)]
#[derive(NyxusData)]
pub(in crate::profile) struct Card {
    pub created_ns: u64,
    pub revision: u64,
    pub seen: u64,
    pub touch: u64,
    pub choices: [u32; 6],
    pub changes: u8,
    pub last: String,
    pub recent: Vec<String>,
}

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Data {
    pub(in crate::profile) sequence: u64,
    pub(in crate::profile) next_sweep_ns: u64,
    pub(in crate::profile) cards: Map<Principal, Card>,
    /// Break equal IC timestamps by successful touch sequence.
    pub(in crate::profile) drafts: Map<(u64, u64), Principal>,
}

#[cdk_rsx_store::memory(owner = crate::profile)]
pub struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(&KEY, Data::default())
}

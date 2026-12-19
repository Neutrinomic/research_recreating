//! Move the V1 byte vectors intact. Only roster receipts are new.
pub use super::v1::{Authority, Image, Slot};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Vec;
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(NyxusData)]
pub struct Staging {
    pub(in crate::releases) session: u64,
    pub(in crate::releases) uploader: Principal,
    pub(in crate::releases) digest: [u8; 32],
    pub(in crate::releases) size: u32,
    pub(in crate::releases) received: u32,
    pub(in crate::releases) sealed: bool,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Rotation {
    pub(in crate::releases) by: Principal,
    pub(in crate::releases) before: [Principal; 2],
    pub(in crate::releases) after: [Principal; 2],
    pub(in crate::releases) high: u64,
    pub(in crate::releases) version: u64,
    pub(in crate::releases) staged: Slot<Staging>,
}

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Data {
    pub(in crate::releases) authority: Slot<Authority>,
    pub(in crate::releases) high: u64,
    pub(in crate::releases) last_cleared: u64,
    pub(in crate::releases) pending: Slot<Image>,
    pub(in crate::releases) approved: Vec<Image>,
    pub(in crate::releases) rotations: Vec<Rotation>,
}

#[cdk_rsx_store::memory(owner = crate::releases)]
pub struct Memory;

//! Only the proposal ID and control decisions cross workflow turns.
//! The upgrade owner retains immutable, hash-checked bundles under its lock.
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::{Tagged, semantic_source};
use cdk_rsx_takt::{
    PayloadSize, Progress,
    memory::v1::{PayloadContract, Workflow},
};

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Mandate {
    pub id: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Inspected {
    pub id: u64,
    pub predecessor: bool,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Checked {
    pub id: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Paused {
    pub id: u64,
    pub paused: bool,
    pub drained: bool,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Ready {
    pub pause: Paused,
    pub predecessor: bool,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Sent {
    pub id: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Rejected {
    pub id: u64,
    pub paused: bool,
    pub reason: Reason,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Resumed {
    pub id: u64,
    pub reason: Reason,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Result {
    pub id: u64,
}

#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData, Tagged, serde::Serialize)]
pub enum Reason {
    Expired = 0,
    Stale = 1,
    Rejected = 2,
}

#[repr(C, u8)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData, Tagged)]
pub enum Decision {
    Permit(Sent) = 0,
    Deny(Rejected) = 1,
    Applied(Result) = 2,
}

#[repr(C, u8)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData, Tagged, Progress)]
pub enum Progress {
    Mandate(Mandate) = 0,
    Inspected(Inspected) = 1,
    Checked(Checked) = 2,
    Paused(Paused) = 3,
    Ready(Ready) = 4,
    Sent(Sent) = 5,
    Decision(Decision) = 6,
    Rejected(Rejected) = 7,
    Resumed(Resumed) = 8,
    Result(Result) = 9,
}

impl PayloadSize for Progress {
    fn payload_bytes(&self) -> usize {
        size_of::<Self>()
    }
}

// SAFETY: this file pins the layout and semantics of every retained stage.
unsafe impl PayloadContract for Progress {
    const CONTRACT: [u8; 32] = semantic_source("civic/upgrade/v1", &[include_str!("v1.rs")]);
}

pub type Error = u32;
pub type Memory = Workflow<Progress, Error>;

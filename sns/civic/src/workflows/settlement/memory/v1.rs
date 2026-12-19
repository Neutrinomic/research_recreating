//! The workflow retains references to the original holds. Transfer bytes live
//! only in the funds owner and are never rebuilt from a caller's arguments.
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::{Tagged, semantic_source};
use cdk_rsx_takt::{
    PayloadSize, Progress,
    memory::v1::{PayloadContract, Workflow},
};

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Bid {
    pub owner: Principal,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Allocation {
    pub owner: Principal,
    pub operation: u64,
    pub stake: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Funded {
    pub allocation: Allocation,
    pub block: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Stake {
    pub owner: Principal,
    pub stake: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Registered {
    pub stake: Stake,
    pub neuron: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Sweep {
    pub owner: Principal,
    pub operation: u64,
    pub neuron: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Swept {
    pub sweep: Sweep,
    pub block: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Settled {
    pub neuron: u64,
}

#[repr(C, u8)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData, Tagged, Progress)]
pub enum Progress {
    Bid(Bid) = 0,
    Allocation(Allocation) = 1,
    Funded(Funded) = 2,
    Stake(Stake) = 3,
    Registered(Registered) = 4,
    Sweep(Sweep) = 5,
    Swept(Swept) = 6,
    Settled(Settled) = 7,
}

impl PayloadSize for Progress {
    fn payload_bytes(&self) -> usize {
        size_of::<Self>()
    }
}

// SAFETY: all persisted stages and their field meanings are defined in this file.
unsafe impl PayloadContract for Progress {
    const CONTRACT: [u8; 32] = semantic_source("civic/settlement/v1", &[include_str!("v1.rs")]);
}

pub type Error = u32;
pub type Memory = Workflow<Progress, Error>;

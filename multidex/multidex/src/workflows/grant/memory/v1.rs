use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::{Tagged, semantic_source};
use cdk_rsx_takt::{
    PayloadSize, Progress,
    memory::v1::{PayloadContract, Workflow},
};

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Claim {
    pub player: Principal,
}

#[repr(C, u8)]
#[derive(Clone, Copy, NyxusData, Tagged, Progress)]
pub enum Progress {
    Claim(Claim) = 0,
}

impl PayloadSize for Progress {
    fn payload_bytes(&self) -> usize {
        size_of::<Self>()
    }
}

// SAFETY: this file owns every retained claim field and its meaning.
unsafe impl PayloadContract for Progress {
    const CONTRACT: [u8; 32] = semantic_source("multidex/grant/v1", &[include_str!("v1.rs")]);
}

pub type Error = u32;
pub type Memory = Workflow<Progress, Error>;

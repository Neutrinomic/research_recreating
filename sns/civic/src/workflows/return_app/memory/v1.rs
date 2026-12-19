//! Only a target and the verified controller-change number travel between
//! turns. The recorded custody hold supplies the immutable destination.
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::{Tagged, semantic_source};
use cdk_rsx_takt::{
    PayloadSize, Progress,
    memory::v1::{PayloadContract, Workflow},
};

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Request {
    pub app: Principal,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Permit {
    pub app: Principal,
    pub secured_at: u64,
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData)]
pub struct Receipt {
    pub app: Principal,
    pub restored_at: u64,
}

#[repr(C, u8)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData, Tagged)]
pub enum Decision {
    Send(Permit) = 0,
    Confirm(Receipt) = 1,
    Recheck(Request) = 2,
}

#[repr(C, u8)]
#[derive(Clone, Copy, PartialEq, Eq, NyxusData, Tagged, Progress)]
pub enum Progress {
    Request(Request) = 0,
    Permit(Permit) = 1,
    Receipt(Receipt) = 2,
    Decision(Decision) = 3,
}

impl PayloadSize for Progress {
    fn payload_bytes(&self) -> usize {
        size_of::<Self>()
    }
}

// SAFETY: this file pins the layout and semantics of every retained stage.
unsafe impl PayloadContract for Progress {
    const CONTRACT: [u8; 32] = semantic_source("civic/return_app/v1", &[include_str!("v1.rs")]);
}

pub type Error = u32;
pub type Memory = Workflow<Progress, Error>;

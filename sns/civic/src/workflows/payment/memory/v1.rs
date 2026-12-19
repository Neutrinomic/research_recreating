//! Each execution refers to one immutable debit in the funds owner. Its ID is
//! independent of the Takt execution ID, including on the swap canister where
//! the funds owner also journals settlement payments.
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::{Tagged, semantic_source};
use cdk_rsx_takt::{
    PayloadSize, Progress,
    memory::v1::{PayloadContract, Workflow},
};

#[repr(C, u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Tagged)]
pub enum Decision {
    Declined = 0,
    Paid(u64) = 1,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
pub struct Receipt {
    pub operation: u64,
    pub decision: Decision,
}

#[repr(C, u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Tagged, Progress)]
pub enum Progress {
    Reserved(u64) = 0,
    Ready(u64) = 1,
    Receipt(Receipt) = 2,
    Final(Receipt) = 3,
}

impl PayloadSize for Progress {
    fn payload_bytes(&self) -> usize {
        size_of::<Self>()
    }
}

// SAFETY: this version defines the complete fixed-size retained payload.
unsafe impl PayloadContract for Progress {
    const CONTRACT: [u8; 32] = semantic_source("civic/payment/v1", &[include_str!("v1.rs")]);
}

pub type Error = u32;
pub type Memory = Workflow<Progress, Error>;

use crate::workflows::{Receipt, Ticket};
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_memory_abi::{Tagged, semantic_source};
use cdk_rsx_takt::{
    PayloadSize, Progress,
    memory::v1::{PayloadContract, Workflow},
};
#[repr(C, u8)]
#[derive(Clone, Copy, NyxusData, Tagged, Progress)]
pub enum Progress {
    Leg(Ticket) = 0,
    Evidence(Receipt) = 1,
    Disposition(Ticket) = 2,
}
impl PayloadSize for Progress {
    fn payload_bytes(&self) -> usize {
        size_of::<Self>()
    }
}
// SAFETY: Both payloads are fixed-layout owned values. Freeze their shared
// source with the variant tags so a changed interpretation cannot go unnoticed.
unsafe impl PayloadContract for Progress {
    const CONTRACT: [u8; 32] = semantic_source(
        "rangeswap/ledger-leg/v1",
        &[include_str!("v1.rs"), include_str!("../../payload.rs")],
    );
}
pub type Error = u32;
pub type Memory = Workflow<Progress, Error>;

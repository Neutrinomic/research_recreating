use cdk_rsx_engine_nyxus::NyxusData;
#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData)]
pub struct Ticket {
    pub slot: u32,
    pub leg: u8,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, NyxusData)]
pub struct Receipt {
    pub ticket: Ticket,
    pub verdict: u8,
    pub block: u64,
}

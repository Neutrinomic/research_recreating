// The public command, route, policy and state shapes remain the V1 contracts.
pub use super::v1::{Command, NEVER, Policy, Route, State};
use cdk_rsx_engine_nyxus::NyxusData;

pub const MAX: usize = 128;
pub const CAP: usize = 512;
const _: () = assert!(MAX * 2 == u8::MAX as usize + 1 && CAP > MAX * 3);

#[repr(C)]
#[derive(NyxusData)]
pub struct Data {
    pub(in crate::desk) state: State,
    // Side 255 and the exclusive endpoint 256 both project to u8::MAX.
    pub(in crate::desk) at_end: bool,
    // Exclusive ID of the last row already gone when the ring was enlarged.
    pub(in crate::desk) prior_floor: u64,
    pub(in crate::desk) routes: [Route; MAX],
    pub(in crate::desk) log: [Command; CAP],
}

#[cdk_rsx_store::memory(owner = crate::desk)]
pub struct Memory;

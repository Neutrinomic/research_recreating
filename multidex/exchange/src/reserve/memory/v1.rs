use crate::state::ASSETS;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Result, Scope};

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Data {
    pub(in crate::reserve) frozen: [bool; ASSETS],
    pub(in crate::reserve) movement: [u64; ASSETS],
}

#[cdk_rsx_store::memory(owner = crate::reserve, sources = [include_str!("../../state.rs")])]
pub struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(&KEY, Data::default())
}

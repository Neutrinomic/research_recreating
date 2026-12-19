use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Vec;
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Authority {
    pub(in crate::releases) registry: Principal,
    pub(in crate::releases) role: u8,
    pub(in crate::releases) uploaders: [Principal; 2],
    pub(in crate::releases) approver: Principal,
}

#[repr(C)]
#[derive(NyxusData)]
pub struct Image {
    pub(in crate::releases) session: u64,
    pub(in crate::releases) uploader: Principal,
    pub(in crate::releases) digest: [u8; 32],
    pub(in crate::releases) size: u32,
    pub(in crate::releases) bytes: Vec<u8>,
    pub(in crate::releases) sealed: bool,
}

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Data {
    pub(in crate::releases) authority: Slot<Authority>,
    pub(in crate::releases) high: u64,
    pub(in crate::releases) last_cleared: u64,
    pub(in crate::releases) pending: Slot<Image>,
    pub(in crate::releases) approved: Vec<Image>,
}

#[cdk_rsx_store::memory(owner = crate::releases)]
pub struct Memory;

// Retained optional values have a fixed explicit discriminant.
#[repr(C, u8)]
#[derive(Default, NyxusData, cdk_rsx_memory_abi::Tagged)]
pub enum Slot<T: NyxusData> {
    #[default]
    Empty = 0,
    Value(T) = 1,
}
impl<T: NyxusData> Slot<T> {
    pub(in crate::releases) fn as_ref(&self) -> Option<&T> {
        match self {
            Self::Empty => None,
            Self::Value(v) => Some(v),
        }
    }
    pub(in crate::releases) fn as_mut(&mut self) -> Option<&mut T> {
        match self {
            Self::Empty => None,
            Self::Value(v) => Some(v),
        }
    }
    pub(in crate::releases) fn take(&mut self) -> Option<T> {
        match std::mem::replace(self, Self::Empty) {
            Self::Empty => None,
            Self::Value(v) => Some(v),
        }
    }
}

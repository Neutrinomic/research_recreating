use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub struct Change {
    pub actor: Principal,
    pub at: u64,
    pub members: [Principal; 8],
    pub count: u8,
}

#[repr(C)]
#[derive(Default, NyxusData)]
pub struct Data {
    pub revisions: Map<u64, Change>,
}

cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = Data,
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) directory: crate::directory::memory::v1::Memory,
    }
}

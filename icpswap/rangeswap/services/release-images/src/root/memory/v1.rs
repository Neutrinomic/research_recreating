cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) releases: crate::releases::memory::v1::Memory,
    }
}

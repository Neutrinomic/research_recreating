cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) desk: crate::desk::memory::v1::Memory,
        pub(in crate::root) journal: crate::journal::memory::v1::Memory,
    }
}

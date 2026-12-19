cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) recovery: crate::recovery::memory::v1::Memory,
        pub(in crate::root) book: crate::book::memory::v4::Memory,
        pub(in crate::root) activity: crate::activity::memory::v1::Memory,
        pub(in crate::root) history: cdk_rsx_rechain::memory::v1::Memory,
        pub(in crate::root) runtime: cdk_rsx_reactor::memory::v1::RuntimeMemory,
        pub(in crate::root) reactor: cdk_rsx_reactor::memory::v1::ReactorMemory,
        pub(in crate::root) takt: cdk_rsx_takt::memory::v1::RuntimeMemory,
        pub(in crate::root) swaps: crate::workflows::swap::memory::v1::Memory,
        pub(in crate::root) payments: crate::workflows::payment::memory::v1::Memory,
    }
}

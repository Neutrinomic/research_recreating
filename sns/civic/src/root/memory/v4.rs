//! Distinct permanent slots for business owners, history and workflow state.
//! Runtime handles and scheduling leases are reconstructed on every bind.
cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) settings: crate::settings::memory::v1::Memory,
        pub(in crate::root) council: crate::council::memory::v2::Memory,
        pub(in crate::root) swap: crate::swap::memory::v1::Memory,
        pub(in crate::root) funds: crate::funds::memory::v3::Memory,
        pub(in crate::root) grants: crate::grants::memory::v1::Memory,
        pub(in crate::root) upgrades: crate::upgrades::memory::v2::Memory,
        pub(in crate::root) reserve: crate::audit::memory::v1::Memory,
        pub(in crate::root) history: cdk_rsx_rechain::stable::memory::v1::Memory,
        pub(in crate::root) runtime: cdk_rsx_reactor::memory::v1::RuntimeMemory,
        pub(in crate::root) reactor: cdk_rsx_reactor::memory::v1::ReactorMemory,
        pub(in crate::root) takt: cdk_rsx_takt::memory::v1::RuntimeMemory,
        pub(in crate::root) payments: crate::workflows::payment::memory::v1::Memory,
        pub(in crate::root) settlements: crate::workflows::settlement::memory::v1::Memory,
        pub(in crate::root) returns: crate::workflows::return_app::memory::v1::Memory,
        pub(in crate::root) installations: crate::workflows::upgrade::memory::v1::Memory,
    }
}

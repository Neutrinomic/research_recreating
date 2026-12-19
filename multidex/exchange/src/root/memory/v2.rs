cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) venue: crate::venue::memory::v2::Memory,
        pub(in crate::root) maker: crate::maker::memory::v1::Memory,
        pub(in crate::root) reserve: crate::reserve::memory::v1::Memory,
        pub(in crate::root) history: cdk_rsx_rechain::memory::v1::Memory,
        pub(in crate::root) runtime: cdk_rsx_reactor::memory::v1::RuntimeMemory,
        pub(in crate::root) reactor: cdk_rsx_reactor::memory::v1::ReactorMemory,
        pub(in crate::root) takt: cdk_rsx_takt::memory::v1::RuntimeMemory,
        pub(in crate::root) settlements: crate::workflows::settlement::memory::v1::Memory,
    }
}

use cdk_rsx_store::{Actor, Error, Result};

pub(in crate::root) fn upgrade(source: Actor<super::v1::Memory>) -> Result<Actor<Memory>> {
    source.upgrade(
        &super::v1::KEY,
        &KEY,
        |_, ()| Ok(()),
        |upgrade, old, new| {
            let scope = upgrade.scope();
            let venue = old.venue.take(scope)?.ok_or(Error::NotInstalled)?;
            new.venue
                .attach(scope, crate::venue::memory::v2::migrate(upgrade, venue)?)?;
            new.maker
                .attach(scope, crate::maker::memory::v1::create(scope)?)?;
            new.reserve
                .attach(scope, crate::reserve::memory::v1::create(scope)?)?;
            // Never recreate the chain, execution cursors, or transport identities.
            macro_rules! retain {
                ($field:ident) => {
                    new.$field
                        .attach(scope, old.$field.take(scope)?.ok_or(Error::NotInstalled)?)?
                };
            }
            retain!(history);
            retain!(runtime);
            retain!(reactor);
            retain!(takt);
            retain!(settlements);
            Ok(())
        },
    )
}

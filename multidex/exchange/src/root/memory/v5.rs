//! Every admitted root converts its venue once. Both v3 and v4 used the
//! archived venue. Only v4 already has a populated profile owner.
cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) venue: crate::venue::memory::v4::Memory,
        pub(in crate::root) maker: crate::maker::memory::v1::Memory,
        pub(in crate::root) reserve: crate::reserve::memory::v1::Memory,
        pub(in crate::root) history: cdk_rsx_rechain::memory::v1::Memory,
        pub(in crate::root) runtime: cdk_rsx_reactor::memory::v1::RuntimeMemory,
        pub(in crate::root) reactor: cdk_rsx_reactor::memory::v1::ReactorMemory,
        pub(in crate::root) takt: cdk_rsx_takt::memory::v1::RuntimeMemory,
        pub(in crate::root) settlements: crate::workflows::settlement::memory::v1::Memory,
        pub(in crate::root) profiles: crate::profile::memory::v1::Memory,
    }
}

use cdk_rsx_store::{Actor, Error, Result};

// Keep the journal, transport and workflow identities on every path. Each
// source explicitly lists its other unchanged owners below.
macro_rules! retain {
    ($scope:ident, $old:ident, $new:ident $(, $field:ident)*) => {
        retain!(@move $scope, $old, $new, history, runtime, reactor, takt, settlements $(, $field)*);
    };
    (@move $scope:ident, $old:ident, $new:ident, $($field:ident),+) => {
        $(
            $new.$field.attach(
                $scope, $old.$field.take($scope)?.ok_or(Error::NotInstalled)?
            )?;
        )+
    };
}

pub(in crate::root) fn from_v1(source: Actor<super::v1::Memory>) -> Result<Actor<Memory>> {
    source.upgrade(
        &super::v1::KEY,
        &KEY,
        |_, ()| Ok(()),
        |upgrade, old, new| {
            let scope = upgrade.scope();
            let venue = old.venue.take(scope)?.ok_or(Error::NotInstalled)?;
            new.venue
                .attach(scope, crate::venue::memory::v4::migrate_v1(upgrade, venue)?)?;
            new.maker
                .attach(scope, crate::maker::memory::v1::create(scope)?)?;
            new.reserve
                .attach(scope, crate::reserve::memory::v1::create(scope)?)?;
            retain!(scope, old, new);
            new.profiles
                .attach(scope, crate::profile::memory::v1::create(scope)?)?;
            Ok(())
        },
    )
}

pub(in crate::root) fn from_v2(source: Actor<super::v2::Memory>) -> Result<Actor<Memory>> {
    source.upgrade(
        &super::v2::KEY,
        &KEY,
        |_, ()| Ok(()),
        |upgrade, old, new| {
            let scope = upgrade.scope();
            let venue = old.venue.take(scope)?.ok_or(Error::NotInstalled)?;
            new.venue
                .attach(scope, crate::venue::memory::v4::migrate_v2(upgrade, venue)?)?;
            retain!(scope, old, new, maker, reserve);
            new.profiles
                .attach(scope, crate::profile::memory::v1::create(scope)?)?;
            Ok(())
        },
    )
}

pub(in crate::root) fn from_v3(source: Actor<super::v3::Memory>) -> Result<Actor<Memory>> {
    source.upgrade(
        &super::v3::KEY,
        &KEY,
        |_, ()| Ok(()),
        |upgrade, old, new| {
            let scope = upgrade.scope();
            let venue = old.venue.take(scope)?.ok_or(Error::NotInstalled)?;
            new.venue
                .attach(scope, crate::venue::memory::v4::migrate_v3(upgrade, venue)?)?;
            retain!(scope, old, new, maker, reserve);
            new.profiles
                .attach(scope, crate::profile::memory::v1::create(scope)?)?;
            Ok(())
        },
    )
}

pub(in crate::root) fn from_v4(source: Actor<super::v4::Memory>) -> Result<Actor<Memory>> {
    source.upgrade(
        &super::v4::KEY,
        &KEY,
        |_, ()| Ok(()),
        |upgrade, old, new| {
            let scope = upgrade.scope();
            let venue = old.venue.take(scope)?.ok_or(Error::NotInstalled)?;
            new.venue
                .attach(scope, crate::venue::memory::v4::migrate_v3(upgrade, venue)?)?;
            retain!(scope, old, new, maker, reserve, profiles);
            Ok(())
        },
    )
}

//! Profiles have their own unlogged Store owner. A predecessor gets an
//! empty owner. The venue's permanent deposit receipts establish eligibility
//! even if the customer's first profile write follows the upgrade.
cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) venue: crate::venue::memory::v3::Memory,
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

// Each direct conversion retains all unchanged children, including the
// original journal and pending workflow identities.
macro_rules! retain {
    ($scope:ident, $old:ident, $new:ident, $($field:ident),+) => {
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
                .attach(scope, crate::venue::memory::v3::migrate_v1(upgrade, venue)?)?;
            new.maker
                .attach(scope, crate::maker::memory::v1::create(scope)?)?;
            new.reserve
                .attach(scope, crate::reserve::memory::v1::create(scope)?)?;
            retain!(
                scope,
                old,
                new,
                history,
                runtime,
                reactor,
                takt,
                settlements
            );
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
                .attach(scope, crate::venue::memory::v3::migrate_v2(upgrade, venue)?)?;
            retain!(
                scope,
                old,
                new,
                maker,
                reserve,
                history,
                runtime,
                reactor,
                takt,
                settlements
            );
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
            retain!(
                scope,
                old,
                new,
                venue,
                maker,
                reserve,
                history,
                runtime,
                reactor,
                takt,
                settlements
            );
            new.profiles
                .attach(scope, crate::profile::memory::v1::create(scope)?)?;
            Ok(())
        },
    )
}

//! Attach venue v12 directly from every admitted root. Preserve the journal,
//! settlement work and all existing balances and owner identities.
cdk_rsx_store::module_memory! {
    owner = crate::root,
    data = (),
    dependencies = [];
    pub struct Memory;
    pub struct Children {
        pub(in crate::root) venue: crate::venue::memory::v12::Memory,
        pub(in crate::root) maker: crate::maker::memory::v1::Memory,
        pub(in crate::root) reserve: crate::reserve::memory::v1::Memory,
        pub(in crate::root) history: cdk_rsx_rechain::memory::v1::Memory,
        pub(in crate::root) runtime: cdk_rsx_reactor::memory::v1::RuntimeMemory,
        pub(in crate::root) reactor: cdk_rsx_reactor::memory::v1::ReactorMemory,
        pub(in crate::root) takt: cdk_rsx_takt::memory::v1::RuntimeMemory,
        pub(in crate::root) settlements: crate::workflows::settlement::memory::v1::Memory,
        pub(in crate::root) profiles: crate::profile::memory::v1::Memory,
        pub(in crate::root) prices: crate::prices::memory::v1::Memory,
    }
}

use cdk_rsx_store::{Actor, Error, Result};

// Maker and reserve first appear in root v2, profiles in v4. Require every
// owner declared by the old root and create only the ones it could not have.
macro_rules! upgrade_from {
    ($name:ident, $source:ident, $convert:ident, [$($keep:ident),*], [$($add:ident),*]) => {
        pub(in crate::root) fn $name(source: Actor<super::$source::Memory>) -> Result<Actor<Memory>> {
            source.upgrade(
                &super::$source::KEY,
                &KEY,
                |_, ()| Ok(()),
                |upgrade, old, new| {
                    let scope = upgrade.scope();
                    let venue = old.venue.take(scope)?.ok_or(Error::NotInstalled)?;
                    let venue = crate::venue::memory::v12::$convert(upgrade, venue)?;
                    new.venue.attach(scope, venue)?;
                    $(
                        new.$keep.attach(scope, old.$keep.take(scope)?.ok_or(Error::NotInstalled)?)?;
                    )*
                    $(
                        new.$add.attach(scope, upgrade_from!(@create $add, scope)?)?;
                    )*
                    Ok(())
                },
            )
        }
    };
    (@create profiles, $scope:ident) => { crate::profile::memory::v1::create($scope) };
    (@create $field:ident, $scope:ident) => { crate::$field::memory::v1::create($scope) };
}

upgrade_from!(
    from_v1,
    v1,
    migrate_v1,
    [history, runtime, reactor, takt, settlements],
    [maker, reserve, profiles, prices]
);
upgrade_from!(
    from_v2,
    v2,
    migrate_v2,
    [history, runtime, reactor, takt, settlements, maker, reserve],
    [profiles, prices]
);
upgrade_from!(
    from_v3,
    v3,
    migrate_v3,
    [history, runtime, reactor, takt, settlements, maker, reserve],
    [profiles, prices]
);
upgrade_from!(
    from_v4,
    v4,
    migrate_v3,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles
    ],
    [prices]
);
upgrade_from!(
    from_v5,
    v5,
    migrate_v4,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles
    ],
    [prices]
);
upgrade_from!(
    from_v6,
    v6,
    migrate_v5,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles
    ],
    [prices]
);
upgrade_from!(
    from_v7,
    v7,
    migrate_v5,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);
upgrade_from!(
    from_v8,
    v8,
    migrate_v6,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);
upgrade_from!(
    from_v9,
    v9,
    migrate_v7,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);
upgrade_from!(
    from_v10,
    v10,
    migrate_v8,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);
upgrade_from!(
    from_v11,
    v11,
    migrate_v9,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);
upgrade_from!(
    from_v12,
    v12,
    migrate_v10,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);
upgrade_from!(
    from_v13,
    v13,
    migrate_v11,
    [
        history,
        runtime,
        reactor,
        takt,
        settlements,
        maker,
        reserve,
        profiles,
        prices
    ],
    []
);

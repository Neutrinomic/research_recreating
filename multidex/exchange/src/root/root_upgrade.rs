use super::*;

#[test]
fn existing_slots_keep_their_ids_at_every_predecessor_occupancy() {
    for head in 0..=128 {
        let a = venue::memory::v3::Archive::empty(head);
        assert_eq!((a.head, a.through), (head, 0));
        for (slot, &id) in a.ids.iter().enumerate() {
            let old = slot as u64 + 1;
            assert_eq!(id, if old <= head { old } else { 0 });
        }
        assert!(a.tickets.is_empty() && a.by_id.is_empty() && a.fills.is_empty());
        assert!(a.owned.is_empty() && a.tapes.is_empty());
    }
}

macro_rules! previous {
    (@owners $s:ident, $c:ident, v1) => {
        $c.venue.attach($s, venue::memory::v4::create_legacy_fixture($s)?)?;
    };
    (@owners $s:ident, $c:ident, v4) => {
        previous!(@owners $s, $c, v3);
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v5) => {
        $c.venue.attach($s, venue::memory::v4::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v6) => {
        $c.venue.attach($s, venue::memory::v5::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v7) => {
        previous!(@owners $s, $c, v6);
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v8) => {
        $c.venue.attach($s, venue::memory::v6::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v9) => {
        $c.venue.attach($s, venue::memory::v7::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v10) => {
        $c.venue.attach($s, venue::memory::v8::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v11) => {
        $c.venue.attach($s, venue::memory::v9::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v12) => {
        $c.venue.attach($s, venue::memory::v10::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, v13) => {
        $c.venue.attach($s, venue::memory::v11::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
        $c.profiles.attach($s, crate::profile::memory::v1::create($s)?)?;
        $c.prices.attach($s, crate::prices::memory::v1::create($s)?)?;
    };
    (@owners $s:ident, $c:ident, $version:ident) => {
        $c.venue.attach($s, venue::memory::$version::create($s)?)?;
        $c.maker.attach($s, crate::maker::memory::v1::create($s)?)?;
        $c.reserve.attach($s, crate::reserve::memory::v1::create($s)?)?;
    };
    ($store:ident, $version:ident, $chains:ident) => {
        $store
            .install(&memory::$version::KEY, |s| {
                let root = s.create(&memory::$version::KEY, ())?;
                let c = root.reference().children(s, &memory::$version::KEY)?;
                previous!(@owners s, c, $version);
                c.history
                    .attach(s, cdk_rsx_rechain::memory::new(s, &$chains).unwrap())?;
                c.runtime.attach(
                    s,
                    cdk_rsx_reactor::memory::new_runtime(s, source(), 1).unwrap(),
                )?;
                c.reactor.attach(
                    s,
                    cdk_rsx_reactor::memory::new(s, Default::default()).unwrap(),
                )?;
                c.takt.attach(s, RuntimeMemory::create(s)?)?;
                c.settlements.attach(s, Settlement::Memory::create(s)?)?;
                Ok(root)
            })
            .unwrap()
    };
}

macro_rules! identities {
    ($actor:ident, $key:expr $(, $field:ident)*) => {
        $actor
            .read(|s, root| {
                let c = root.children(s, $key)?;
                Ok([
                    root.identity(),
                    c.venue.reference(s)?.unwrap().identity(),
                    c.history.reference(s)?.unwrap().identity(),
                    c.runtime.reference(s)?.unwrap().identity(),
                    c.reactor.reference(s)?.unwrap().identity(),
                    c.takt.reference(s)?.unwrap().identity(),
                    c.settlements.reference(s)?.unwrap().identity(),
                    $(c.$field.reference(s)?.unwrap().identity(),)*
                ])
            })
            .unwrap()
    };
}

#[test]
fn direct_v1_conversion_keeps_custody_and_runtime_children() {
    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v1, chains);
    let before = identities!(old, &memory::v1::KEY);
    let upgraded = Mem::from_v1(old).unwrap();
    assert_no_stages(&upgraded);
    assert_eq!(identities!(upgraded, &Mem::KEY), before);
    assert!(store.open(&memory::v1::KEY).is_err());
    bind(upgraded, &chains, true).unwrap();
    shutdown().unwrap();
}

#[test]
fn direct_v2_conversion_preserves_all_attachment_identities() {
    use cdk_rsx_store::ModuleMemory;
    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v2, chains);
    let before = identities!(old, &memory::v2::KEY, maker, reserve);
    let upgraded = Mem::from_v2(old).unwrap();
    assert_no_stages(&upgraded);
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(identities!(upgraded, &Mem::KEY, maker, reserve), before);
    assert!(store.open(&memory::v2::KEY).is_err());
    bind(upgraded, &chains, false).unwrap();
    shutdown().unwrap();
}

#[test]
fn direct_v3_conversion_adds_only_the_profile_owner_and_binds_the_result() {
    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v3, chains);
    let before = identities!(old, &memory::v3::KEY, maker, reserve);
    let upgraded = Mem::from_v3(old).unwrap();
    assert_no_stages(&upgraded);
    assert_eq!(identities!(upgraded, &Mem::KEY, maker, reserve), before);
    assert!(store.open(&memory::v3::KEY).is_err());
    bind(upgraded, &chains, false).unwrap();
    let who = Principal::from_slice(&[52, 1]);
    assert_eq!(crate::profile::read(who, 1).code, 8);
    assert_eq!(
        crate::profile::open(who, 1, Some([1; 6]), String::new(), vec![]).code,
        0
    );
    assert_eq!(crate::profile::read(who, 2).code, 0);
    shutdown().unwrap();
}

#[test]
fn direct_v4_conversion_keeps_the_profile_owner_and_all_existing_children() {
    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v4, chains);
    let before = identities!(old, &memory::v4::KEY, maker, reserve, profiles);
    let upgraded = Mem::from_v4(old).unwrap();
    assert_no_stages(&upgraded);
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles),
        before
    );
    assert!(store.open(&memory::v4::KEY).is_err());
    bind(upgraded, &chains, false).unwrap();
    let who = Principal::from_slice(&[53, 1]);
    let profile = crate::profile::open(who, 1, Some([2; 6]), "ICP".into(), vec![]);
    assert_eq!(profile.code, 0);
    let reopened = crate::profile::read(who, 2);
    assert_eq!(reopened.username, profile.username);
    assert_eq!(reopened.last, "ICP");
    shutdown().unwrap();
}

#[test]
fn direct_v5_conversion_keeps_direct_receipts_and_all_existing_children() {
    use crate::{
        Action, engine, runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_store::ModuleMemory;
    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v5, chains);
    let who = |n| Principal::from_slice(&[n, 1]);
    let (buyer, seller) = (who(11), who(12));
    let setup = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        ..Action::new(buyer, 1, 0)
    };
    let deposit = |owner, asset| Action {
        asset,
        amount: 200_000_000,
        index: 1,
        when: SECOND,
        ..Action::new(owner, 9, 1)
    };
    let ask = Action {
        asset: 1,
        side: 1,
        amount: 200_000_000,
        price: 100 * PRICE,
        when: 2 * SECOND,
        extra: 100 * SECOND,
        ..Action::new(seller, 10, 2)
    };
    let cancel = Action {
        when: 3 * SECOND,
        ..Action::new(seller, 11, 2)
    };
    let replacement = Action {
        key: 3,
        index: 2,
        when: 3 * SECOND,
        ..ask
    };
    let swap = Action {
        asset: 1,
        index: 1,
        amount: 100_100_000,
        price: ask.price,
        target_amount: 100_000_000,
        when: 4 * SECOND,
        extra: 5 * SECOND,
        ..Action::new(buyer, 27, 4)
    };
    let actions = [
        setup(0),
        setup(1),
        deposit(buyer, 0),
        deposit(seller, 1),
        ask,
        cancel,
        replacement,
        swap,
    ];
    let (economy, receipt) = old
        .with(|s, root| {
            let c = root.children(s, &memory::v5::KEY)?;
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            let maker = crate::maker::Maker::bind(c.maker.reference(s)?.unwrap());
            let reserve = crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap());
            venue::memory::v5::seed_v4(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &maker,
                &reserve,
                &actions,
            )
        })
        .unwrap();
    assert_eq!(
        (receipt.status, receipt.base, receipt.fee),
        (2, 100_000_000, 100_000)
    );
    assert_eq!(economy.revision, actions.len() as u64);

    let before = identities!(old, &memory::v5::KEY, maker, reserve, profiles);
    let upgraded = Mem::from_v5(old).unwrap();
    assert_no_stages(&upgraded);
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles),
        before
    );
    assert!(store.open(&memory::v5::KEY).is_err());
    bind(upgraded, &chains, false).unwrap();
    read(|app| {
        let v = app.venue();
        v.inspect_partial(|_, receipts| assert!(receipts.is_empty()))?;
        v.inspect_direct(|d, receipts| {
            assert!(*d == *economy);
            assert_eq!(receipts.len(), 1);
            assert_eq!(receipts[&(1, swap.key)], receipt);
        })?;
        v.inspect_archive(|_, a| {
            assert_eq!((a.head, a.through, a.ids[0]), (3, 1, 2));
            assert_eq!(a.tickets[&(1, swap.key)].id, 3);
            assert_eq!(a.by_id[&(1, 3)], swap.key);
            assert_eq!(a.fills[&1].maker_key, replacement.key);
            assert!(a.owned.contains(&(1, 1)) && a.owned.contains(&(2, 1)));
            assert!(a.tapes.contains(&(1, 1)));
        })?;
        assert_eq!(v.previous_replacement(&replacement)?, Ok(true));
        Ok(())
    });
    // A retry after the authorization expired must recover the prior
    // outcome. A new cancellation can still release the resting balance.
    let replay = Action {
        when: 6 * SECOND,
        ..swap
    };
    assert_eq!(runtime::submit(&replay), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            amount: swap.amount + 1,
            ..replay
        }),
        10
    );
    assert_eq!(
        runtime::submit(&Action {
            key: 3,
            when: replay.when,
            ..cancel
        }),
        0
    );
    runtime::inspect(|d| {
        assert_eq!(d.revision, economy.revision + 1);
        assert_eq!((d.user(2).held[1], d.user(2).free[1]), (0, 100_000_000));
    });
    shutdown().unwrap();
}

// Both the v6 and v7 source roots use venue v5. Keep a partially
// consumed bid and paid paired receipt in the same journal prefix.
fn paid_pair() -> [crate::Action; 9] {
    use crate::{
        Action,
        spot::route::partial::action,
        state::{PRICE, SECOND},
    };
    let who = |n| Principal::from_slice(&[n, 1]);
    let (trader, maker) = (who(11), who(12));
    let setup = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        ..Action::new(trader, 1, 0)
    };
    let deposit = |owner, asset, key, amount| Action {
        asset,
        amount,
        index: 1,
        when: SECOND,
        ..Action::new(owner, 9, key)
    };
    let bid = Action {
        asset: 1,
        side: 0,
        amount: 100_000_000,
        price: 200 * PRICE,
        when: 2 * SECOND,
        extra: 100 * SECOND,
        ..Action::new(maker, 10, 3)
    };
    let ask = Action {
        asset: 3,
        side: 1,
        key: 4,
        amount: 100_000_001,
        price: 100 * PRICE,
        ..bid
    };
    let swap = Action {
        when: 3 * SECOND,
        ..action(
            trader,
            1,
            3,
            5,
            6,
            bid.amount,
            bid.price,
            ask.price,
            25_000_000,
            150_000_000,
            5 * SECOND,
        )
    };
    [
        setup(0),
        setup(1),
        setup(3),
        deposit(trader, 1, 1, bid.amount),
        deposit(maker, 0, 1, 400_000_000),
        deposit(maker, 3, 2, ask.amount),
        bid,
        ask,
        swap,
    ]
}

fn assert_no_stages(actor: &Actor<Mem::Memory>) {
    actor
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            venue::memory::current::assert_no_stages(s, c.venue.reference(s)?.unwrap())
        })
        .unwrap();
}

#[test]
fn direct_v6_conversion_keeps_paid_receipts_and_adds_empty_prices() {
    use crate::{Action, engine, history::VenueLog, runtime, state::SECOND};
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;
    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v6, chains);
    let who = |n| Principal::from_slice(&[n, 1]);
    let actions = paid_pair();
    let [.., bid, ask, swap] = actions;
    let maker = bid.who;
    // The v6 root already owns venue v5. Exercise its actual recorded
    // reducers and leave the unfilled part of the bid locked across KEEP.
    let (economy, receipt) = old
        .with(|s, root| {
            let c = root.children(s, &memory::v6::KEY)?;
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v6::seed_v5(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &actions,
                false,
            )
        })
        .unwrap();
    assert_eq!(economy.revision, actions.len() as u64);
    assert!(economy.user(2).held[0] > 0);
    assert_eq!(
        (
            receipt.status,
            receipt.sold,
            receipt.received,
            receipt.residual
        ),
        (2, 50_100_101, ask.amount, 1)
    );

    let before = identities!(old, &memory::v6::KEY, maker, reserve, profiles);
    let upgraded = Mem::from_v6(old).unwrap();
    assert_no_stages(&upgraded);
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles),
        before
    );
    assert!(store.open(&memory::v6::KEY).is_err());
    bind(upgraded, &chains, false).unwrap();
    read(|app| {
        for asset in 1..=4 {
            let mark = app.prices().mark(asset, 4 * SECOND)?;
            assert_eq!(
                (mark.code, mark.epoch, mark.latest, mark.price),
                (0, 0, 0, 0)
            );
            assert!(mark.publishers.is_empty() && mark.active.is_empty());
        }
        Ok(())
    });
    let publishers: [Principal; 9] = std::array::from_fn(|i| who(80 + i as u8));
    let configure = |p| with(|app| Ok(app.prices().configure(1, p)?));
    assert_eq!(configure(publishers), 0);
    assert_eq!(configure(publishers), 0);
    let mut reordered = publishers;
    reordered.swap(0, 1);
    assert_eq!(configure(reordered), 10);
    let replay = Action {
        when: 6 * SECOND,
        ..swap
    };
    assert_eq!(runtime::submit(&replay), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            amount: swap.amount - 1,
            ..replay
        }),
        10
    );
    read(|app| {
        let mark = app.prices().mark(1, replay.when)?;
        assert_eq!(mark.epoch, 1);
        assert_eq!(mark.publishers, publishers);
        app.venue().inspect_partial(|d, map| {
            assert!(*d == *economy);
            assert_eq!(map[&(1, swap.key)], receipt);
        })?;
        assert_eq!(
            app.history().stats(VenueLog::ID)?.unwrap().next_index,
            economy.revision
        );
        Ok(())
    });
    let cancel = Action {
        when: 7 * SECOND,
        ..Action::new(maker, 11, bid.key)
    };
    assert_eq!(runtime::submit(&cancel), 0);
    assert_eq!(runtime::submit(&cancel), engine::REPLAY);
    runtime::inspect(|d| {
        assert_eq!(d.revision, economy.revision + 1);
        assert_eq!(d.user(2).held[0], 0);
        assert_eq!(
            d.user(2).free[0],
            economy.user(2).free[0] + economy.user(2).held[0]
        );
    });
    shutdown().unwrap();
}

#[test]
fn direct_v7_conversion_keeps_prices_and_adds_empty_stages() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v7, chains);
    let publishers = std::array::from_fn(|i| Principal::from_slice(&[80 + i as u8, 1]));
    let prefix = paid_pair();
    let [.., bid, _, swap] = prefix;
    let direct = Action {
        asset: 1,
        side: 1,
        index: 1,
        amount: 1_000_000,
        price: bid.price,
        target_amount: 1_998_000,
        when: 4 * SECOND,
        extra: 5 * SECOND,
        ..Action::new(swap.who, 27, 7)
    };
    let mut actions = prefix.to_vec();
    actions.push(direct);
    let (economy, receipt) = old
        .with(|s, root| {
            let c = root.children(s, &memory::v7::KEY)?;
            let prices = crate::prices::Prices::bind(
                c.prices.reference(s)?.unwrap(),
                Default::default(),
                Default::default(),
            );
            assert_eq!(prices.view(s).configure(1, publishers)?, 0);
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v6::seed_v5(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &actions,
                true,
            )
        })
        .unwrap();
    assert_eq!(economy.revision, actions.len() as u64);
    assert!(economy.user(2).held[0] > 0);
    let before = identities!(old, &memory::v7::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v7(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v7::KEY).is_err());
    assert_no_stages(&upgraded);
    bind(upgraded, &chains, false).unwrap();

    // The old immediate trades are final even after compaction and expiry.
    for a in [swap, direct] {
        assert_eq!(
            runtime::submit(&Action {
                when: 6 * SECOND,
                ..a
            }),
            engine::REPLAY
        );
    }
    read(|app| {
        let mark = app.prices().mark(1, 6 * SECOND)?;
        assert_eq!((mark.code, mark.epoch, mark.latest), (0, 1, 0));
        assert_eq!(mark.publishers, publishers);
        let v = app.venue();
        v.inspect_partial(|d, map| {
            assert!(*d == *economy);
            assert_eq!(map[&(1, swap.key)], receipt);
        })?;
        v.inspect_direct(|_, map| {
            let r = map[&(1, direct.key)];
            assert_eq!(
                (r.status, r.base, r.first_fill, r.last_fill),
                (2, direct.amount, 3, 3)
            );
        })?;
        v.inspect_archive(|_, a| {
            assert_eq!((a.head, a.through, a.ids[0]), (5, 3, 1));
            assert_eq!(a.by_id[&(1, 3)], swap.key);
            assert_eq!(a.by_id[&(1, 4)], swap.index);
            assert_eq!(a.by_id[&(1, 5)], direct.key);
            assert_eq!(a.fills[&3].maker_key, bid.key);
        })?;
        assert_eq!(
            app.history().stats(VenueLog::ID)?.unwrap().next_index,
            economy.revision
        );
        Ok(())
    });
    let stage = Action {
        asset: 1,
        side: 0,
        amount: 1_000_000,
        price: 100 * PRICE,
        index: 1,
        when: 7 * SECOND,
        extra: 22 * SECOND,
        ..Action::new(bid.who, 29, 8)
    };
    // A prior order ID keeps its key. Only fresh consent locks more quote.
    assert_eq!(
        runtime::submit(&Action {
            key: bid.key,
            ..stage
        }),
        10
    );
    assert_eq!(runtime::submit(&stage), 0);
    runtime::inspect(|d| {
        assert_eq!(d.revision, economy.revision + 1);
        assert_eq!(d.user(2).held[0], economy.user(2).held[0] + 1_001_000);
        assert_eq!(d.user(2).free[0], economy.user(2).free[0] - 1_001_000);
        assert_eq!(d.head_order(), economy.head_order());
    });
    let cancel = Action {
        when: 10 * SECOND,
        ..Action::new(bid.who, 31, stage.key)
    };
    assert_eq!(
        runtime::submit(&Action {
            when: cancel.when - 1,
            ..cancel
        }),
        14
    );
    assert_eq!(runtime::submit(&cancel), 0);
    runtime::inspect(|d| {
        assert_eq!(d.revision, economy.revision + 2);
        assert_eq!(d.user(2).held, economy.user(2).held);
        assert_eq!(d.user(2).free, economy.user(2).free);
        assert_eq!(d.head_order(), economy.head_order());
    });
    shutdown().unwrap();
}

#[test]
fn direct_v8_conversion_preserves_fok_consent_and_the_original_refund_time() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v8, chains);
    let who = |id| Principal::from_slice(&[id, 1]);
    let alice = who(11);
    let publishers = std::array::from_fn(|i| who(80 + i as u8));
    let setup = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        ..Action::new(alice, 1, 0)
    };
    let credit = Action {
        amount: 250_000_000,
        index: 1,
        when: SECOND,
        ..Action::new(alice, 9, 1)
    };
    let fok = Action {
        asset: 1,
        amount: 200_000_000,
        price: 101 * PRICE,
        index: 1,
        when: 11 * SECOND,
        extra: 26 * SECOND,
        ..Action::new(alice, 29, 41)
    };
    let held = old
        .with(|s, root| {
            let c = root.children(s, &memory::v8::KEY)?;
            let prices = crate::prices::Prices::bind(
                c.prices.reference(s)?.unwrap(),
                Default::default(),
                Default::default(),
            );
            assert_eq!(prices.view(s).configure(1, publishers)?, 0);
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v7::seed_fok(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &[setup(0), setup(1), credit, fok],
            )
        })
        .unwrap();
    let before = identities!(old, &memory::v8::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v8(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v8::KEY).is_err());
    upgraded
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            venue::memory::current::assert_fok(s, c.venue.reference(s)?.unwrap(), held)
        })
        .unwrap();
    bind(upgraded, &chains, false).unwrap();
    let retry = Action {
        when: 12 * SECOND,
        ..fok
    };
    assert_eq!(runtime::submit(&retry), engine::REPLAY);
    assert_eq!(runtime::submit(&Action { op: 33, ..retry }), 10);
    let cancel = Action {
        when: 14 * SECOND,
        ..Action::new(alice, 31, fok.key)
    };
    assert_eq!(
        runtime::submit(&Action {
            when: cancel.when - 1,
            ..cancel
        }),
        14
    );
    let check = |revision, free, held| {
        read(|app| {
            assert_eq!(
                app.history().stats(VenueLog::ID)?.unwrap().next_index,
                revision
            );
            assert_eq!(app.prices().mark(1, cancel.when)?.publishers, publishers);
            Ok(())
        });
        runtime::inspect(|d| {
            assert_eq!((d.revision, d.head_order()), (revision, 0));
            assert_eq!((d.user(1).free[0], d.user(1).held[0]), (free, held));
        });
    };
    check(4, 47_798_000, 202_202_000);
    assert_eq!(runtime::submit(&cancel), 0);
    assert_eq!(runtime::submit(&cancel), engine::REPLAY);
    assert_eq!(
        runtime::submit(&Action {
            when: cancel.when,
            ..fok
        }),
        engine::REPLAY
    );
    check(5, 250_000_000, 0);
    shutdown().unwrap();
}

#[test]
fn direct_v9_conversion_keeps_extended_holds_and_payout_before_first_closure() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v9, chains);
    let who = |id| Principal::from_slice(&[id, 1]);
    let alice = who(11);
    let publishers = std::array::from_fn(|i| who(80 + i as u8));
    let setup = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        ..Action::new(alice, 1, 0)
    };
    let credit = Action {
        amount: 250_000_000,
        index: 1,
        when: SECOND,
        ..Action::new(alice, 9, 1)
    };
    let payout = Action {
        amount: 999_000,
        when: 2 * SECOND,
        extra: 62 * SECOND,
        ..Action::new(alice, 4, 2)
    };
    let stage = |op, key| Action {
        asset: 1,
        amount: 100_000_000,
        price: 101 * PRICE,
        index: 1,
        when: 11 * SECOND,
        extra: 41 * SECOND,
        ..Action::new(alice, op, key)
    };
    let limit = stage(35, 41);
    let fok = stage(34, 42);
    let held = old
        .with(|s, root| {
            let c = root.children(s, &memory::v9::KEY)?;
            let prices = crate::prices::Prices::bind(
                c.prices.reference(s)?.unwrap(),
                Default::default(),
                Default::default(),
            );
            assert_eq!(prices.view(s).configure(1, publishers)?, 0);
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v8::seed_extended(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &[setup(0), setup(1), credit, payout, limit, fok],
            )
        })
        .unwrap();
    let before = identities!(old, &memory::v9::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v9(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v9::KEY).is_err());
    upgraded
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            venue::memory::current::assert_extended(s, c.venue.reference(s)?.unwrap(), held)
        })
        .unwrap();
    bind(upgraded, &chains, false).unwrap();
    let check = |revision, free, held| {
        read(|app| {
            assert_eq!(
                app.history().stats(VenueLog::ID)?.unwrap().next_index,
                revision
            );
            assert_eq!(app.prices().mark(1, 12 * SECOND)?.publishers, publishers);
            Ok(())
        });
        runtime::inspect(|d| {
            assert_eq!((d.revision, d.head_order()), (revision, 0));
            let user = d.user(1);
            assert_eq!(
                (user.free[0], user.held[0], user.locked[0]),
                (free, held, 1_000_000)
            );
        });
    };
    check(6, 46_798_000, 202_202_000);
    for a in [limit, fok, payout] {
        assert_eq!(
            runtime::submit(&Action {
                when: 12 * SECOND,
                ..a
            }),
            engine::REPLAY
        );
    }
    let seal = Action {
        index: 0,
        extra: 0,
        op: 36,
        key: 43,
        when: 12 * SECOND,
        ..limit
    };
    for key in [credit.key, payout.key, limit.key, fok.key] {
        assert_eq!(runtime::submit(&Action { key, ..seal }), 10);
    }
    check(6, 46_798_000, 202_202_000);
    assert_eq!(runtime::submit(&seal), 0);
    assert_eq!(runtime::submit(&seal), engine::REPLAY);
    assert_eq!(runtime::submit(&Action { op: 10, ..seal }), 10);
    check(7, 46_798_000, 202_202_000);
    for key in [fok.key, limit.key] {
        let cancel = Action {
            when: 14 * SECOND,
            ..Action::new(alice, 31, key)
        };
        assert_eq!(runtime::submit(&cancel), 0);
        assert_eq!(runtime::submit(&cancel), engine::REPLAY);
    }
    check(9, 249_000_000, 0);
    shutdown().unwrap();
}

#[test]
fn direct_v10_conversion_preserves_closures_and_payout_before_first_pool() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v10, chains);
    let who = |id| Principal::from_slice(&[id, 1]);
    let alice = who(11);
    let setup = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        ..Action::new(alice, 1, 0)
    };
    let credit = Action {
        amount: 250_000_000,
        index: 1,
        when: SECOND,
        ..Action::new(alice, 9, 1)
    };
    let payout = Action {
        amount: 999_000,
        when: 2 * SECOND,
        extra: 62 * SECOND,
        ..Action::new(alice, 4, 2)
    };
    let close = Action {
        asset: 1,
        amount: 100_000_000,
        price: 10 * PRICE,
        when: 3 * SECOND,
        extra: 33 * SECOND,
        ..Action::new(alice, 36, 11)
    };
    let seal = old
        .with(|s, root| {
            let c = root.children(s, &memory::v10::KEY)?;
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v9::seed_closure(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &[setup(0), setup(1), credit, payout, close],
            )
        })
        .unwrap();
    let before = identities!(old, &memory::v10::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v10(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v10::KEY).is_err());
    upgraded
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            venue::memory::current::assert_closure(
                s,
                c.venue.reference(s)?.unwrap(),
                close.key,
                seal,
            )
        })
        .unwrap();
    bind(upgraded, &chains, false).unwrap();
    let check = |revision, free, locked| {
        read(|app| {
            assert_eq!(
                app.history().stats(VenueLog::ID)?.unwrap().next_index,
                revision
            );
            assert!(app.venue().sealed(alice, close.key)?);
            assert!(!app.venue().sealed(who(12), close.key)?);
            Ok(())
        });
        runtime::inspect(|d| {
            assert_eq!((d.revision, d.head_order()), (revision, 0));
            let user = d.user(1);
            assert_eq!(
                (user.free[0], user.held[0], user.locked[0]),
                (free, 0, locked)
            );
        });
    };
    check(5, 249_000_000, 1_000_000);
    assert_eq!(runtime::submit(&close), engine::REPLAY);
    assert_eq!(runtime::submit(&Action { op: 10, ..close }), 10);
    assert_eq!(
        runtime::submit(&Action {
            amount: close.amount + 1,
            ..close
        }),
        10
    );
    assert_eq!(runtime::submit(&payout), engine::REPLAY);
    check(5, 249_000_000, 1_000_000);
    let cancel = Action {
        when: 4 * SECOND,
        ..Action::new(alice, 15, payout.key)
    };
    assert_eq!(runtime::submit(&cancel), 0);
    assert_eq!(runtime::submit(&cancel), engine::REPLAY);
    check(6, 250_000_000, 0);
    shutdown().unwrap();
}

#[test]
fn direct_v11_conversion_preserves_pool_and_legacy_links_without_inventing_refusals() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v11, chains);
    let who = |id| Principal::from_slice(&[id, 1]);
    let alice = who(11);
    let action = |op: u8, key: u64, t: u64| Action {
        when: t * SECOND,
        ..Action::new(alice, op, key)
    };
    let config = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        ..action(1, 0, 1)
    };
    let credit = Action {
        amount: 254_505_000,
        index: 1,
        ..action(9, 1, 2)
    };
    let payout = Action {
        amount: 500_000,
        extra: 63 * SECOND,
        ..action(4, 2, 3)
    };
    let bid = |key, parent, t| Action {
        asset: 1,
        index: parent,
        amount: 100_000_000,
        price: 4 * PRICE,
        ..action(10, key, t)
    };
    let successor = bid(4, 3, 5);
    // A linked legacy placement and an unrelated, unlinked cancellation.
    // The latter could be the only effect left by a failed replacement.
    let unlinked = action(11, 5, 7);
    let create = Action {
        side: 1,
        peer: Principal::self_authenticating(b"multidex/pool-name/v1\0\x01Markets"),
        ..action(37, 7, 8)
    };
    let fund = Action {
        amount: 50_000_000,
        index: 1,
        ..action(38, 8, 9)
    };
    let closed = action(40, 9, 10);
    let snapshot = old
        .with(|s, root| {
            let c = root.children(s, &memory::v11::KEY)?;
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v10::seed_pool(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &[
                    config(0),
                    config(1),
                    credit,
                    payout,
                    bid(3, 0, 4),
                    action(11, 3, 5),
                    successor,
                    bid(5, 0, 6),
                    unlinked,
                    create,
                    fund,
                    closed,
                ],
            )
        })
        .unwrap();
    let before = identities!(old, &memory::v11::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v11(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v11::KEY).is_err());
    upgraded
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            venue::memory::current::assert_pool(s, c.venue.reference(s)?.unwrap(), snapshot)
        })
        .unwrap();
    bind(upgraded, &chains, false).unwrap();
    let check = |revision, free| {
        read(|app| {
            assert_eq!(
                app.history().stats(VenueLog::ID)?.unwrap().next_index,
                revision
            );
            let v = app.venue();
            assert_eq!(v.previous_replacement(&successor)?, Ok(true));
            assert_eq!(v.previous_replacement(&bid(6, 5, 7))?, Ok(false));
            assert!(v.pool_key(alice, 9)?);
            assert!(!v.pool_key(who(12), 9)?);
            Ok(())
        });
        runtime::inspect(|d| {
            assert_eq!((d.revision, d.head_order()), (revision, 3));
            let u = d.user(1);
            assert_eq!(
                (u.free[0], u.held[0], u.locked[0]),
                (free, 4_004_000, 501_000)
            );
        });
    };
    check(12, 200_000_000);
    for a in [fund, closed, payout, unlinked] {
        assert_eq!(
            runtime::submit(&Action {
                when: 11 * SECOND,
                ..a
            }),
            engine::REPLAY
        );
    }
    assert_eq!(runtime::submit(&Action { key: 9, ..fund }), 10);
    check(12, 200_000_000);
    let exit = Action {
        amount: fund.amount,
        index: 1,
        ..action(39, 10, 12)
    };
    assert_eq!(runtime::submit(&exit), 0);
    assert_eq!(runtime::submit(&exit), engine::REPLAY);
    check(13, 250_000_000);
    shutdown().unwrap();
}

#[test]
fn direct_v12_conversion_keeps_placed_and_refused_replacements_separate_from_stages() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v12, chains);
    let who = |id| Principal::from_slice(&[id, 1]);
    let alice = who(11);
    let config = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        when: SECOND,
        ..Action::new(alice, 1, 0)
    };
    let credit = Action {
        amount: 10_010_000,
        index: 1,
        when: 2 * SECOND,
        ..Action::new(alice, 9, 1)
    };
    let bid = Action {
        asset: 1,
        amount: 100_000_000,
        price: 2 * PRICE,
        when: 3 * SECOND,
        ..Action::new(alice, 10, 2)
    };
    let placed = Action {
        op: 41,
        key: 3,
        index: 2,
        price: 4 * PRICE,
        target_price: 1,
        when: 4 * SECOND,
        extra: 30 * SECOND,
        ..bid
    };
    let refused = Action {
        key: 4,
        index: 3,
        price: 12 * PRICE,
        when: 5 * SECOND,
        ..placed
    };
    let snapshot = old
        .with(|s, root| {
            let c = root.children(s, &memory::v12::KEY)?;
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            venue::memory::v11::seed_immediate_replacements(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &[config(0), config(1), credit, bid, placed, refused],
            )
        })
        .unwrap();
    let before = identities!(old, &memory::v12::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v12(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v12::KEY).is_err());
    upgraded
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            venue::memory::current::assert_immediate_replacements(
                s,
                c.venue.reference(s)?.unwrap(),
                snapshot,
            )
        })
        .unwrap();
    bind(upgraded, &chains, false).unwrap();
    for (a, code, revision) in [(placed, 0, 5), (refused, 6, 6)] {
        read(|app| {
            let v = app.venue();
            let r = v.replacement_receipt(alice, a.key)?.unwrap();
            assert!(r.cancelled);
            assert_eq!((r.code, r.placed, r.revision), (code, code == 0, revision));
            assert_eq!((r.old_key, r.price, r.when_ns), (a.index, a.price, a.when));
            assert!(v.replacement_receipt(who(12), a.key)?.is_none());
            Ok(())
        });
        let retry = Action {
            when: 60 * SECOND,
            ..a
        };
        assert_eq!(runtime::submit(&retry), engine::REPLAY);
        assert_eq!(
            runtime::submit(&Action {
                price: PRICE,
                ..retry
            }),
            10
        );
    }
    read(|app| {
        assert_eq!(app.history().stats(VenueLog::ID)?.unwrap().next_index, 6);
        Ok(())
    });
    runtime::inspect(|d| {
        assert_eq!((d.revision, d.head_order()), (6, 2));
        let u = d.user(1);
        assert_eq!((u.free[0], u.held[0], u.locked[0]), (credit.amount, 0, 0));
    });
    shutdown().unwrap();
}

#[test]
fn direct_v13_conversion_keeps_two_refusals_and_a_parked_successor_without_guard_consent() {
    use crate::{
        Action, engine,
        history::VenueLog,
        runtime,
        state::{PRICE, SECOND},
        venue::memory::guard_upgrade,
    };
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_store::ModuleMemory;

    let store = Store::default();
    let chains = crate::history::config(source());
    let old = previous!(store, v13, chains);
    let who = |id| Principal::from_slice(&[id, 1]);
    let alice = who(11);
    let config = |asset| Action {
        asset,
        peer: who(40 + asset),
        minter: who(60 + asset),
        when: SECOND,
        ..Action::new(alice, 1, 0)
    };
    let credit = Action {
        amount: 10_010_000,
        index: 1,
        when: 2 * SECOND,
        ..Action::new(alice, 9, 1)
    };
    let bid = |key| Action {
        asset: 1,
        amount: 100_000_000,
        price: 2 * PRICE,
        when: (key + 1) * SECOND,
        ..Action::new(alice, 10, key)
    };
    let immediate = Action {
        op: 41,
        index: 2,
        price: 12 * PRICE,
        target_price: 1,
        extra: 20 * SECOND,
        ..bid(5)
    };
    let refused = Action {
        op: 44,
        key: 6,
        index: 3,
        target_amount: (1 << 64) | 2,
        when: 7 * SECOND,
        ..immediate
    };
    let parked = Action {
        key: 7,
        index: 4,
        target_amount: (1 << 64) | 3,
        price: 4 * PRICE,
        when: 8 * SECOND,
        ..refused
    };
    let snapshot = old
        .with(|s, root| {
            let c = root.children(s, &memory::v13::KEY)?;
            let prices = crate::prices::Prices::bind(
                c.prices.reference(s)?.unwrap(),
                Default::default(),
                Default::default(),
            );
            let publishers = std::array::from_fn(|i| who(80 + i as u8));
            assert_eq!(prices.view(s).configure(1, publishers)?, 0);
            let history =
                cdk_rsx_rechain::Runtime::bind(s, c.history.reference(s)?.unwrap(), &chains)
                    .unwrap();
            guard_upgrade::seed(
                s,
                c.venue.reference(s)?.unwrap(),
                history.view(s),
                &crate::maker::Maker::bind(c.maker.reference(s)?.unwrap()),
                &crate::reserve::Reserve::bind(c.reserve.reference(s)?.unwrap()),
                &[
                    config(0),
                    config(1),
                    credit,
                    bid(2),
                    bid(3),
                    bid(4),
                    immediate,
                    refused,
                    parked,
                ],
            )
        })
        .unwrap();
    let before = identities!(old, &memory::v13::KEY, maker, reserve, profiles, prices);
    let upgraded = Mem::from_v13(old).unwrap();
    assert_eq!(
        store.root_contract(),
        Ok(<Mem::Memory as ModuleMemory>::CONTRACT)
    );
    assert_eq!(
        identities!(upgraded, &Mem::KEY, maker, reserve, profiles, prices),
        before
    );
    assert!(store.open(&memory::v13::KEY).is_err());
    upgraded
        .read(|s, root| {
            let c = root.children(s, &Mem::KEY)?;
            guard_upgrade::verify(s, c.venue.reference(s)?.unwrap(), snapshot)
        })
        .unwrap();
    bind(upgraded, &chains, false).unwrap();
    let check = |revision, held| {
        read(|app| {
            assert_eq!(
                app.history().stats(VenueLog::ID)?.unwrap().next_index,
                revision
            );
            Ok(())
        });
        runtime::inspect(|d| {
            assert_eq!((d.revision, d.head_order()), (revision, 3));
            let u = d.user(1);
            assert_eq!(
                (u.free[0], u.held[0], u.locked[0]),
                (credit.amount - held, held, 0)
            );
        });
    };
    check(9, 4_004_000);
    let replay = |when| {
        for a in [immediate, refused, parked] {
            let retry = Action { when, ..a };
            assert_eq!(runtime::submit(&retry), engine::REPLAY);
            assert_eq!(
                runtime::submit(&Action {
                    price: PRICE,
                    ..retry
                }),
                10
            );
        }
    };
    replay(10 * SECOND);
    check(9, 4_004_000);
    let cancel = Action {
        when: 11 * SECOND,
        ..Action::new(alice, 31, parked.key)
    };
    assert_eq!(
        runtime::submit(&Action {
            when: cancel.when - 1,
            ..cancel
        }),
        14
    );
    assert_eq!(runtime::submit(&cancel), 0);
    assert_eq!(runtime::submit(&cancel), engine::REPLAY);
    check(10, 0);
    replay(60 * SECOND);
    check(10, 0);
    shutdown().unwrap();
}

//! One Reactor scheduler drives Takt settlement, Rechain and local maintenance.
#[cdk_rsx::root(
    state = App, init = install, restore = reopen, shutdown = shutdown,
    error = cdk_rsx_takt::Error, arguments = (),
    previous = [memory::v1::Memory, memory::v2::Memory, memory::v3::Memory, memory::v4::Memory, memory::v5::Memory, memory::v6::Memory, memory::v7::Memory, memory::v8::Memory, memory::v9::Memory, memory::v10::Memory, memory::v11::Memory, memory::v12::Memory, memory::v13::Memory]
)]
pub mod memory;

use crate::{
    venue::{self, Venue},
    workflows::settlement::{Factory, generated, memory::current as Settlement},
};
use cdk_rsx::Principal;
use cdk_rsx_reactor::{Reactor, Runtime, scheduler::Scheduler};
use cdk_rsx_rechain::ChainConfig;
use cdk_rsx_store::{Actor, Error as StoreError, Store};
use cdk_rsx_takt::{Result, Settings, memory::v1::RuntimeMemory};
use memory::current as Mem;
use std::rc::Rc;

#[cdk_rsx::service(actor = actor, error = cdk_rsx_takt::Error)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    venue: Rc<Venue>,
    #[service]
    history: Rc<cdk_rsx_rechain::Runtime>,
    #[service]
    settlements: Rc<generated::Engine>,
    #[service]
    profiles: Rc<crate::profile::Profiles>,
    #[service]
    pub(crate) prices: Rc<crate::prices::Prices>,
}

fn source() -> Principal {
    #[cfg(target_family = "wasm")]
    return cdk_rsx::api::canister_self();
    #[cfg(not(target_family = "wasm"))]
    Principal::anonymous()
}

fn bind(actor: Actor<Mem::Memory>, chains: &[ChainConfig<'_>], legacy: bool) -> Result<()> {
    let (venue, maker, reserve, history, runtime, reactor, takt, settlements, profiles, prices) =
        actor.read(|scope, root| {
            let children = root.children(scope, &Mem::KEY)?;
            Ok((
                children
                    .venue
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .maker
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .reserve
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .history
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .runtime
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .reactor
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .takt
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .settlements
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .profiles
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                children
                    .prices
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
            ))
        })?;
    let scheduler = Scheduler::new(Default::default())?;
    let history = actor
        .store()
        .read(|scope| Ok(cdk_rsx_rechain::Runtime::bind(scope, history, chains)))??;
    let reactor = actor.store().read(|scope| {
        let runtime = Runtime::bind(scope, runtime, source(), 1, scheduler.clone());
        Ok(runtime.and_then(|runtime| Reactor::bind(scope, reactor, Default::default(), runtime)))
    })??;
    let maker = crate::maker::Maker::bind(maker);
    let reserve = Rc::new(crate::reserve::Reserve::bind(reserve));
    let profiles = Rc::new(crate::profile::Profiles::bind(profiles, Default::default()));
    let prices = Rc::new(crate::prices::Prices::bind(
        prices,
        Default::default(),
        Default::default(),
    ));
    let venue = Rc::new(Venue::bind(
        venue,
        Default::default(),
        maker,
        reserve.clone(),
        profiles.clone(),
        Default::default(),
        Default::default(),
    ));
    crate::venue::link(&venue, &prices)?;
    // Both ingress and the settlement driver use this one projection. Never
    // expose either until all retired keys and posted blocks are accounted for.
    actor
        .store()
        .read(|scope| Ok(venue.view(scope).rebuild(history.view(scope), source())))??;
    // Only v1 stored its asset freezes solely in history.
    // Hydrate the new owner from that verified prefix before serving traffic.
    let flags = venue.replayed_freezes();
    if legacy {
        actor
            .store()
            .with(|s| reserve.view(s).restore_legacy(flags))?;
    }
    if actor.store().read(|s| reserve.view(s).frozen())? != flags {
        return Err(StoreError::Conversion.into());
    }
    if !actor.store().read(|s| prices.view(s).check())? {
        return Err(StoreError::Conversion.into());
    }
    venue::timer::attach(&scheduler, &venue, &history)?;
    crate::profile::timer::attach(&scheduler, &profiles)?;
    crate::prices::timer::attach(&scheduler, &prices)?;
    let runtime = cdk_rsx_takt::Runtime::bind(takt, Default::default(), scheduler)?;
    let settlements = Rc::new(generated::Engine::bind(
        settlements,
        1,
        generated::settings(Settings {
            max_pending: crate::state::MOVES as u32,
            max_nodes: 2,
            max_results: 128,
            ..Default::default()
        }),
        runtime,
    )?);
    cdk_rsx_takt::driver::attach(
        actor.store().clone(),
        settlements.clone(),
        Factory {
            venue: venue.clone(),
            history: history.clone(),
        },
        reactor.clone(),
        |_| 1,
    )?;
    let app = App::new(actor, venue, history, settlements, profiles, prices);
    #[cfg(target_family = "wasm")]
    {
        let runtime = reactor.runtime_handle();
        cdk_rsx_reactor::ic::start(
            app.actor.store().clone(),
            Rc::new(crate::runtime::LocalHost),
            runtime.clone(),
        );
        app.read(|view| {
            cdk_rsx_rechain::ic::start(view.history(), runtime.scheduler.clone());
            Ok(())
        })?;
    }
    save(app);
    Ok(())
}

pub(crate) fn install((): ()) -> Result<()> {
    install_with_history(&crate::history::config(source()))
}

pub(crate) fn install_with_history(chains: &[ChainConfig<'_>]) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        let children = root.reference().children(scope, &Mem::KEY)?;
        children
            .venue
            .attach(scope, venue::memory::current::create(scope)?)?;
        children
            .maker
            .attach(scope, crate::maker::memory::current::create(scope)?)?;
        children
            .reserve
            .attach(scope, crate::reserve::memory::current::create(scope)?)?;
        let history =
            cdk_rsx_rechain::memory::new(scope, chains).expect("create configured history");
        children.history.attach(scope, history)?;
        let runtime = cdk_rsx_reactor::memory::new_runtime(scope, source(), 1)
            .expect("create Reactor runtime");
        children.runtime.attach(scope, runtime)?;
        let reactor =
            cdk_rsx_reactor::memory::new(scope, Default::default()).expect("create Reactor state");
        children.reactor.attach(scope, reactor)?;
        children.takt.attach(scope, RuntimeMemory::create(scope)?)?;
        children
            .settlements
            .attach(scope, Settlement::Memory::create(scope)?)?;
        children
            .profiles
            .attach(scope, crate::profile::memory::v1::create(scope)?)?;
        children
            .prices
            .attach(scope, crate::prices::memory::v1::create(scope)?)?;
        Ok(root)
    })?;
    bind(actor, chains, false)
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        use cdk_rsx_store::ModuleMemory;
        let contract = store.root_contract()?;
        let legacy = contract == <memory::v1::Memory as ModuleMemory>::CONTRACT;
        let actor = if legacy {
            Mem::from_v1(store.open(&memory::v1::KEY)?)?
        } else if contract == <memory::v2::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v2(store.open(&memory::v2::KEY)?)?
        } else if contract == <memory::v3::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v3(store.open(&memory::v3::KEY)?)?
        } else if contract == <memory::v4::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v4(store.open(&memory::v4::KEY)?)?
        } else if contract == <memory::v5::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v5(store.open(&memory::v5::KEY)?)?
        } else if contract == <memory::v6::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v6(store.open(&memory::v6::KEY)?)?
        } else if contract == <memory::v7::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v7(store.open(&memory::v7::KEY)?)?
        } else if contract == <memory::v8::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v8(store.open(&memory::v8::KEY)?)?
        } else if contract == <memory::v9::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v9(store.open(&memory::v9::KEY)?)?
        } else if contract == <memory::v10::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v10(store.open(&memory::v10::KEY)?)?
        } else if contract == <memory::v11::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v11(store.open(&memory::v11::KEY)?)?
        } else if contract == <memory::v12::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v12(store.open(&memory::v12::KEY)?)?
        } else if contract == <memory::v13::Memory as ModuleMemory>::CONTRACT {
            Mem::from_v13(store.open(&memory::v13::KEY)?)?
        } else {
            store.open(&Mem::KEY)?
        };
        bind(actor, &crate::history::config(source()), legacy)
    }
    #[cfg(not(target_family = "wasm"))]
    Err(StoreError::NotInstalled.into())
}

pub(crate) fn shutdown() -> Result<()> {
    cdk_rsx_rechain::ic::shutdown();
    cdk_rsx_reactor::ic::shutdown()?;
    with(|app| {
        let runtime = app.service.settlements.runtime_handle();
        runtime.view(app.access).shutdown()?;
        runtime.scheduler().shutdown()
    });
    Ok(())
}

#[test]
fn private_history_rebuild_spans_pages_and_excludes_a_refused_replacement() {
    use crate::{Action, engine::REPLAY, history, runtime::submit, state::SECOND};
    let mut chains = history::config(source());
    // One configuration, 48 ordinary transfers, 105 preparations/cancels.
    // The following preparation must fail in Rechain after business admission.
    chains[0].limits.max_local_records = 259;
    install_with_history(&chains).unwrap();
    let who = Principal::from_slice(&[62, 1]);
    let config = Action {
        peer: Principal::from_slice(&[63, 1]),
        minter: Principal::from_slice(&[64, 1]),
        ..Action::new(who, 1, 0)
    };
    assert_eq!(submit(&config), 0);
    for key in 1..=48 {
        assert_eq!(
            submit(&Action {
                index: key,
                amount: 10_000,
                ..Action::new(who, 9, key)
            }),
            0
        );
    }
    let payout = |key| Action {
        amount: 10_000,
        when: SECOND,
        extra: 120 * SECOND,
        ..Action::new(who, 4, key)
    };
    for key in 100..205 {
        assert_eq!(submit(&payout(key)), 0);
        assert_eq!(submit(&Action::new(who, 15, key)), 0);
    }
    assert_eq!(submit(&payout(205)), 251);
    let verify = || {
        for key in 100..204 {
            assert_eq!(
                read(|app| Ok(app.venue().retired(who, key).unwrap().status)),
                6
            );
        }
        assert!(read(|app| Ok(app.venue().retired(who, 204).is_none())));
        assert_eq!(submit(&payout(100)), REPLAY);
        assert_eq!(submit(&Action::new(who, 15, 203)), REPLAY);
        assert_eq!(submit(&payout(205)), 251);
    };
    verify();
    read(|app| app.venue().rebuild(app.history(), source()));
    verify();
    shutdown().unwrap();
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod root_upgrade;

#[cfg(test)]
mod queued_outcomes {
    use super::*;
    use crate::{Action, history::VenueLog, runtime, state::SECOND};
    use cdk_rsx_rechain::Chain;
    use cdk_rsx_takt::{Failure, Status};

    fn prepare(limit: u64) -> Principal {
        let mut chains = crate::history::config(source());
        chains[0].limits.max_local_records = limit;
        install_with_history(&chains).unwrap();
        let who = Principal::from_slice(&[72, 1]);
        for action in [
            Action {
                peer: Principal::from_slice(&[73, 1]),
                minter: Principal::from_slice(&[74, 1]),
                ..Action::new(who, 1, 0)
            },
            Action {
                index: 1,
                amount: 10_000,
                ..Action::new(who, 9, 1)
            },
            Action {
                amount: 5_000,
                when: SECOND,
                extra: 120 * SECOND,
                ..Action::new(who, 4, 2)
            },
            Action {
                when: 2 * SECOND,
                ..Action::new(who, 5, 2)
            },
        ] {
            assert_eq!(runtime::submit(&action), 0);
        }
        assert_eq!(runtime::settle(who, 2, 0), 0);
        who
    }

    fn refusal(who: Principal) -> Action {
        Action {
            when: 3 * SECOND,
            side: 1,
            ..Action::new(who, 7, 2)
        }
    }

    fn check(who: Principal, paused: bool, status: u8, records: u64, pending: u32) {
        runtime::inspect(|d| {
            let tx = d.transfers[d.transfer(who, 2).unwrap()];
            let user = d.user(tx.owner);
            assert_eq!((d.paused, tx.status, tx.attempts), (paused, status, 1));
            assert_eq!(user.free[0], 4_000);
            assert_eq!(user.locked[0], if status == 4 { 0 } else { 6_000 });
            assert_eq!(d.consumed(0, 0), status == 4);
        });
        read(|app| {
            assert_eq!(
                app.history().stats(VenueLog::ID)?.unwrap().next_index,
                records
            );
            assert_eq!(app.settlements().pending()?, pending);
            Ok(())
        });
    }

    fn drain() {
        for _ in 0..4 {
            with(|app| {
                let runtime = app.settlements().runtime_handle();
                runtime.scheduler().run(app.access, || 4 * SECOND, || 0)?;
                Ok(())
            });
            if read(|app| app.settlements().pending()) == 0 {
                return;
            }
        }
        panic!("queued evidence did not reach a terminal Takt result");
    }

    fn credit_promotion(limit: u64, posted: bool) {
        use crate::profile;
        let mut chains = crate::history::config(source());
        chains[0].limits.max_local_records = limit;
        install_with_history(&chains).unwrap();
        let who = Principal::from_slice(&[67, 1]);
        let draft = profile::open(who, SECOND, Some([1; 6]), "ICP".into(), vec![]);
        assert_eq!((draft.code, draft.promoted), (0, false));
        for action in [
            Action {
                peer: Principal::from_slice(&[68, 1]),
                minter: Principal::from_slice(&[69, 1]),
                when: SECOND,
                ..Action::new(who, 1, 0)
            },
            Action {
                amount: 10_000,
                when: SECOND,
                extra: 120 * SECOND,
                ..Action::new(who, 3, 1)
            },
            Action {
                when: 2 * SECOND,
                ..Action::new(who, 5, 1)
            },
        ] {
            assert_eq!(runtime::submit(&action), 0);
        }
        assert_eq!(runtime::settle(who, 1, 0), 0);
        assert!(!profile::read(who, 3 * SECOND).promoted);
        drain();
        read(|app| {
            let stats = app.history().stats(VenueLog::ID)?.unwrap();
            assert_eq!(stats.next_index, limit);
            if !posted {
                let results = app.settlements().execution_page(None, 128)?;
                assert!(matches!(
                    results.entries[0].status,
                    Status::Failed(Failure::App(251))
                ));
            }
            Ok(())
        });
        runtime::inspect(|d| {
            let transfer = d.transfers[d.transfer(who, 1).unwrap()];
            assert_eq!(d.revision, limit);
            assert_eq!(transfer.status, if posted { 4 } else { 2 });
            assert_eq!(
                d.user(transfer.owner).free[0],
                if posted { 10_000 } else { 0 }
            );
        });
        let after = profile::read(who, 4 * SECOND);
        assert_eq!((after.code, after.promoted), (0, posted));
        assert_eq!(after.revision, draft.revision);
        assert_eq!(after.username, draft.username);
        assert_eq!(after.last, draft.last);
        // A hidden promotion would incorrectly keep the refused draft alive.
        let expired = profile::read(who, SECOND + 7 * 86_400 * SECOND);
        assert_eq!(expired.code, if posted { 0 } else { 8 });
        shutdown().unwrap();
    }

    #[test]
    fn rechain_refusal_of_a_queued_pull_leaves_its_profile_evictable() {
        credit_promotion(3, false);
    }

    #[test]
    fn committed_pull_promotes_its_profile_without_spending_another_record() {
        credit_promotion(4, true);
    }

    #[test]
    fn refusal_cannot_unlock_a_queued_payout() {
        let who = prepare(16);
        let ordinary = refusal(who);
        assert_eq!(runtime::submit(&ordinary), 9);
        let deficit = Action {
            price: 1,
            ..ordinary
        };
        assert_eq!(runtime::submit(&Action { side: 2, ..deficit }), 9);
        check(who, false, 2, 4, 1);
        assert_eq!(runtime::submit(&deficit), 9);
        check(who, true, 3, 5, 1);
        for op in [5, 7, 20, 21] {
            assert_eq!(runtime::submit(&Action { op, ..ordinary }), 9);
        }
        assert_eq!(runtime::submit(&deficit), 9);
        check(who, true, 3, 5, 1);
        drain();
        check(who, true, 4, 6, 0);
        assert_eq!(runtime::settle(who, 2, 0), 0);
        assert_eq!(runtime::submit(&ordinary), crate::engine::REPLAY);
        check(who, true, 4, 6, 0);
        shutdown().unwrap();
    }

    #[test]
    fn queued_pull_precedes_refusal_without_pausing_or_blocking_another_owner() {
        let alice = prepare(16);
        let bob = Principal::from_slice(&[75, 1]);
        for key in [2, 3] {
            assert_eq!(
                runtime::submit(&Action {
                    amount: 2_000,
                    when: SECOND,
                    extra: 120 * SECOND,
                    ..Action::new(bob, 3, key)
                }),
                0
            );
            assert_eq!(
                runtime::submit(&Action {
                    when: 2 * SECOND,
                    ..Action::new(bob, 5, key)
                }),
                0
            );
        }
        // Alice's queued key 2 must not mask Bob's unqueued refusal.
        assert_eq!(runtime::submit(&refusal(bob)), 0);
        assert_eq!(runtime::settle(bob, 3, 2), 0);
        for price in [0, 1] {
            assert_eq!(
                runtime::submit(&Action {
                    key: 3,
                    price,
                    ..refusal(bob)
                }),
                9
            );
        }
        check(alice, false, 2, 9, 2);
        drain();
        check(alice, false, 4, 11, 0);
        runtime::inspect(|d| {
            assert_eq!(d.transfers[d.transfer(bob, 2).unwrap()].status, 5);
            let paid = d.transfers[d.transfer(bob, 3).unwrap()];
            assert_eq!((paid.status, paid.block), (4, 2));
            assert_eq!(d.user(paid.owner).free[0], 2_000);
        });
        shutdown().unwrap();
    }

    #[test]
    fn full_history_finishes_takt_without_refunding_or_resending() {
        let who = prepare(4);
        drain();
        check(who, false, 2, 4, 0);
        read(|app| {
            let results = app.settlements().execution_page(None, 128)?;
            assert_eq!(results.entries.len(), 1);
            assert!(matches!(
                results.entries[0].status,
                Status::Failed(Failure::App(251))
            ));
            Ok(())
        });
        for op in [5, 7, 20, 21] {
            assert_eq!(runtime::submit(&Action { op, ..refusal(who) }), 9);
        }
        assert_eq!(runtime::settle(who, 2, 2), 15);
        assert_eq!(runtime::settle(who, 2, 0), 0);
        assert_eq!(runtime::settle(who, 2, 0), 0);
        check(who, false, 2, 4, 1);
        drain();
        check(who, false, 2, 4, 0);
        shutdown().unwrap();
    }
}

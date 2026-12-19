//! One physical root per Civic role. The same binding path reconstructs
//! every owner, workflow driver and certification lease on install and restore.
#[cdk_rsx::root(
    state = App, error = Error, arguments = Launch, init = install, previous = [memory::v1::Memory, memory::v2::Memory, memory::v3::Memory, memory::v4::Memory, memory::v5::Memory, memory::v6::Memory, memory::v7::Memory, memory::v8::Memory],
    restore = reopen, check = drained, shutdown = shutdown
)]
pub mod memory;

use crate::{
    audit, council, funds, grants, settings, swap,
    types::{AppOrigin, Launch, Network, RewardParameters},
    upgrades,
    workflows::{Services, payment, return_app, settlement, upgrade},
};
use cdk_rsx::Principal;
use cdk_rsx_engine_hylix::{Arena, HYLIX_POLICY};
use cdk_rsx_reactor::{Error, Reactor, Result, Runtime, scheduler::Scheduler};
use cdk_rsx_store::{Access, Actor, ModuleRef, ReadScope, Scope, Store};
use cdk_rsx_takt::{RuntimeSettings, Settings, memory::v1::RuntimeMemory};
use memory::current as Mem;
use std::rc::Rc;

const READER: u32 = 1;
const PAYMENT: u64 = 1;
const SETTLEMENT: u64 = 2;
const INSTALLATION: u64 = 3;
const RETURN: u64 = 4;
const RETURN_LIMIT: u32 = 32;
const NO_TRANSPORT: u32 = u32::MAX;
pub(crate) const PAYMENT_LIMIT: u32 = 128;
const SETTLEMENT_LIMIT: u32 = 128;
const INSTALLATION_LIMIT: u32 = 32;
const CONCURRENT_CALLS: u32 = 40;

fn reactor_settings() -> cdk_rsx_reactor::Settings {
    let mut settings = cdk_rsx_reactor::Settings::default();
    // Each Takt remote call acquires two interactive callback units. Leave the
    // scheduler's control reserve available even at full launch concurrency.
    settings.scheduler.max_callbacks = 2 * CONCURRENT_CALLS + settings.scheduler.reserved_control;
    settings
}

#[cdk_rsx::service(actor = actor, error = Error)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    services: Services,
    #[service]
    reactor: Rc<Reactor>,
    #[service]
    payments: Rc<payment::generated::Engine>,
    #[service]
    settlements: Rc<settlement::generated::Engine>,
    #[service]
    installations: Rc<upgrade::generated::Engine>,
    #[service]
    returns: Rc<return_app::generated::Engine>,
}

impl<'a, A: Access + 'a> AppView<'a, A> {
    pub(crate) fn services(&self) -> &'a Services {
        &self.service.services
    }

    pub(crate) fn settings(&self) -> settings::View<'a, A> {
        self.services().settings.view(self.access)
    }

    pub(crate) fn council(&self) -> council::View<'a, A> {
        self.services().council.view(self.access)
    }

    pub(crate) fn swap(&self) -> swap::View<'a, A> {
        self.services().swap.view(self.access)
    }

    pub(crate) fn funds(&self) -> funds::View<'a, A> {
        self.services().funds.view(self.access)
    }

    pub(crate) fn grants(&self) -> grants::View<'a, A> {
        self.services().grants.view(self.access)
    }

    pub(crate) fn upgrades(&self) -> upgrades::View<'a, A> {
        self.services().upgrades.view(self.access)
    }

    pub(crate) fn history(&self) -> cdk_rsx_rechain::View<'a, A> {
        self.services().history.view(self.access)
    }

    pub(crate) fn reserve(&self) -> audit::View<'a, A> {
        self.services().reserve.view(self.access)
    }

    // The shared pending limit is the sum of the four engine limits.
    // Check this engine in the same turn as a new business reservation.
    pub(crate) fn payment_queue_full(&self) -> Result<bool> {
        Ok(self.payments().pending()? >= PAYMENT_LIMIT)
    }
}

impl<'a, 's> AppView<'a, Scope<'s>> {
    pub(crate) fn scope(&self) -> &'a Scope<'s> {
        self.access
    }

    pub(crate) fn audit(&self) -> audit::Log<'a, 's> {
        self.services().audit(self.scope())
    }
}

fn create(
    store: &Store,
    config: Network,
    source: Principal,
    reward: RewardParameters,
    origins: Option<Vec<AppOrigin>>,
) -> Result<Actor<Mem::Memory>> {
    config.validate(source).map_err(Error::InvalidInput)?;
    if let Some(list) = &origins {
        AppOrigin::validate_set(&config, list).map_err(Error::InvalidInput)?;
    }
    council::rewards::validate_launch(&reward, config.pool + config.reserve)
        .map_err(Error::InvalidInput)?;
    Ok(store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        let slots = root.reference().children(scope, &Mem::KEY)?;
        slots
            .settings
            .attach(scope, settings::create(scope, config)?)?;
        slots
            .council
            .attach(scope, council::initial(scope, reward)?)?;
        slots.swap.attach(scope, swap::create(scope)?)?;
        slots.funds.attach(scope, funds::create(scope)?)?;
        slots.grants.attach(scope, grants::create(scope)?)?;
        let owner = match origins {
            Some(list) => upgrades::initial(scope, list)?,
            None => upgrades::create(scope)?,
        };
        slots.upgrades.attach(scope, owner)?;
        slots
            .returns
            .attach(scope, return_app::memory::v1::Memory::create(scope)?)?;
        slots.reserve.attach(scope, audit::create(scope)?)?;
        let history = cdk_rsx_rechain::stable::new(scope, &audit::config(source))
            .expect("Civic chain definitions");
        slots.history.attach(scope, history)?;
        let runtime = cdk_rsx_reactor::memory::new_runtime(scope, source, READER)
            .expect("Reactor source and reader");
        slots.runtime.attach(scope, runtime)?;
        let reactor = cdk_rsx_reactor::memory::new(scope, reactor_settings())
            .expect("Reactor transport settings");
        slots.reactor.attach(scope, reactor)?;
        slots.takt.attach(scope, RuntimeMemory::create(scope)?)?;
        slots
            .payments
            .attach(scope, payment::memory::v1::Memory::create(scope)?)?;
        slots
            .settlements
            .attach(scope, settlement::memory::v1::Memory::create(scope)?)?;
        slots
            .installations
            .attach(scope, upgrade::memory::v1::Memory::create(scope)?)?;
        Ok(root)
    })?)
}

fn limits(max_pending: u32, max_results: u32) -> Settings {
    Settings {
        max_pending,
        max_concurrent: max_pending.min(CONCURRENT_CALLS),
        max_nodes: 16,
        max_results,
        result_retention_nanos: 8 * crate::types::DAY * 1_000_000_000,
        trace_events: 32,
        ..Default::default()
    }
}

// Read references once. Drivers keep the same owner handles as ingress and
// create new views under the scope they receive from the Reactor scheduler.
struct Bound {
    services: Services,
    reactor: Rc<Reactor>,
    payments: Rc<payment::generated::Engine>,
    settlements: Rc<settlement::generated::Engine>,
    installations: Rc<upgrade::generated::Engine>,
    returns: Rc<return_app::generated::Engine>,
}

fn bind(scope: &ReadScope<'_>, root: ModuleRef<Mem::Memory>, source: Principal) -> Result<Bound> {
    let children = root.children(scope, &Mem::KEY)?;
    macro_rules! slot {
        ($name:ident) => {
            children.$name.reference(scope)?.ok_or(Error::NotFound)?
        };
    }
    let services = Services {
        settings: Rc::new(settings::Settings::bind(slot!(settings))),
        council: Rc::new(council::Council::bind(slot!(council))),
        swap: Rc::new(swap::Swap::bind(slot!(swap))),
        funds: Rc::new(funds::Funds::bind(slot!(funds))),
        grants: Rc::new(grants::Grants::bind(slot!(grants))),
        upgrades: Rc::new(upgrades::Upgrades::bind(slot!(upgrades))),
        reserve: Rc::new(audit::Reserve::bind(slot!(reserve))),
        history: cdk_rsx_rechain::Runtime::bind_stable(
            scope,
            slot!(history),
            &audit::config(source),
        )?,
    };
    services
        .settings
        .view(scope)
        .config()?
        .validate(source)
        .map_err(Error::InvalidInput)?;

    let settings = reactor_settings();
    let scheduler = Scheduler::new(settings.scheduler)?;
    let transport = Runtime::bind(scope, slot!(runtime), source, READER, scheduler.clone())?;
    let reactor = Reactor::bind(scope, slot!(reactor), settings, transport)?;
    // The global pending limit equals the sum of the namespace limits. An
    // uncertain settlement cannot consume the slots reserved for refunds.
    let takt = cdk_rsx_takt::Runtime::bind(
        slot!(takt),
        RuntimeSettings {
            max_pending: PAYMENT_LIMIT + SETTLEMENT_LIMIT + INSTALLATION_LIMIT + RETURN_LIMIT,
            max_concurrent: CONCURRENT_CALLS,
            max_physical: CONCURRENT_CALLS,
        },
        scheduler,
    )?;

    let payments = Rc::new(payment::generated::Engine::bind(
        slot!(payments),
        PAYMENT,
        payment::generated::settings(limits(PAYMENT_LIMIT, 10_000)),
        takt.clone(),
    )?);
    let settlements = Rc::new(settlement::generated::Engine::bind(
        slot!(settlements),
        SETTLEMENT,
        settlement::generated::settings(limits(SETTLEMENT_LIMIT, 10_000)),
        takt.clone(),
    )?);
    let returns = Rc::new(return_app::generated::Engine::bind(
        slot!(returns),
        RETURN,
        return_app::generated::settings(limits(RETURN_LIMIT, 128)),
        takt.clone(),
    )?);
    let installations = Rc::new(upgrade::generated::Engine::bind(
        slot!(installations),
        INSTALLATION,
        upgrade::generated::settings(limits(INSTALLATION_LIMIT, 256)),
        takt,
    )?);
    Ok(Bound {
        services,
        reactor,
        payments,
        settlements,
        installations,
        returns,
    })
}

fn start(actor: Actor<Mem::Memory>, source: Principal) -> Result<()> {
    let handles = actor.read(|scope, root| Ok(bind(scope, root, source)))??;
    let store = actor.store().clone();
    let Bound {
        services,
        reactor,
        payments,
        settlements,
        installations,
        returns,
    } = handles;
    cdk_rsx_takt::driver::attach(
        store.clone(),
        payments.clone(),
        payment::Factory(services.clone()),
        reactor.clone(),
        |_| NO_TRANSPORT,
    )?;
    cdk_rsx_takt::driver::attach(
        store.clone(),
        settlements.clone(),
        settlement::Factory(services.clone()),
        reactor.clone(),
        |_| NO_TRANSPORT,
    )?;
    cdk_rsx_takt::driver::attach(
        store.clone(),
        installations.clone(),
        upgrade::Factory(services.clone()),
        reactor.clone(),
        |_| NO_TRANSPORT,
    )?;
    cdk_rsx_takt::driver::attach(
        store.clone(),
        returns.clone(),
        return_app::Factory(services.clone()),
        reactor.clone(),
        |_| NO_TRANSPORT,
    )?;
    let app = App::new(
        actor,
        services,
        reactor,
        payments,
        settlements,
        installations,
        returns,
    );
    let runtime = app.reactor.runtime_handle();
    #[cfg(target_family = "wasm")]
    cdk_rsx_reactor::ic::start(store, Rc::new(crate::runtime::Civic), runtime.clone());
    app.read(|view| {
        cdk_rsx_rechain::ic::start(view.history(), runtime.scheduler.clone());
        Ok(())
    })?;
    save(app);
    #[cfg(target_family = "wasm")]
    crate::schedule();
    Ok(())
}

// One exclusive stable arena per fresh Civic role. The Rechain owner stores
// all five journals there, with metadata in its own private Nyxus child.
fn fresh_store() -> Result<Store> {
    #[cfg(target_family = "wasm")]
    let (store, bytes) = (Store::initialize()?, unsafe {
        // SAFETY: this Store is the sole stable-memory provider for the role.
        cdk_rsx_platform::StableMemory::acquire()
    });
    #[cfg(not(target_family = "wasm"))]
    let (store, bytes) = (Store::default(), cdk_rsx_platform::VecMemory::new());
    let arena = Arena::format(bytes, HYLIX_POLICY).map_err(|_| cdk_rsx_store::Error::Hylix)?;
    Ok(store.with_hylix(arena)?)
}

fn install(
    Launch {
        config,
        rewards,
        origins,
        index,
    }: Launch,
) -> Result<()> {
    let config = Network::fresh(config, index).map_err(Error::InvalidInput)?;
    #[cfg(target_family = "wasm")]
    let source = cdk_rsx::api::canister_self();
    #[cfg(not(target_family = "wasm"))]
    let source = config.governance;
    start(
        create(
            &fresh_store()?,
            config,
            source,
            rewards.unwrap_or_default(),
            Some(origins),
        )?,
        source,
    )
}

// Convert only the exact retained owner catalogs. Never interpret an
// original launch as having captured controller consent retroactively.
fn restore_store(store: &Store) -> Result<Actor<Mem::Memory>> {
    use cdk_rsx_store::{Error::UnboundChildren, ModuleMemory};
    macro_rules! retain {
        ($up:ident, $cx:ident, $from:ident, $to:ident, $($name:ident),+) => {{
            let owner = $from.settings.take($cx)?.ok_or(UnboundChildren)?;
            $to.settings.attach($cx, settings::convert($up, owner)?)?;
            $(
                $to.$name.attach($cx, $from.$name.take($cx)?.ok_or(UnboundChildren)?)?;
            )+
        }};
    }
    macro_rules! move_swap {
        ($up:ident, $cx:ident, $from:ident, $to:ident) => {{
            let owner = $from.swap.take($cx)?.ok_or(UnboundChildren)?;
            $to.swap.attach($cx, swap::convert($up, owner)?)?;
        }};
    }
    macro_rules! finish {
        ($up:ident, $cx:ident, $from:ident, $to:ident) => {{
            move_swap!($up, $cx, $from, $to);
            let owner = $from.upgrades.take($cx)?.ok_or(UnboundChildren)?;
            $to.upgrades.attach($cx, upgrades::convert($up, owner)?)?;
            $to.returns
                .attach($cx, return_app::memory::v1::Memory::create($cx)?)?;
            retain!(
                $up,
                $cx,
                $from,
                $to,
                grants,
                reserve,
                history,
                runtime,
                reactor,
                takt,
                payments,
                settlements,
                installations
            );
            Ok(())
        }};
    }
    let contract = store.root_contract()?;
    if contract == <memory::v1::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v1::KEY)?;
        return Ok(old.upgrade(
            &memory::v1::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                let old_funds = from.funds.take(cx)?.ok_or(UnboundChildren)?;
                to.council.attach(cx, council::convert(up, old_council)?)?;
                to.funds.attach(cx, funds::convert(up, old_funds)?)?;
                finish!(up, cx, from, to)
            },
        )?);
    }
    if contract == <memory::v2::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v2::KEY)?;
        return Ok(old.upgrade(
            &memory::v2::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_funds = from.funds.take(cx)?.ok_or(UnboundChildren)?;
                to.funds.attach(cx, funds::convert_v2(up, old_funds)?)?;
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                to.council
                    .attach(cx, council::convert_v2(up, old_council)?)?;
                finish!(up, cx, from, to)
            },
        )?);
    }
    if contract == <memory::v3::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v3::KEY)?;
        return Ok(old.upgrade(
            &memory::v3::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                to.council
                    .attach(cx, council::convert_v2(up, old_council)?)?;
                let old_funds = from.funds.take(cx)?.ok_or(UnboundChildren)?;
                to.funds.attach(cx, funds::convert_v2(up, old_funds)?)?;
                move_swap!(up, cx, from, to);
                retain!(
                    up,
                    cx,
                    from,
                    to,
                    grants,
                    upgrades,
                    reserve,
                    history,
                    runtime,
                    reactor,
                    takt,
                    payments,
                    settlements,
                    returns,
                    installations
                );
                Ok(())
            },
        )?);
    }
    if contract == <memory::v4::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v4::KEY)?;
        return Ok(old.upgrade(
            &memory::v4::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                to.council
                    .attach(cx, council::convert_v2(up, old_council)?)?;
                move_swap!(up, cx, from, to);
                retain!(
                    up,
                    cx,
                    from,
                    to,
                    funds,
                    grants,
                    upgrades,
                    reserve,
                    history,
                    runtime,
                    reactor,
                    takt,
                    payments,
                    settlements,
                    returns,
                    installations
                );
                Ok(())
            },
        )?);
    }
    if contract == <memory::v5::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v5::KEY)?;
        return Ok(old.upgrade(
            &memory::v5::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                to.council
                    .attach(cx, council::convert_v3(up, old_council)?)?;
                move_swap!(up, cx, from, to);
                retain!(
                    up,
                    cx,
                    from,
                    to,
                    funds,
                    grants,
                    upgrades,
                    reserve,
                    history,
                    runtime,
                    reactor,
                    takt,
                    payments,
                    settlements,
                    returns,
                    installations
                );
                Ok(())
            },
        )?);
    }
    if contract == <memory::v6::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v6::KEY)?;
        return Ok(old.upgrade(
            &memory::v6::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                to.council
                    .attach(cx, council::convert_v4(up, old_council)?)?;
                move_swap!(up, cx, from, to);
                retain!(
                    up,
                    cx,
                    from,
                    to,
                    funds,
                    grants,
                    upgrades,
                    reserve,
                    history,
                    runtime,
                    reactor,
                    takt,
                    payments,
                    settlements,
                    returns,
                    installations
                );
                Ok(())
            },
        )?);
    }
    if contract == <memory::v7::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v7::KEY)?;
        return Ok(old.upgrade(
            &memory::v7::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                let old_council = from.council.take(cx)?.ok_or(UnboundChildren)?;
                to.council
                    .attach(cx, council::convert_v4(up, old_council)?)?;
                retain!(
                    up,
                    cx,
                    from,
                    to,
                    swap,
                    funds,
                    grants,
                    upgrades,
                    reserve,
                    history,
                    runtime,
                    reactor,
                    takt,
                    payments,
                    settlements,
                    returns,
                    installations
                );
                Ok(())
            },
        )?);
    }
    if contract == <memory::v8::Memory as ModuleMemory>::CONTRACT {
        let old = store.open(&memory::v8::KEY)?;
        return Ok(old.upgrade(
            &memory::v8::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |up, from, to| {
                let cx = up.scope();
                retain!(
                    up,
                    cx,
                    from,
                    to,
                    council,
                    swap,
                    funds,
                    grants,
                    upgrades,
                    reserve,
                    history,
                    runtime,
                    reactor,
                    takt,
                    payments,
                    settlements,
                    returns,
                    installations
                );
                Ok(())
            },
        )?);
    }
    Ok(store.open(&Mem::KEY)?)
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated hook admitted the retained Store and teardown
        // released its provider. Never format the retained arena on restore.
        let (store, bytes) =
            unsafe { (Store::reopen()?, cdk_rsx_platform::StableMemory::acquire()) };
        let arena = Arena::open(bytes, HYLIX_POLICY).map_err(|_| cdk_rsx_store::Error::Hylix)?;
        let store = store.with_hylix(arena)?;
        start(restore_store(&store)?, cdk_rsx::api::canister_self())
    }
    #[cfg(not(target_family = "wasm"))]
    Err(Error::InvalidInput("restore needs a prepared Wasm image"))
}

pub(crate) fn is_bound() -> bool {
    !cdk_rsx::transient::RootKey::is_empty(&APP)
}

// The generated pre-upgrade gate runs this before detaching any controllers.
// A paused or blocked execution still owns a slot, even without a live call.
fn drained() -> Result<()> {
    cdk_rsx::transient::RootKey::with(&APP, |app| {
        app.read(|view| {
            view.reactor().assert_drained()?;
            let takt = view.payments().runtime_handle();
            if takt.view(view.access).stats()? != Default::default()
                || takt.scheduler().stats().permits != 0
            {
                return Err(Error::InvalidInput(
                    "Civic has unfinished workflows or calls",
                ));
            }
            Ok(())
        })
    })
}

fn shutdown() -> Result<()> {
    cdk_rsx_rechain::ic::shutdown();
    cdk_rsx_reactor::ic::shutdown()?;
    with(|app| {
        let takt = app.payments().runtime_handle();
        takt.view(app.scope()).shutdown()?;
        takt.scheduler().shutdown()
    });
    Ok(())
}

#[cfg(test)]
fn clear_test_root() {
    use cdk_rsx::transient::RootKey;
    if !APP.is_empty() {
        drained().expect("Civic test root still active");
        shutdown().expect("drain Civic test root");
        APP.clear();
    }
}

#[cfg(test)]
pub(crate) fn reset_for_role(config: Network, source: Principal) {
    clear_test_root();
    let store = fresh_store().expect("create Civic test Store");
    let actor = create(&store, config, source, RewardParameters::default(), None)
        .expect("create Civic test root");
    start(actor, source).expect("bind Civic test services");
}

#[cfg(test)]
pub(crate) fn reset_for_custody(config: Network, origins: Vec<AppOrigin>) {
    clear_test_root();
    let source = config.root;
    let store = fresh_store().expect("create Civic test Store");
    let actor = create(
        &store,
        config,
        source,
        RewardParameters::default(),
        Some(origins),
    )
    .expect("create Civic custody test root");
    start(actor, source).expect("bind Civic test services");
}

#[cfg(test)]
pub(crate) fn reset_for_graph(config: Network) {
    let source = config.governance;
    reset_for_role(config, source);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::UNIT;

    fn check_bindings(config: &Network, swap_blocks: u64) {
        assert!(!cdk_rsx_rechain::ic::is_shutdown());
        let shared = read(|app| {
            assert_eq!(app.settings().config()?, *config);
            assert_eq!(app.history().chain_ids()?, vec![1, 2, 3, 4, 5]);
            for id in 1..=5 {
                let chain = app.history().stats(id)?.expect("registered chain");
                assert!(chain.recorded);
                assert_eq!(chain.next_index, if id == 2 { swap_blocks } else { 0 });
            }
            assert_eq!(app.payments().namespace()?, PAYMENT);
            assert_eq!(app.settlements().namespace()?, SETTLEMENT);
            assert_eq!(app.installations().namespace()?, INSTALLATION);
            assert_eq!(app.returns().namespace()?, RETURN);
            let shared = app.payments().runtime_handle();
            assert!(Rc::ptr_eq(&shared, &app.settlements().runtime_handle()));
            assert!(Rc::ptr_eq(&shared, &app.installations().runtime_handle()));
            assert!(Rc::ptr_eq(&shared, &app.returns().runtime_handle()));
            Ok(shared)
        });
        let scheduler = shared.scheduler();
        let held: Vec<_> = (0..CONCURRENT_CALLS)
            .map(|_| {
                scheduler
                    .acquire(cdk_rsx_reactor::Priority::Interactive, 2)
                    .unwrap()
            })
            .collect();
        assert!(!scheduler.can_acquire(cdk_rsx_reactor::Priority::Interactive, 2));
        assert!(scheduler.can_acquire(cdk_rsx_reactor::Priority::Control, 1));
        assert!(drained().is_err());
        assert!(!cdk_rsx_rechain::ic::is_shutdown());
        drop(held);
        drained().unwrap();
    }

    fn sample() -> Network {
        let id = |n| Principal::from_slice(&[n, 1]);
        Network::from(crate::types::Config {
            governance: id(1),
            swap: id(2),
            root: id(3),
            token: id(4),
            icp: id(5),
            apps: vec![id(6)],
            opens: 100,
            closes: 600,
            pool: 1_000_000 * UNIT,
            reserve: 250_000 * UNIT,
            min_raise: 3 * UNIT,
            min_buyers: 3,
            min_bid: UNIT / 5,
            max_bid: 3 * UNIT,
            cap: 12 * UNIT,
            token_fee: 10_000,
            icp_fee: 10_000,
        })
    }

    #[test]
    fn member_payouts_exclude_every_service_account_but_preserve_wallet_choice() {
        use crate::types::{Recipient, destination};
        let cfg = sample();
        let owner = Principal::from_slice(&[42, 1]);
        for sub in [None, Some(vec![0; 32]), Some(vec![42; 32])] {
            let pay = |principal| {
                destination(
                    &cfg,
                    owner,
                    Some(Recipient {
                        owner: principal,
                        subaccount: sub.clone(),
                    }),
                )
            };
            for id in [cfg.governance, cfg.root, cfg.swap, cfg.icp, cfg.token] {
                assert!(pay(id).is_err());
            }
            let expected = sub.clone().filter(|v| v[0] != 0).unwrap_or_default();
            assert_eq!(pay(owner), Ok((owner, expected.clone())));
            assert_eq!(pay(cfg.apps[0]), Ok((cfg.apps[0], expected)));
        }
        assert_eq!(destination(&cfg, owner, None), Ok((owner, vec![])));
    }

    #[test]
    fn only_a_complete_canonical_controller_list_can_authorize_each_target() {
        let id = |n| Principal::from_slice(&[n, 1]);
        let mut cfg = sample();
        cfg.apps.push(id(7));
        let list = cfg
            .apps
            .iter()
            .map(|&app| AppOrigin {
                app,
                wasm_hash: vec![8; 32],
                controllers: vec![id(8), id(9)],
            })
            .collect::<Vec<_>>();
        let check = |origins: &[AppOrigin]| AppOrigin::validate_set(&cfg, origins);
        assert!(check(&list).is_ok());
        assert!(check(&list[1..]).is_err());
        let mut wrong = list.clone();
        wrong.swap(0, 1);
        assert!(check(&wrong).is_err());
        wrong[0] = wrong[1].clone();
        assert!(check(&wrong).is_err());
        wrong = list.clone();
        wrong[1].wasm_hash.pop();
        assert!(check(&wrong).is_err());
        for set in [
            vec![],
            vec![id(9), id(8)],
            vec![id(8), id(8)],
            (8..19).map(id).collect(),
            vec![Principal::anonymous()],
            vec![Principal::management_canister()],
        ]
        .into_iter()
        .chain((1..=7).map(|i| vec![id(i)]))
        {
            let mut invalid = list.clone();
            invalid[1].controllers = set;
            assert!(check(&invalid).is_err());
        }
        let mut largest = list;
        largest[0].controllers = (8..18).map(id).collect();
        assert!(check(&largest).is_ok());
    }

    #[test]
    fn drained_root_rebinds_recorded_chains_and_shared_workflow_runtime() -> Result<()> {
        let config = sample();
        let source = config.swap;
        let store = fresh_store()?;
        start(
            create(
                &store,
                config.clone(),
                source,
                RewardParameters::default(),
                None,
            )?,
            source,
        )?;
        check_bindings(&config, 0);
        let open = swap::Command::Open {
            terms: (&config).into(),
            now: config.opens,
        };
        assert_eq!(with(|app| app.swap().dispatch(app.audit(), &open)), Ok(0));
        clear_test_root();
        assert!(cdk_rsx_rechain::ic::is_shutdown());
        // All roles use the same schema. A swap image must nevertheless
        // reject the governance canister's otherwise valid identity.
        assert!(start(store.open(&Mem::KEY)?, config.governance).is_err());
        assert!(cdk_rsx_rechain::ic::is_shutdown());
        start(store.open(&Mem::KEY)?, source)?;
        // The sale state and its matching block must survive together. A
        // duplicate open should fail without appending another block.
        assert!(with(|app| app.swap().dispatch(app.audit(), &open)).is_err());
        check_bindings(&config, 1);
        clear_test_root();
        Ok(())
    }
}

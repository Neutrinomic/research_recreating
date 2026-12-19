//! One Reactor scheduler drives Takt grants and Rechain maintenance.
#[cdk_rsx::root(
    state = App, init = install, restore = reopen, shutdown = shutdown,
    error = cdk_rsx_takt::Error, arguments = ()
)]
pub mod memory;

use crate::{
    venue::{self, Venue},
    workflows::grant::{Factory, generated, memory::v1 as Grant},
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
    grants: Rc<generated::Engine>,
}

fn source() -> Principal {
    #[cfg(target_family = "wasm")]
    return cdk_rsx::api::canister_self();
    #[cfg(not(target_family = "wasm"))]
    Principal::anonymous()
}

fn bind(actor: Actor<Mem::Memory>, chains: &[ChainConfig<'_>]) -> Result<()> {
    let (venue, history, runtime, reactor, takt, grants) = actor.read(|scope, root| {
        let children = root.children(scope, &Mem::KEY)?;
        Ok((
            children
                .venue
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
                .grants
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
    let venue = Rc::new(Venue::bind(venue));
    let runtime = cdk_rsx_takt::Runtime::bind(takt, Default::default(), scheduler)?;
    let grants = Rc::new(generated::Engine::bind(
        grants,
        1,
        generated::settings(Settings {
            max_pending: 64,
            max_nodes: 2,
            max_results: 64,
            ..Default::default()
        }),
        runtime,
    )?);
    cdk_rsx_takt::driver::attach(
        actor.store().clone(),
        grants.clone(),
        Factory {
            venue: venue.clone(),
            history: history.clone(),
        },
        reactor.clone(),
        |_| 1,
    )?;
    let app = App::new(actor, venue, history, grants);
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

fn install((): ()) -> Result<()> {
    install_with_history(&crate::history::config(source()))
}

fn install_with_history(chains: &[ChainConfig<'_>]) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        let children = root.reference().children(scope, &Mem::KEY)?;
        children.venue.attach(scope, venue::create(scope)?)?;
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
            .grants
            .attach(scope, Grant::Memory::create(scope)?)?;
        Ok(root)
    })?;
    bind(actor, chains)
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        bind(store.open(&Mem::KEY)?, &crate::history::config(source()))
    }
    #[cfg(not(target_family = "wasm"))]
    Err(StoreError::NotInstalled.into())
}

fn shutdown() -> Result<()> {
    cdk_rsx_rechain::ic::shutdown();
    cdk_rsx_reactor::ic::shutdown()?;
    with(|app| {
        let runtime = app.service.grants.runtime_handle();
        runtime.view(app.access).shutdown()?;
        runtime.scheduler().shutdown()
    });
    Ok(())
}

#[cfg(test)]
mod tests;

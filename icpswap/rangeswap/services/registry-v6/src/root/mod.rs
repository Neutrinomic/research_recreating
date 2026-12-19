//! Attach the history, shared runtime, and application projection.
#[cdk_rsx::root(
    state = App, error = Error, init = install, restore = reopen,
    shutdown = shutdown, arguments = (), previous = [memory::v2::Memory]
)]
pub mod memory;

use crate::{
    book::{self, Book},
    history,
};
use cdk_rsx::Principal;
use cdk_rsx_reactor::{Error, Result, Runtime, scheduler::Scheduler};
use cdk_rsx_store::{Actor, ModuleRef, ReadScope, Store};
use memory::current as Mem;
use std::rc::Rc;

const READER_VERSION: u32 = 1;

#[cdk_rsx::service(actor = actor, error = Error)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    book: Book,
    #[service]
    history: Rc<cdk_rsx_rechain::Runtime>,
    runtime: Rc<Runtime>,
}

fn bind(
    scope: &ReadScope<'_>,
    root: ModuleRef<Mem::Memory>,
    source: Principal,
) -> Result<(Book, Rc<cdk_rsx_rechain::Runtime>, Rc<Runtime>)> {
    let children = root.children(scope, &Mem::KEY)?;
    let book = children.book.reference(scope)?.ok_or(Error::NotFound)?;
    let history = children.history.reference(scope)?.ok_or(Error::NotFound)?;
    let runtime = children.runtime.reference(scope)?.ok_or(Error::NotFound)?;
    let history = cdk_rsx_rechain::Runtime::bind(scope, history, &history::config(source))?;
    let scheduler = Scheduler::new(Default::default())?;
    let runtime = Runtime::bind(scope, runtime, source, READER_VERSION, scheduler)?;
    Ok((Book::bind(book), history, runtime))
}

fn bind_app(actor: Actor<Mem::Memory>, source: Principal) -> Result<App> {
    let (book, history, runtime) = actor.read(|scope, root| Ok(bind(scope, root, source)))??;
    Ok(App::new(actor, book, history, runtime))
}

fn start(actor: Actor<Mem::Memory>, source: Principal) -> Result<()> {
    let app = bind_app(actor, source)?;
    #[cfg(target_family = "wasm")]
    {
        cdk_rsx_reactor::ic::start(
            app.actor.store().clone(),
            Rc::new(crate::runtime::LocalHistory),
            app.runtime.clone(),
        );
        app.read(|view| {
            cdk_rsx_rechain::ic::start(view.history(), app.runtime.scheduler.clone());
            Ok(())
        })?;
    }
    save(app);
    Ok(())
}

fn source() -> Principal {
    #[cfg(target_family = "wasm")]
    return cdk_rsx::api::canister_self();
    #[cfg(not(target_family = "wasm"))]
    Principal::anonymous()
}

fn install((): ()) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let source = source();
    start(create_actor(&store, source)?, source)
}

fn create_actor(store: &Store, source: Principal) -> Result<Actor<Mem::Memory>> {
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        let children = root.reference().children(scope, &Mem::KEY)?;
        children.book.attach(scope, book::create(scope)?)?;
        let history = cdk_rsx_rechain::memory::new(scope, &history::config(source))
            .expect("create configured history");
        children.history.attach(scope, history)?;
        let runtime = cdk_rsx_reactor::memory::new_runtime(scope, source, READER_VERSION)
            .expect("create configured Reactor runtime");
        children.runtime.attach(scope, runtime)?;
        Ok(root)
    })?;
    Ok(actor)
}

#[cfg(target_family = "wasm")]
fn open(store: &Store) -> Result<Actor<Mem::Memory>> {
    use cdk_rsx_store::{Error as StoreError, ModuleMemory};
    use memory::v2 as Old;
    if store.root_contract()? != <Old::Memory as ModuleMemory>::CONTRACT {
        return Ok(store.open(&Mem::KEY)?);
    }
    let actor = store.open(&Old::KEY)?.upgrade(
        &Old::KEY,
        &Mem::KEY,
        |_, ()| Ok(()),
        |up, old, new| {
            let scope = up.scope();
            let prior = old.book.take(scope)?.ok_or(StoreError::NotInstalled)?;
            new.book.attach(scope, book::upgrade::convert(up, prior)?)?;
            new.runtime.attach(
                scope,
                old.runtime.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.history.attach(
                scope,
                old.history.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            Ok(())
        },
    )?;
    // Reconfigure the same journal before binding its transient runtime.
    // This startup edit preserves the populated genesis, hook identity,
    // hash chain, height, all records and the retained certification state.
    actor.with(|scope, root| {
        let children = root.children(scope, &Mem::KEY)?;
        let journal = children
            .history
            .reference(scope)?
            .ok_or(StoreError::NotInstalled)?;
        Ok(cdk_rsx_rechain::memory::configure(
            scope,
            journal,
            &history::config(source()),
        ))
    })??;
    Ok(actor)
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        start(open(&store)?, source())
    }
    #[cfg(not(target_family = "wasm"))]
    Err(Error::InvalidInput(
        "restore requires a prepared Wasm image",
    ))
}

fn shutdown() -> Result<()> {
    cdk_rsx_rechain::ic::shutdown();
    cdk_rsx_reactor::ic::shutdown()?;
    cdk_rsx::transient::RootKey::with(&APP, |app| app.runtime.scheduler.shutdown())
}

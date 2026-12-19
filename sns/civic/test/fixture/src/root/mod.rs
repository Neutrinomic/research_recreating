//! Attach the counter and bind its service during install and restore.
#[cdk_rsx::root(state = App, init = install, restore = reopen, arguments = u32)]
pub mod memory;

use crate::counter::{self, Counter};
use cdk_rsx_store::{Actor, Error, Result, Store};
use memory::current as Mem;

#[cdk_rsx::service(actor = actor)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    counter: Counter,
}

impl App {
    fn bind(actor: Actor<Mem::Memory>) -> Result<Self> {
        let counter = actor.read(|scope, root| {
            let reference = root
                .children(scope, &Mem::KEY)?
                .counter
                .reference(scope)?
                .ok_or(Error::NotInstalled)?;
            Ok(Counter::bind(reference))
        })?;
        Ok(Self::new(actor, counter))
    }
}

fn install(count: u32) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        root.reference()
            .children(scope, &Mem::KEY)?
            .counter
            .attach(scope, counter::create(scope, count)?)?;
        Ok(root)
    })?;
    save(App::bind(actor)?);
    Ok(())
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        save(App::bind(store.open(&Mem::KEY)?)?);
        Ok(())
    }
    #[cfg(not(target_family = "wasm"))]
    Err(Error::NotInstalled)
}

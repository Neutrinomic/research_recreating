//! Attach the releases and bind its service during install and restore.
#[cdk_rsx::root(state = App, init = install, restore = reopen, arguments = (), previous = [memory::v1::Memory])]
pub mod memory;

use crate::releases::{self, Releases};
use cdk_rsx_store::{Actor, Error, Result, Store};
use memory::current as Mem;

#[cdk_rsx::service(actor = actor)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    releases: Releases,
}

impl App {
    fn bind(actor: Actor<Mem::Memory>) -> Result<Self> {
        let releases = actor.read(|scope, root| {
            let reference = root
                .children(scope, &Mem::KEY)?
                .releases
                .reference(scope)?
                .ok_or(Error::NotInstalled)?;
            Ok(Releases::bind(reference))
        })?;
        Ok(Self::new(actor, releases))
    }
}

fn install(_: ()) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, ())?;
        root.reference()
            .children(scope, &Mem::KEY)?
            .releases
            .attach(scope, releases::create(scope)?)?;
        Ok(root)
    })?;
    save(App::bind(actor)?);
    Ok(())
}

fn open(store: &Store) -> Result<Actor<Mem::Memory>> {
    use cdk_rsx_store::ModuleMemory;
    use memory::v1 as Old;
    if store.root_contract()? != <Old::Memory as ModuleMemory>::CONTRACT {
        return store.open(&Mem::KEY);
    }
    store.open(&Old::KEY)?.upgrade(
        &Old::KEY,
        &Mem::KEY,
        |_, ()| Ok(()),
        |up, old, new| {
            let scope = up.scope();
            let releases = old.releases.take(scope)?.ok_or(Error::NotInstalled)?;
            new.releases
                .attach(scope, releases::convert(up, releases)?)?;
            Ok(())
        },
    )
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        save(App::bind(open(&store)?)?);
        Ok(())
    }
    #[cfg(not(target_family = "wasm"))]
    Err(Error::NotInstalled)
}

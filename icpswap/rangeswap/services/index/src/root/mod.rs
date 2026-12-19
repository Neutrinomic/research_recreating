//! Attach the directory and bind its service during install and restore.
#[cdk_rsx::root(state = App, init = install, restore = reopen, arguments = (), previous = [memory::v1::Memory])]
pub mod memory;

use crate::directory::{self, Directory};
use cdk_rsx_store::{Access, Actor, Error, Result, Scope, Store};
use memory::current as Mem;

#[cdk_rsx::service(actor = actor)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    directory: Directory,
}

impl App {
    fn bind(actor: Actor<Mem::Memory>) -> Result<Self> {
        let directory = actor.read(|scope, root| {
            let reference = root
                .children(scope, &Mem::KEY)?
                .directory
                .reference(scope)?
                .ok_or(Error::NotInstalled)?;
            Ok(Directory::bind(reference))
        })?;
        Ok(Self::new(actor, directory))
    }
}

impl<A: Access> AppView<'_, A> {
    pub(crate) fn policy<T>(&self, f: impl FnOnce(&Mem::Data) -> T) -> Result<T> {
        let root = self.service.actor.root();
        Ok(f(&*root.read(self.access(), &Mem::KEY)?))
    }
}
impl AppView<'_, Scope<'_>> {
    pub(crate) fn edit_policy<T>(&self, f: impl FnOnce(&mut Mem::Data) -> T) -> Result<T> {
        let root = self.service.actor.root();
        Ok(f(&mut *root.write(self.access(), &Mem::KEY)?))
    }
}
fn install(_: ()) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |scope| {
        let root = scope.create(&Mem::KEY, Mem::Data::default())?;
        root.reference()
            .children(scope, &Mem::KEY)?
            .directory
            .attach(scope, directory::create(scope)?)?;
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
        let actor = if store.root_contract()?
            == <memory::v1::Memory as cdk_rsx_store::ModuleMemory>::CONTRACT
        {
            store.open(&memory::v1::KEY)?.upgrade(
                &memory::v1::KEY,
                &Mem::KEY,
                |_, ()| Ok(Mem::Data::default()),
                |upgrade, old, target| {
                    let scope = upgrade.scope();
                    let retained = old.directory.take(scope)?.ok_or(Error::NotInstalled)?;
                    target.directory.attach(scope, retained)?;
                    Ok(())
                },
            )?
        } else {
            store.open(&Mem::KEY)?
        };
        save(App::bind(actor)?);
        Ok(())
    }
    #[cfg(not(target_family = "wasm"))]
    Err(Error::NotInstalled)
}

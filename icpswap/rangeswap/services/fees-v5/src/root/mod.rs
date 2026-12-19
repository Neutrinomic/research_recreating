//! Attach the desk and bind its service during install and restore.
#[cdk_rsx::root(state = App, init = install, restore = reopen, arguments = (), previous = [memory::v1::Memory, memory::v2::Memory])]
pub mod memory;

use crate::desk::{self, Desk};
use crate::journal::{self, Journal};
use cdk_rsx_store::{Actor, Error, Result, Store};
use memory::current as Mem;

#[cdk_rsx::service(actor = actor)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    desk: Desk,
    #[service]
    journal: Journal,
    wake: std::rc::Rc<crate::wake::Clock>,
}

impl App {
    fn bind(actor: Actor<Mem::Memory>) -> Result<Self> {
        let (desk, journal) = actor.read(|scope, root| {
            let children = root.children(scope, &Mem::KEY)?;
            let desk = children.desk.reference(scope)?.ok_or(Error::NotInstalled)?;
            let journal = children
                .journal
                .reference(scope)?
                .ok_or(Error::NotInstalled)?;
            Ok((Desk::bind(desk), Journal::bind(journal)))
        })?;
        Ok(Self::new(actor, desk, journal, Default::default()))
    }
}

pub(crate) fn arm() {
    #[cfg(target_family = "wasm")]
    read(|app| {
        app.service
            .wake
            .schedule(&app.desk().state()?, cdk_rsx::api::time());
        Ok(())
    });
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
            .desk
            .attach(scope, desk::create(scope)?)?;
        root.reference()
            .children(scope, &Mem::KEY)?
            .journal
            .attach(scope, journal::create(scope)?)?;
        Ok(root)
    })?;
    save(App::bind(actor)?);
    arm();
    Ok(())
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        save(App::bind(open(&store)?)?);
        crate::audit(journal::RESTORE, 0);
        arm();
        Ok(())
    }
    #[cfg(not(target_family = "wasm"))]
    Err(Error::NotInstalled)
}

fn open(store: &Store) -> Result<Actor<Mem::Memory>> {
    use cdk_rsx_store::ModuleMemory;
    use memory::{v1 as Old, v2 as WithJournal};
    if store.root_contract()? == <WithJournal::Memory as ModuleMemory>::CONTRACT {
        return store.open(&WithJournal::KEY)?.upgrade(
            &WithJournal::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |migration, old, new| {
                let scope = migration.scope();
                let existing = old.desk.take(scope)?.ok_or(Error::NotInstalled)?;
                new.desk
                    .attach(scope, desk::upgrade::convert(migration, existing)?)?;
                let audit = old.journal.take(scope)?.ok_or(Error::NotInstalled)?;
                new.journal.attach(scope, audit)?;
                Ok(())
            },
        );
    }
    if store.root_contract()? == <Old::Memory as ModuleMemory>::CONTRACT {
        return store.open(&Old::KEY)?.upgrade(
            &Old::KEY,
            &Mem::KEY,
            |_, ()| Ok(()),
            |migration, old, new| {
                let scope = migration.scope();
                let existing = old.desk.take(scope)?.ok_or(Error::NotInstalled)?;
                new.desk
                    .attach(scope, desk::upgrade::convert(migration, existing)?)?;
                new.journal.attach(scope, journal::create(scope)?)?;
                Ok(())
            },
        );
    }
    store.open(&Mem::KEY)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx::Principal;
    use memory::v1 as Old;
    #[test]
    fn old_root_adopts_desk_and_adds_independent_audit() -> Result<()> {
        let store = Store::default();
        let id = |n| Principal::from_slice(&[n, 1]);
        let old = store.install(&Old::KEY, |scope| {
            let root = scope.create(&Old::KEY, ())?;
            let desk = desk::upgrade::old_desk(
                scope,
                desk::State {
                    icp: id(1),
                    ics: id(2),
                    governance: id(3),
                    registry: id(4),
                    ..Default::default()
                },
                |_| desk::Route::default(),
                |_| unreachable!(),
            )?;
            root.reference()
                .children(scope, &Old::KEY)?
                .desk
                .attach(scope, desk)?;
            Ok(root)
        })?;
        drop(old);
        let app = App::bind(open(&store)?)?;
        app.with(|view| {
            let s = view.desk().state()?;
            assert_eq!(s.governance, id(3));
            assert_eq!(s.registry, id(4));
            assert_eq!(view.journal().first()?, (None, false));
            view.journal().push(
                journal::AuditEntry {
                    event: journal::RESTORE,
                    ..Default::default()
                },
                s.registry,
            )
        })?;
        drop(app);
        let restored = App::bind(open(&store)?)?;
        restored.read(|view| {
            assert_eq!(view.journal().first()?, (Some(id(4)), true));
            assert_eq!(view.journal().page(0, 32)?[0].seq, 1);
            Ok(())
        })
    }
}

#[cfg(test)]
mod growth;

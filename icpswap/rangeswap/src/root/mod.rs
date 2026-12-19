//! Both Takt engines, Rechain certification and the Reactor transport
//! share one scheduler. Only typed memory survives a supported restore.
// The SDK generates a constructor argument for each mounted service.
#![allow(clippy::too_many_arguments)]
#[cdk_rsx::root(
    state = App, init = install, restore = reopen, shutdown = shutdown,
    error = cdk_rsx_takt::Error, arguments = (), previous = [memory::v2::Memory]
)]
pub mod memory;

use crate::{
    activity, book, recovery,
    workflows::{Services, Ticket, payment, swap},
};
use cdk_rsx::Principal;
use cdk_rsx_reactor::{Reactor, Runtime, scheduler::Scheduler};
use cdk_rsx_store::{Actor, Error as StoreError, Store};
use cdk_rsx_takt::{Result, Settings, memory::v1::RuntimeMemory};
use memory::current as Mem;
use std::rc::Rc;

#[cdk_rsx::service(actor = actor, error = cdk_rsx_takt::Error)]
pub(crate) struct App {
    actor: Actor<Mem::Memory>,
    #[service]
    recovery: Rc<recovery::Recovery>,
    #[service]
    book: Rc<book::Book>,
    #[service]
    activity: Rc<activity::Activity>,
    #[service]
    history: Rc<cdk_rsx_rechain::Runtime>,
    #[service]
    reactor: Rc<Reactor>,
    #[service]
    swaps: Rc<swap::generated::Engine>,
    #[service]
    payments: Rc<payment::generated::Engine>,
    jobs: Rc<Services>,
}

pub(crate) fn source() -> Principal {
    #[cfg(target_family = "wasm")]
    return cdk_rsx::api::canister_self();
    #[cfg(not(target_family = "wasm"))]
    Principal::anonymous()
}

fn bind(actor: Actor<Mem::Memory>, converted: bool) -> Result<()> {
    let (recovery, book, activity, history, runtime, reactor, takt, swaps, payments) =
        actor.read(|scope, root| {
            let c = root.children(scope, &Mem::KEY)?;
            Ok((
                c.recovery
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                c.book.reference(scope)?.ok_or(StoreError::NotInstalled)?,
                c.activity
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                c.history
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                c.runtime
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                c.reactor
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
                c.takt.reference(scope)?.ok_or(StoreError::NotInstalled)?,
                c.swaps.reference(scope)?.ok_or(StoreError::NotInstalled)?,
                c.payments
                    .reference(scope)?
                    .ok_or(StoreError::NotInstalled)?,
            ))
        })?;
    let scheduler = Scheduler::new(Default::default())?;
    let reactor = actor.store().read(|s| {
        let rt = Runtime::bind(s, runtime, source(), 1, scheduler.clone());
        Ok(rt.and_then(|rt| Reactor::bind(s, reactor, Default::default(), rt)))
    })??;
    let history = actor.store().read(|s| {
        Ok(cdk_rsx_rechain::Runtime::bind(
            s,
            history,
            &book::config(source()),
        ))
    })??;
    let recovery = Rc::new(recovery::Recovery::bind(recovery));
    let book = Rc::new(book::Book::bind(
        book,
        Default::default(),
        Default::default(),
        Default::default(),
    ));
    if converted {
        // A Store converter cannot inspect another owner. Bind the Rechain
        // checkpoint in the same synchronous restore, before starting any
        // drivers. A later KEEP of this root preserves the original boundary.
        actor.with(|scope, _| {
            let tip = history
                .view(scope)
                .stats(0)
                .map_err(|_| StoreError::WrongContract)?
                .ok_or(StoreError::NotInstalled)?;
            book::upgrade::seal_cut(book.view(scope), tip)
        })?;
    }
    let activity = Rc::new(activity::Activity::bind(activity));
    // Payment admission can be gated on the engine count alone.
    const SWAP_TASKS: u32 = 128;
    const ALL_TASKS: u32 = 576;
    const _: () = assert!(SWAP_TASKS + book::MAX_PAYMENT_TASKS <= ALL_TASKS);
    let runtime = cdk_rsx_takt::Runtime::bind(
        takt,
        cdk_rsx_takt::RuntimeSettings {
            max_pending: ALL_TASKS,
            ..Default::default()
        },
        scheduler.clone(),
    )?;
    let settings = Settings {
        max_pending: SWAP_TASKS,
        max_nodes: 2,
        max_results: 128,
        ..Default::default()
    };
    let swaps = Rc::new(swap::generated::Engine::bind(
        swaps,
        1,
        swap::generated::settings(settings),
        runtime.clone(),
    )?);
    let payments = Rc::new(payment::generated::Engine::bind(
        payments,
        2,
        payment::generated::settings(Settings {
            max_pending: book::MAX_PAYMENT_TASKS,
            max_results: book::MAX_PAYMENT_TASKS,
            ..settings
        }),
        runtime,
    )?);
    let jobs = Rc::new(Services {
        book: book.clone(),
        history: history.clone(),
        activity: activity.clone(),
        payments: payments.clone(),
    });
    cdk_rsx_takt::driver::attach(
        actor.store().clone(),
        swaps.clone(),
        swap::Factory(jobs.clone()),
        reactor.clone(),
        |_| 1,
    )?;
    cdk_rsx_takt::driver::attach(
        actor.store().clone(),
        payments.clone(),
        payment::Factory(jobs.clone()),
        reactor.clone(),
        |_| 1,
    )?;
    crate::order_timer::attach(&scheduler, &jobs);
    crate::payout_timer::attach(&scheduler, &jobs);
    #[cfg(target_family = "wasm")]
    cdk_rsx_reactor::ic::start(
        actor.store().clone(),
        Rc::new(activity::Host::new(activity.clone(), reactor.clone())),
        reactor.runtime_handle(),
    );
    let app = App::new(
        actor, recovery, book, activity, history, reactor, swaps, payments, jobs,
    );
    #[cfg(target_family = "wasm")]
    app.read(|a| {
        cdk_rsx_rechain::ic::start(a.history(), scheduler);
        Ok(())
    })?;
    save(app);
    Ok(())
}

fn install((): ()) -> Result<()> {
    #[cfg(target_family = "wasm")]
    let store = Store::initialize()?;
    #[cfg(not(target_family = "wasm"))]
    let store = Store::default();
    let actor = store.install(&Mem::KEY, |s| {
        let root = s.create(&Mem::KEY, ())?;
        let c = root.reference().children(s, &Mem::KEY)?;
        c.recovery.attach(s, recovery::create(s)?)?;
        c.book.attach(s, book::create(s)?)?;
        c.activity.attach(s, activity::create(s)?)?;
        c.history.attach(
            s,
            cdk_rsx_rechain::memory::new(s, &book::config(source())).expect("pool history"),
        )?;
        c.runtime.attach(
            s,
            cdk_rsx_reactor::memory::new_runtime(s, source(), 1).expect("Reactor runtime"),
        )?;
        c.reactor.attach(
            s,
            cdk_rsx_reactor::memory::new(s, Default::default()).expect("Reactor state"),
        )?;
        c.takt.attach(s, RuntimeMemory::create(s)?)?;
        c.swaps.attach(s, swap::memory::v1::Memory::create(s)?)?;
        c.payments
            .attach(s, payment::memory::v1::Memory::create(s)?)?;
        Ok(root)
    })?;
    bind(actor, false)
}

fn open(store: &Store) -> cdk_rsx_store::Result<(Actor<Mem::Memory>, bool)> {
    use cdk_rsx_store::ModuleMemory;
    use memory::v2 as Old;
    if store.root_contract()? != <Old::Memory as ModuleMemory>::CONTRACT {
        return Ok((store.open(&Mem::KEY)?, false));
    }
    let actor = store.open(&Old::KEY)?.upgrade(
        &Old::KEY,
        &Mem::KEY,
        |_, ()| Ok(()),
        |up, old, new| {
            let scope = up.scope();
            let prior = old.book.take(scope)?.ok_or(StoreError::NotInstalled)?;
            new.book.attach(scope, book::upgrade::convert(up, prior)?)?;
            new.recovery.attach(
                scope,
                old.recovery.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.activity.attach(
                scope,
                old.activity.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.history.attach(
                scope,
                old.history.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.runtime.attach(
                scope,
                old.runtime.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.reactor.attach(
                scope,
                old.reactor.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.takt.attach(
                scope,
                old.takt.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.swaps.attach(
                scope,
                old.swaps.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            new.payments.attach(
                scope,
                old.payments.take(scope)?.ok_or(StoreError::NotInstalled)?,
            )?;
            Ok(())
        },
    )?;
    Ok((actor, true))
}

fn reopen() -> Result<()> {
    #[cfg(target_family = "wasm")]
    {
        // SAFETY: the generated startup hook has admitted the retained catalog.
        let store = unsafe { Store::reopen()? };
        let (actor, converted) = open(&store)?;
        // Keep the chain, genesis and record contract. Reapply the same
        // retention limits before binding without appending a record.
        actor.with(|scope, root| {
            let history = root
                .children(scope, &Mem::KEY)?
                .history
                .reference(scope)?
                .ok_or(StoreError::NotInstalled)?;
            Ok(cdk_rsx_rechain::memory::configure(
                scope,
                history,
                &book::config(source()),
            ))
        })??;
        bind(actor, converted)
    }
    #[cfg(not(target_family = "wasm"))]
    Err(StoreError::NotInstalled.into())
}
fn shutdown() -> Result<()> {
    cdk_rsx_rechain::ic::shutdown();
    cdk_rsx_reactor::ic::shutdown()?;
    with(|app| {
        app.reactor().assert_drained()?;
        // Shutdown must not allow an open market through a KEEP handoff.
        assert!(
            app.book().epoch()? == 0 || app.book().config()?.2 != 0,
            "business fence required"
        );
        let runtime = app.service.swaps.runtime_handle();
        runtime.view(app.access).shutdown()?;
        runtime.scheduler().shutdown()
    });
    Ok(())
}

pub(crate) fn submit(owner: Principal, terms: book::Terms, now: u64) -> u8 {
    with(|app| {
        let slot = match app.book().check(
            owner,
            terms,
            now,
            app.history().stats(0)?.expect("history").next_index,
        )? {
            Ok(slot) => slot,
            Err(code) => return Ok(code),
        };
        if cdk_rsx::dispatch::is_paused() {
            return Ok(book::POLICY);
        }
        let services = &app.service.jobs;
        // A zero-step start queues the workflow. A later recording error must
        // trap this whole turn, including admission to the Takt engine.
        let execution = if terms.funded() {
            let graph =
                swap::generated::Workflow::new(swap::operations::Operations(services, app.access));
            let input = swap::memory::current::Progress::Leg(Ticket { slot, leg: 0 });
            let Ok(id) = app.swaps().send(&graph, input, now, 0)? else {
                return Ok(book::BUSY);
            };
            id
        } else {
            0
        };
        let code = app.book().record(
            app.history(),
            book::Action::Admit {
                owner,
                terms,
                now,
                execution,
            },
        )?;
        if terms.funded() {
            assert_eq!(code, book::OK, "atomic admission")
        } else if code == book::OK {
            services.after_decision(app.access, slot, now)?
        }
        Ok(code)
    })
}
pub(crate) fn resume(owner: Principal, id: u64, now: u64, confirmed: [u8; 3]) -> bool {
    with(|app| {
        if cdk_rsx::dispatch::is_paused() {
            return Ok(false);
        }
        let Some(slot) = app.book().lookup(owner, id)? else {
            return Ok(false);
        };
        app.service.jobs.schedule(app.access, slot, now, confirmed)
    })
}
pub(crate) fn resume_renewal_slot(owner: Principal, zero: bool, id: u64, now: u64) -> bool {
    with(|app| {
        if cdk_rsx::dispatch::is_paused() {
            return Ok(false);
        }
        let Some(slot) = app.book().renewal_lookup(owner, zero, id)? else {
            return Ok(false);
        };
        app.service.jobs.schedule(app.access, slot, now, [0; 3])
    })
}

pub(crate) fn driver_counts() -> (u32, u32, u32) {
    read(|a| {
        let r = a.service.swaps.runtime_handle();
        let stats = r.view(a.access).stats()?;
        Ok((stats.pending, stats.logical_calls, stats.physical_calls))
    })
}

pub(crate) fn drive_page(after: u32, limit: u8, now: u64) -> (u32, u8) {
    if cdk_rsx::dispatch::is_paused() {
        return (0, 0);
    }
    with(|app| {
        let mut next = 0;
        let mut started = 0;
        for slot in app.book().pending_slots(after, limit)? {
            next = slot + 1;
            if app.service.jobs.schedule(app.access, slot, now, [0; 3])? {
                started += 1;
            }
        }
        Ok((next, started))
    })
}
pub(crate) fn position_change(action: book::Action, now: u64) -> u8 {
    with(|app| {
        let slot = app.book().count()?;
        let code = app.book().record(app.history(), action)?;
        if code == book::OK && app.book().count()? > slot {
            app.service.jobs.schedule(app.access, slot, now, [0; 3])?;
        }
        Ok(code)
    })
}

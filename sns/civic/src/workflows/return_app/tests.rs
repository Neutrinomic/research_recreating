//! Drive the generated graph against the real Store and Rechain. Substitute
//! deterministic management observations only at remote handler boundaries.
use super::*;
use crate::{
    types::{Network, UNIT},
    upgrades::custody_ic::Info,
};
use cdk_rsx_takt::{HandlerTicket, Reply, Run};

const NOW: u64 = 600_000_000_000;
const SECURED: u64 = 10;

fn id(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn origin() -> AppOrigin {
    AppOrigin {
        app: id(6),
        wasm_hash: vec![7; 32],
        controllers: vec![id(8), id(9)],
    }
}

fn evidence(returned: bool) -> Info {
    let o = origin();
    let controllers = if returned { o.controllers } else { vec![id(2)] };
    Info {
        last_controllers: Some(controllers.clone()),
        controllers,
        wasm_hash: o.wasm_hash,
        changes: SECURED + u64::from(returned),
        last_origin: if returned { id(2) } else { id(8) },
    }
}

fn open() -> u64 {
    let o = origin();
    let c = Network::from(crate::types::Config {
        governance: id(1),
        root: id(2),
        swap: id(3),
        token: id(4),
        icp: id(5),
        apps: vec![o.app],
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
    });
    root::reset_for_custody(c.clone(), vec![o.clone()]);
    let execution = custody::seed_return(&c, &o, SECURED - 1, NOW).unwrap();
    assert_eq!(history(), 4);
    execution
}

fn history() -> u64 {
    root::read(|app| Ok(app.history().stats(5)?.unwrap().next_index))
}

fn run() -> Option<HandlerTicket> {
    run_at(NOW)
}

fn run_at(now: u64) -> Option<HandlerTicket> {
    for _ in 0..16 {
        let turn = root::with(|app| {
            let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
            app.returns().run_one(&workflow, now)
        });
        match turn {
            Run::Idle => return None,
            Run::Progress => (),
            Run::Handler(ticket) => return Some(ticket),
            Run::Call(_) => panic!("unexpected raw call"),
        }
    }
    panic!("expected return workflow to yield")
}

fn reply(name: &str, result: Reply<Progress, u32>) {
    let ticket = run().unwrap();
    assert_eq!(generated::NODES[ticket.node as usize].name, name);
    assert_eq!(ticket.context.attempt, 1);
    root::with(|app| {
        assert!(app.returns().handler_reply(&ticket, result, NOW)?);
        assert!(app.returns().handler_exit(&ticket)?);
        Ok(())
    });
}

fn inspect(returned: bool) {
    let o = origin();
    let decision = rules::observe(o.app, id(2), &o, SECURED, &evidence(returned)).unwrap();
    reply("Inspect", Reply::Ok(Progress::Decision(decision)));
}

fn finished(execution: u64) {
    assert!(run().is_none());
    assert_eq!(history(), 5);
    assert!(pending(execution, NOW).is_none());
    root::read(|app| {
        assert_eq!(app.returns().pending()?, 0);
        assert!(
            app.upgrades()
                .select(|d| custody::held(d, origin().app, execution))?
                .is_err()
        );
        Ok(())
    });
}

#[test]
fn lost_settings_reply_credits_one_verified_return_and_rejects_competing_resolvers() {
    let execution = open();
    inspect(false);
    reply("Restore", Reply::Unknown);
    assert!(run().is_none());
    let (key, Progress::Permit(p)) = pending(execution, NOW).unwrap() else {
        panic!("missing permit")
    };
    assert_eq!(p.app, origin().app);
    assert_eq!(p.secured_at, SECURED);
    assert!(root::with(|app| app.returns().retry_execution(execution, NOW)).is_err());
    let mut stale = evidence(true);
    stale.changes += 1;
    assert!(resolve(key, origin(), SECURED, &stale, NOW).is_err());
    let mut redirected = origin();
    redirected.controllers = vec![id(7)];
    let mut fake = evidence(true);
    fake.controllers = redirected.controllers.clone();
    fake.last_controllers = Some(fake.controllers.clone());
    assert!(resolve(key, redirected, SECURED, &fake, NOW).is_err());
    assert_eq!(history(), 4);
    assert_eq!(pending(execution, NOW).unwrap().0, key);

    resolve(key, origin(), SECURED, &evidence(true), NOW).unwrap();
    assert!(resolve(key, origin(), SECURED, &evidence(false), NOW).is_err());
    finished(execution);
    assert!(resolve(key, origin(), SECURED, &evidence(true), NOW).is_err());
    assert_eq!(history(), 5);
}

#[test]
fn unchanged_preimage_requires_new_inspections_and_rejects_late_replies() {
    let execution = open();
    reply("Inspect", Reply::Unknown);
    assert!(run().is_none());
    let (initial, _) = pending(execution, NOW).unwrap();
    resolve(initial, origin(), SECURED, &evidence(false), NOW).unwrap();
    inspect(false);
    reply("Restore", Reply::Unknown);
    assert!(run().is_none());
    let (old, _) = pending(execution, NOW).unwrap();
    resolve(old, origin(), SECURED, &evidence(false), NOW).unwrap();
    inspect(false);
    reply("Restore", Reply::Unknown);
    assert!(run().is_none());
    let (new, _) = pending(execution, NOW).unwrap();
    assert_ne!(old, new);
    assert!(resolve(old, origin(), SECURED, &evidence(true), NOW).is_err());
    assert_eq!(pending(execution, NOW).unwrap().0, new);
    resolve(new, origin(), SECURED, &evidence(false), NOW).unwrap();
    // An earlier remote request completes before the next inspection.
    // The verified return takes the direct path without another settings call.
    inspect(true);
    finished(execution);
}

#[test]
fn only_exact_adjacent_controller_records_can_advance_a_return() {
    let o = origin();
    for returned in [false, true] {
        let classify = |info: &Info| rules::observe(o.app, id(2), &o, SECURED, info);
        let image = evidence(returned);
        let decision = classify(&image).unwrap();
        assert_eq!(rules::permitted(&decision).is_some(), !returned);
        assert_eq!(rules::confirmed(&decision).is_some(), returned);
        assert!(rules::recheck(&decision).is_none());
        assert!(rules::observe(id(1), id(2), &o, SECURED, &image).is_none());
        assert!(rules::observe(o.app, id(2), &o, u64::MAX, &image).is_none());
        for mutation in 0..7 {
            let mut bad = evidence(returned);
            match mutation {
                0 => bad.wasm_hash[0] ^= 1,
                1 => bad.changes += 1,
                2 => bad.changes -= 1,
                3 => bad.last_controllers = None,
                4 => bad.last_origin = id(7),
                5 => bad.last_controllers = Some(vec![id(7)]),
                _ => {
                    bad.controllers.push(id(7));
                    bad.last_controllers = Some(bad.controllers.clone());
                }
            }
            assert!(
                classify(&bad).is_none(),
                "returned={returned} mutation={mutation}"
            );
        }
    }
}

#[test]
fn completion_payload_always_fits_the_installed_engine_limits() {
    let settings = cdk_rsx_takt::Settings::default();
    assert!(size_of::<Progress>() <= settings.max_data_bytes as usize);
    assert!(size_of::<Mem::Error>() <= settings.max_error_bytes as usize);
}

#[test]
fn a_physical_callback_after_timeout_cannot_reopen_a_completed_visit() {
    let execution = open();
    inspect(false);
    let late = run().unwrap();
    assert_eq!(generated::NODES[late.node as usize].name, "Restore");
    let later = NOW + 121_000_000_000;
    assert!(run_at(later).is_none());
    let (key, _) = pending(execution, later).unwrap();
    assert_eq!(key, late.context.key);
    assert_eq!(root::read(|app| app.returns().physical_calls()), 1);
    resolve(key, origin(), SECURED, &evidence(true), later).unwrap();
    assert!(run_at(later).is_none());
    assert_eq!(history(), 5);
    root::with(|app| {
        let engine = app.returns();
        assert!(!engine.handler_reply(&late, Reply::Unknown, later)?);
        assert!(engine.handler_exit(&late)?);
        assert_eq!(engine.physical_calls()?, 0);
        assert_eq!(engine.pending()?, 0);
        Ok(())
    });
    assert!(run_at(later).is_none());
    assert_eq!(history(), 5);
}

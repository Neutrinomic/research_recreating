//! Exercise the real compiled Takt graph with deterministic management
//! replies at the transport boundary. All other state is native RSX storage.
use super::*;
use crate::{
    types::UNIT,
    upgrades::{self, bundle},
};
use cdk_rsx::Principal;
use cdk_rsx_takt::{HandlerTicket, Reply, Run};
use sha2::{Digest, Sha256};

const IMAGE: &[u8] = b"\0asm\x01\0\0\0";
const ARGS: &[u8] = b"private fixture argument";
const DECIDED: u64 = 10;
const NS: u64 = 1_000_000_000;
const AT: u64 = (DECIDED + DAY) * NS;
const EXPIRY: u64 = (DECIDED + 8 * DAY) * NS;

fn setup() -> Network {
    let principal = |n| Principal::from_slice(&[n, 1]);
    let c = Network::from(crate::types::Config {
        governance: principal(1),
        root: principal(2),
        swap: principal(3),
        token: principal(4),
        icp: principal(5),
        apps: vec![principal(6), principal(7)],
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
    root::reset_for_role(c.clone(), c.root);
    c
}

fn spec(c: &Network) -> Upgrade {
    Upgrade {
        app: c.apps[0],
        old_hash: vec![1; 32],
        new_hash: Sha256::digest(IMAGE).to_vec(),
        args_hash: Sha256::digest(ARGS).to_vec(),
    }
}

fn open(c: &Network, id: u64, spec: Upgrade, at: u64) -> Result<u64, String> {
    admit(
        c.clone(),
        c.governance,
        (id, spec, DECIDED),
        ByteBuf::from(IMAGE.to_vec()),
        ByteBuf::from(ARGS.to_vec()),
        at,
    )
}

fn next(at: u64) -> Option<HandlerTicket> {
    for _ in 0..24 {
        let run = root::with(|app| {
            let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
            app.installations().run_one(&workflow, at)
        });
        match run {
            Run::Idle => return None,
            Run::Handler(ticket) => return Some(ticket),
            Run::Progress => (),
            Run::Call(_) => panic!("upgrades only use owned handlers"),
        }
    }
    panic!("upgrade did not stop in 24 Takt turns")
}

fn handler(name: &str, at: u64) -> HandlerTicket {
    let ticket = next(at).expect("expected remote handler");
    assert_eq!(generated::NODES[ticket.node as usize].name, name);
    assert_eq!(ticket.context.attempt, 1);
    ticket
}

fn deliver(ticket: &HandlerTicket, reply: Reply<Progress, u32>, at: u64) {
    root::with(|app| {
        let engine = app.installations();
        assert!(engine.handler_reply(ticket, reply, at)?);
        assert!(engine.handler_exit(ticket)?);
        Ok(())
    });
}

fn reply(name: &str, output: Progress) {
    let t = handler(name, AT);
    deliver(&t, Reply::Ok(output), AT)
}

fn ready(id: u64, drained: bool) {
    reply(
        "Inspect",
        Progress::Inspected(stage::Inspected {
            id,
            predecessor: true,
        }),
    );
    let pause = stage::Paused {
        id,
        paused: true,
        drained,
    };
    reply("PauseApp", Progress::Paused(pause));
    reply(
        "Recheck",
        Progress::Ready(stage::Ready {
            pause,
            predecessor: true,
        }),
    );
}

fn records() -> u64 {
    root::read(|app| Ok(app.history().stats(5)?.unwrap().next_index))
}

fn closed(id: u64, expected: &str) {
    assert!(next(EXPIRY).is_none());
    assert_eq!(lookup(id).unwrap().status, expected);
    root::read(|app| {
        let job = app.upgrades().select(|data| {
            let current = job(data, id).unwrap();
            assert!(upgrades::held(data, id, current.execution).is_err());
            assert!(bundle(data, id).is_err());
            current
        })?;
        assert_eq!(job.status, expected);
        Ok(())
    });
}

#[test]
fn no_work_or_audit_side_effects_for_invalid_mandates() {
    let c = setup();
    let original = spec(&c);
    assert!(
        admit(
            c.clone(),
            c.swap,
            (1, original.clone(), DECIDED),
            ByteBuf::from(IMAGE.to_vec()),
            ByteBuf::from(ARGS.to_vec()),
            AT
        )
        .is_err()
    );
    for at in [0, AT - 1, EXPIRY] {
        assert!(open(&c, 1, original.clone(), at).is_err());
    }
    for invalid in [
        Upgrade {
            app: c.token,
            ..original.clone()
        },
        Upgrade {
            old_hash: original.new_hash.clone(),
            ..original.clone()
        },
        Upgrade {
            old_hash: vec![0; 31],
            ..original.clone()
        },
        Upgrade {
            new_hash: vec![0; 32],
            ..original.clone()
        },
        Upgrade {
            args_hash: vec![1; 32],
            ..original.clone()
        },
    ] {
        assert!(open(&c, 1, invalid, AT).is_err());
    }
    assert!(lookup(1).is_none());
    assert_eq!(records(), 0);
    assert!(next(AT).is_none());
}

#[test]
fn admission_and_preflight_expiry_release_only_their_own_lock() {
    let c = setup();
    let original = spec(&c);
    let execution = open(&c, 1, original.clone(), AT).unwrap();
    assert_eq!(open(&c, 1, original.clone(), AT), Ok(execution));
    assert!(
        open(
            &c,
            1,
            Upgrade {
                old_hash: vec![9; 32],
                ..original.clone()
            },
            AT
        )
        .is_err()
    );
    assert!(open(&c, 2, original.clone(), AT).is_err());
    assert_eq!(records(), 1);
    let inspection = handler("Inspect", AT);
    deliver(
        &inspection,
        Reply::Ok(Progress::Inspected(stage::Inspected {
            id: 1,
            predecessor: true,
        })),
        AT,
    );
    closed(1, "Expired");
    assert_eq!(records(), 2);
}

#[test]
fn stale_observation_finishes_before_the_app_is_paused() {
    let c = setup();
    open(&c, 1, spec(&c), AT).unwrap();
    reply(
        "Inspect",
        Progress::Inspected(stage::Inspected {
            id: 1,
            predecessor: false,
        }),
    );
    assert!(next(AT).is_none());
    closed(1, "Stale");
    assert_eq!(records(), 2);
}

#[test]
fn busy_app_resumes_without_installing() {
    let c = setup();
    open(&c, 1, spec(&c), AT).unwrap();
    ready(1, false);
    let resume = handler("Resume", AT);
    assert_eq!(lookup(1).unwrap().status, "Resuming");
    assert!(open(&c, 2, spec(&c), AT).is_err());
    deliver(
        &resume,
        Reply::Ok(Progress::Resumed(stage::Resumed {
            id: 1,
            reason: stage::Reason::Rejected,
        })),
        AT,
    );
    closed(1, "Rejected");
    assert_eq!(records(), 4);
}

#[test]
fn uncertain_install_cannot_retry_or_unlock_on_an_old_hash() {
    let c = setup();
    let execution = open(&c, 1, spec(&c), AT).unwrap();
    ready(1, true);
    let install = handler("Install", AT);
    let saved = lookup(1).unwrap();
    assert_eq!(saved.status, "Sent");
    assert_eq!(records(), 3);
    deliver(&install, Reply::Unknown, AT);
    assert!(next(AT).is_none());
    let (key, progress) = blocked(execution, AT).expect("blocked install");
    assert!(matches!(progress, Progress::Sent(stage::Sent { id: 1 })));
    for image in [Image::Old, Image::Different] {
        assert!(installed(1, image).is_err());
    }
    assert!(root::with(|app| app.installations().retry_execution(execution, AT)).is_err());
    assert_eq!(open(&c, 1, spec(&c), AT), Ok(execution));
    assert!(open(&c, 2, spec(&c), AT).is_err());
    assert!(next(EXPIRY).is_none());
    assert_eq!(records(), 3);

    let proof = installed(1, Image::New).unwrap();
    assert!(
        resolve(
            &saved,
            Key {
                visit: key.visit + 1,
                ..key
            },
            proof,
            EXPIRY
        )
        .is_err()
    );
    resolve(&saved, key, proof, EXPIRY).unwrap();
    assert!(resolve(&saved, key, proof, EXPIRY).is_err());
    closed(1, "Done");
    assert_eq!(records(), 4);
    assert!(resolve(&saved, key, proof, EXPIRY).is_err());
    assert_eq!(records(), 4);
}

#[test]
fn blocked_pause_is_denied_even_if_the_pause_arrived() {
    for paused in [false, true] {
        let c = setup();
        let execution = open(&c, 1, spec(&c), AT).unwrap();
        reply(
            "Inspect",
            Progress::Inspected(stage::Inspected {
                id: 1,
                predecessor: true,
            }),
        );
        let t = handler("PauseApp", AT);
        deliver(&t, Reply::Unknown, AT);
        assert!(next(AT).is_none());
        let saved = lookup(1).unwrap();
        let (key, progress) = blocked(execution, AT).unwrap();
        assert!(matches!(progress, Progress::Checked(_)));
        let observed = observed_pause(1, paused);
        resolve(&saved, key, observed, AT).unwrap();
        assert!(resolve(&saved, key, observed, AT).is_err());
        let Progress::Paused(pause) = observed else {
            unreachable!()
        };
        assert!(!pause.drained);
        reply(
            "Recheck",
            Progress::Ready(stage::Ready {
                pause,
                predecessor: false,
            }),
        );
        let t = handler("Resume", AT);
        assert_eq!(lookup(1).unwrap().status, "Resuming");
        deliver(&t, Reply::Unknown, AT);
        assert!(next(AT).is_none());
        let (key, progress) = blocked(execution, AT).unwrap();
        let Progress::Rejected(input) = progress else {
            panic!("denied stage required")
        };
        assert_eq!(input.paused, paused);
        assert!(open(&c, 2, spec(&c), AT).is_err());
        let held = lookup(1).unwrap();
        let proof = Progress::Resumed(stage::Resumed {
            id: 1,
            reason: input.reason,
        });
        resolve(&held, key, proof, AT).unwrap();
        closed(1, "Rejected");
        assert_eq!(records(), 4);
        assert!(open(&c, 2, spec(&c), AT).is_ok());
        assert!(resolve(&held, key, proof, AT).is_err());
        assert_eq!(lookup(2).unwrap().status, "Checking");
        reply(
            "Inspect",
            Progress::Inspected(stage::Inspected {
                id: 2,
                predecessor: false,
            }),
        );
        assert!(next(AT).is_none());
        closed(2, "Stale");
    }
}

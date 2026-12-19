use super::*;
use crate::{audit::Record, upgrades};

fn id(n: u8) -> Principal {
    Principal::from_slice(&[0, 0, 0, 0, 0, 0, 0, n, 1, 1])
}
fn origin(n: u8) -> AppOrigin {
    AppOrigin {
        app: id(n),
        wasm_hash: vec![n; 32],
        controllers: vec![id(n + 20), id(n + 30)],
    }
}
fn fixture() -> Data {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    Data {
        custody_origins: rows::pack(&vec![origin(1), origin(2)]),
        ..Default::default()
    }
}
fn baseline(n: u8) -> Evidence {
    Evidence {
        controllers: origin(n).controllers,
        wasm_hash: origin(n).wasm_hash,
        changes: u64::from(n),
        last_origin: id(n + 20),
        last_controllers: None,
    }
}
fn sole(n: u8) -> Evidence {
    Evidence {
        controllers: vec![id(9)],
        changes: u64::from(n) + 1,
        last_controllers: Some(vec![id(9)]),
        ..baseline(n)
    }
}
fn prepare(n: u8) -> Change {
    Change::Prepare {
        app: id(n),
        caller: id(n + 30),
        evidence: baseline(n),
        now: 1,
        closes: 10,
    }
}
fn confirm(n: u8) -> Change {
    Change::Secure {
        app: id(n),
        root: id(9),
        evidence: sole(n),
        now: 2,
        closes: 10,
    }
}
fn start(n: u8, execution: u64) -> Change {
    Change::Start {
        app: id(n),
        root: id(9),
        evidence: sole(n),
        execution,
    }
}
fn complete(n: u8, execution: u64) -> Change {
    Change::Finish {
        app: id(n),
        execution,
    }
}
fn apply_change(d: &mut Data, c: Change) -> (u8, u64, i32) {
    let a = Command::Custody(c);
    let p = upgrades::decide(d, &a).expect("authorized custody transition");
    upgrades::apply(d, p);
    a.metadata()
}
fn deny(d: &Data, c: Change) {
    assert!(upgrades::decide(d, &Command::Custody(c)).is_err());
}
#[test]
fn no_open_with_partial_registration_wrong_owner_hash_or_controller_change() {
    let mut d = fixture();
    assert!(!ready(&d));
    deny(&d, confirm(1));
    for n in 0..5 {
        let mut c = prepare(1);
        let Change::Prepare {
            ref mut caller,
            ref mut evidence,
            ref mut now,
            ..
        } = c
        else {
            unreachable!()
        };
        match n {
            0 => *caller = id(80),
            1 => evidence.controllers.pop().map(|_| ()).unwrap(),
            2 => evidence.wasm_hash[0] ^= 1,
            3 => evidence.changes = u64::MAX - 1,
            _ => *now = 10,
        }
        deny(&d, c);
    }
    assert!(d.custody.is_empty());
    assert_eq!(apply_change(&mut d, prepare(1)), (8, 1, 0));
    deny(&d, prepare(1));
    for n in 0..7 {
        let mut c = confirm(1);
        let Change::Secure {
            ref mut evidence,
            ref mut now,
            ..
        } = c
        else {
            unreachable!()
        };
        match n {
            0 => evidence.controllers.push(id(99)),
            1 => evidence.wasm_hash[0] ^= 1,
            2 => evidence.changes += 1,
            3 => evidence.last_controllers = None,
            4 => evidence.last_origin = id(8),
            5 => evidence.last_controllers = Some(vec![id(2)]),
            _ => *now = 10,
        }
        deny(&d, c);
    }
    assert_eq!(apply_change(&mut d, confirm(1)), (9, 1, 0));
    assert!(!ready(&d));
    deny(&d, Change::Decision { aborted: false });
    apply_change(&mut d, prepare(2));
    assert!(!ready(&d));
    apply_change(&mut d, confirm(2));
    assert!(ready(&d));
    deny(&d, start(1, 1));
    assert_eq!(
        apply_change(&mut d, Change::Decision { aborted: false }),
        (11, 0, 0)
    );
    deny(&d, Change::Decision { aborted: true });
    deny(&d, start(1, 1));
    assert!(eligible(&d, id(1)));
    assert!(eligible(&d, id(2)));
    assert!(!eligible(&d, id(3)));
}

#[test]
fn return_exact_originals_once_per_target_and_keep_independent_holds() {
    let mut d = fixture();
    for n in 1..=2 {
        apply_change(&mut d, prepare(n));
        apply_change(&mut d, confirm(n));
    }
    assert_eq!(
        apply_change(&mut d, Change::Decision { aborted: true }),
        (10, 0, 0)
    );
    assert!(!ready(&d));
    deny(&d, Change::Decision { aborted: false });
    assert!(!eligible(&d, id(1)));
    assert_eq!(apply_change(&mut d, start(1, 0)), (14, 1, 1));
    deny(&d, start(1, 0));
    deny(&d, start(1, 9));
    deny(&d, complete(1, 9));
    deny(&d, complete(2, 0));
    assert_eq!(held(&d, id(1), 0).unwrap(), (origin(1), 2));
    assert_eq!(apply_change(&mut d, start(2, 1)), (14, 2, 1));
    assert_eq!(held(&d, id(2), 1).unwrap(), (origin(2), 3));
    assert_eq!(apply_change(&mut d, complete(2, 1)), (15, 2, -1));
    assert!(held(&d, id(2), 1).is_err());
    assert!(held(&d, id(1), 0).is_ok());
    assert_eq!(apply_change(&mut d, complete(1, 0)), (15, 1, -1));
    deny(&d, complete(1, 0));
    deny(&d, start(1, 2));
    assert!(!eligible(&d, id(1)));
}

#[test]
fn expiry_can_precede_transfer_and_cannot_reopen_after_late_handoff() {
    let mut d = fixture();
    apply_change(&mut d, prepare(1));
    apply_change(&mut d, Change::Decision { aborted: true });
    deny(&d, prepare(2));
    deny(&d, confirm(1));
    let unchanged = || Change::Inspect {
        app: id(1),
        root: id(9),
        evidence: baseline(1),
        unchanged: true,
    };
    assert_eq!(apply_change(&mut d, unchanged()), (12, 1, 0));
    deny(&d, unchanged());
    deny(&d, start(2, 2));
    deny(
        &d,
        Change::Start {
            app: id(1),
            root: id(9),
            evidence: baseline(1),
            execution: 2,
        },
    );
    deny(
        &d,
        Change::Start {
            app: id(1),
            root: id(9),
            evidence: sole(2),
            execution: 2,
        },
    );
    apply_change(&mut d, start(1, 2));
    assert_eq!(held(&d, id(1), 2).unwrap(), (origin(1), 2));
    apply_change(&mut d, complete(1, 2));
    assert!(!ready(&d));
}

#[test]
fn ambiguous_receipt_cannot_spend_history_on_repeated_observations() {
    let mut d = fixture();
    apply_change(&mut d, prepare(1));
    apply_change(&mut d, Change::Decision { aborted: true });
    let wrong = || Evidence {
        last_origin: id(99),
        ..sole(1)
    };
    let blocked = || Change::Inspect {
        app: id(1),
        root: id(9),
        evidence: wrong(),
        unchanged: false,
    };
    assert_eq!(apply_change(&mut d, blocked()), (13, 1, 0));
    deny(&d, blocked());
    deny(
        &d,
        Change::Start {
            app: id(1),
            root: id(9),
            evidence: wrong(),
            execution: 7,
        },
    );
    assert!(held(&d, id(1), 7).is_err());
    assert!(entry(&d, id(1)).unwrap().status == Status::Blocked);
    assert!(!eligible(&d, id(1)));
}

#[test]
fn legacy_upgrade_jobs_move_without_fabricating_fresh_custody() {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut old = upgrades::memory::v1::Data::default();
    old.locks.insert(id(1), 42);
    old.modules.insert(42, rows::pack(&17u64));
    let d: Data = old.into();
    assert_eq!(d.locks.get(&id(1)), Some(&42));
    assert_eq!(rows::unpack::<u64>(d.modules.get(&42).unwrap()), 17);
    assert!(all(&d).is_none());
    assert!(!ready(&d));
    assert!(eligible(&d, id(1)));
    deny(&d, prepare(1));
    deny(&d, Change::Decision { aborted: true });
    let fresh = Data {
        custody_origins: rows::pack(&Vec::<AppOrigin>::new()),
        ..Default::default()
    };
    assert_eq!(all(&fresh), Some(vec![]));
    assert!(ready(&fresh));
    assert!(!eligible(&fresh, id(1)));
}

#[test]
fn keep_polling_late_transfers_but_stop_after_a_final_return_or_a_win() {
    let ids = [id(1), id(2)];
    let mut d = fixture();
    assert!(pending_work(&d, &ids));
    assert!(!pending_work(&d, &[]));
    assert!(!pending_work(&Data::default(), &ids));
    apply_change(&mut d, prepare(1));
    apply_change(&mut d, Change::Decision { aborted: true });
    apply_change(
        &mut d,
        Change::Inspect {
            app: id(1),
            root: id(9),
            evidence: baseline(1),
            unchanged: true,
        },
    );
    assert!(pending_work(&d, &ids));
    apply_change(&mut d, start(1, 0));
    assert!(pending_work(&d, &ids));
    apply_change(&mut d, complete(1, 0));
    assert!(!pending_work(&d, &ids));
    let mut won = fixture();
    for n in 1..=2 {
        apply_change(&mut won, prepare(n));
        apply_change(&mut won, confirm(n));
    }
    apply_change(&mut won, Change::Decision { aborted: false });
    assert!(!pending_work(&won, &ids));
}

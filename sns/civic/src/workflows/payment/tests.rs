use super::{
    describe,
    memory::current::{Decision, Error, Progress, Receipt},
    recovery::retained,
    rules::{classify, may_send},
};
use crate::{
    funds::{Entry, Flow, REPLAY_WINDOW_NS, Route as Key},
    ledger::{self, Outcome},
};
use cdk_rsx_takt::{PayloadSize, Reply, Snapshot, Status};

#[test]
fn refusal_requires_one_timely_attempt_but_late_success_counts() {
    let mut p = ledger::sample();
    let declined = Receipt {
        operation: p.id,
        decision: Decision::Declined,
    };
    assert_eq!(classify(&p, Outcome::Declined, true), Reply::Ok(declined));
    assert_eq!(classify(&p, Outcome::Unknown, true), Reply::Unknown);
    assert_eq!(classify(&p, Outcome::Declined, false), Reply::Unknown);
    p.attempts = 2;
    assert_eq!(classify(&p, Outcome::Declined, true), Reply::Unknown);
    let paid = Receipt {
        operation: p.id,
        decision: Decision::Paid(0),
    };
    assert_eq!(classify(&p, Outcome::Paid(0), false), Reply::Ok(paid));
    assert_eq!(paid.block(), Some(0));
    assert_eq!(declined.block(), None);
}

#[test]
fn dispatch_checks_both_exclusive_deadlines_and_terminal_state() {
    let payment = ledger::sample();
    let start = payment.created_at_time;
    let mut entry = Entry {
        key: Key::Refund(payment.to, 1),
        flow: Flow::Payment(12),
        bytes: ledger::encode(&payment).unwrap(),
        payment,
        deadline: u64::MAX,
    };
    assert!(!may_send(&entry, start - 1));
    assert!(may_send(&entry, start));
    assert!(may_send(&entry, start + REPLAY_WINDOW_NS - 1));
    assert!(!may_send(&entry, start + REPLAY_WINDOW_NS));
    entry.deadline = start / 1_000_000_000 + 60;
    let end = entry.deadline * 1_000_000_000;
    assert!(may_send(&entry, end - 1));
    assert!(!may_send(&entry, end));
    entry.payment.failed = true;
    assert!(!may_send(&entry, start));
    entry.payment.failed = false;
    entry.payment.block = Some(0);
    assert!(!may_send(&entry, start));
}

#[test]
fn storage_recovery_binds_the_original_operation_and_receipt() {
    let mut p = ledger::sample();
    let ready = Progress::Ready(p.id);
    assert_eq!(retained(Progress::Reserved(p.id), &p), Some(ready));
    assert_eq!(retained(ready, &p), None);
    p.block = Some(77);
    let receipt = Receipt::recorded(&p).unwrap();
    let account = Progress::Receipt(receipt);
    assert_eq!(retained(ready, &p), Some(account));
    assert_eq!(retained(account, &p), Some(Progress::Final(receipt)));
    p.id += 1;
    assert_eq!(retained(ready, &p), None);
    assert_eq!(retained(account, &p), None);
    p.id -= 1;
    p.block = Some(78);
    assert_eq!(retained(account, &p), None);
    p.block = None;
    p.failed = true;
    assert_eq!(retained(account, &p), None);
    assert_eq!(
        retained(ready, &p),
        Some(Progress::Receipt(Receipt::recorded(&p).unwrap()))
    );
}

#[test]
fn ledger_evidence_does_not_report_completion_before_accounting() {
    let mut p = ledger::sample();
    p.block = Some(42);
    let mut snapshot = Snapshot::<Progress, Error> {
        id: 8,
        version: 1,
        signature: None,
        input: Progress::Reserved(p.id),
        status: Status::Running,
        created_at: 0,
        finished_at: None,
        expires_at: None,
        nodes: vec![],
    };
    assert_eq!(describe(&p, Some(&snapshot)), ("Pending", "Authorize"));
    snapshot.status = Status::Succeeded(Progress::Final(Receipt::recorded(&p).unwrap()));
    assert_eq!(describe(&p, Some(&snapshot)), ("Confirmed", "Done"));
    assert_eq!(describe(&p, None), ("Confirmed", "Done"));
    p.block = None;
    p.failed = true;
    assert_eq!(describe(&p, Some(&snapshot)), ("Failed", "Unavailable"));
    assert_eq!(describe(&p, None), ("Declined", "Done"));
}

#[test]
fn all_payloads_fit_the_engine_limits_including_largest_receipt() {
    let limits = cdk_rsx_takt::Settings::default();
    let receipt = Receipt {
        operation: u64::MAX,
        decision: Decision::Paid(u64::MAX),
    };
    for data in [
        Progress::Reserved(u64::MAX),
        Progress::Ready(u64::MAX),
        Progress::Receipt(receipt),
        Progress::Final(receipt),
    ] {
        assert!(data.payload_bytes() <= limits.max_data_bytes as usize);
    }
    assert!(Error::MAX.payload_bytes() <= limits.max_error_bytes as usize);
}

use super::*;
use cdk_rsx::Principal;

fn command(op: u8, key: u64, now: u64) -> Action {
    Action {
        op,
        key,
        now: now * SECOND,
        extra: 1,
        ..Action::grant(Principal::from_slice(&[42]))
    }
}

fn reading(key: u64, source: u8, price: u64, now: u64) -> Action {
    Action {
        price,
        side: source,
        ..command(REPORT, key, now)
    }
}

fn quorum(d: &mut Data, id: u64, now: u64, price: u64) {
    apply(d, &command(BEGIN, id, now)).unwrap();
    for source in 0..5 {
        apply(d, &reading(id, source, price, now)).unwrap();
    }
}

fn put_anchor(d: &mut Data, id: u64, now: u64, priced: u64, price: u64) {
    let a = Action {
        price,
        amount: priced,
        ..command(ANCHOR, id, now)
    };
    apply(d, &a).unwrap();
    assert_eq!(apply(d, &a), Err(REPLAY));
    assert_eq!(
        apply(
            d,
            &Action {
                price: price + 1,
                ..a
            }
        ),
        Err(10)
    );
}

#[test]
fn oldest_success_includes_trimmed_samples_and_late_diagnostics_never_reapply() {
    let mut d = Data::default();
    let first = command(BEGIN, 1, 10);
    apply(&mut d, &first).unwrap();
    assert_eq!(apply(&mut d, &first), Err(REPLAY));
    assert!(in_flight(&d, 10 * SECOND - 1, 11 * SECOND));
    assert!(!in_flight(&d, 10 * SECOND, 11 * SECOND));
    apply(&mut d, &reading(1, 0, MAX_SOURCE, 11)).unwrap();
    for source in 1..=5 {
        apply(&mut d, &reading(1, source, 101 * UNIT, 12)).unwrap();
    }
    let before = view(&d, 13 * SECOND);
    assert_eq!(before.sample.reason, QUORUM);
    assert_eq!(before.sample.survivors, 5);
    assert_eq!(before.observed_ns, 11 * SECOND);
    assert_eq!(before.dispatched_ns, 10 * SECOND);
    assert_eq!(before.applied_ns, 12 * SECOND);
    assert_eq!(before.mark, 101 * UNIT);
    assert!(!in_flight(&d, 0, 13 * SECOND));
    apply(&mut d, &reading(1, 6, 102 * UNIT, 13)).unwrap();
    assert_eq!(apply(&mut d, &reading(1, 6, 102 * UNIT, 15)), Err(REPLAY));
    assert_eq!(apply(&mut d, &reading(1, 6, 101 * UNIT, 15)), Err(10));
    assert_eq!(apply(&mut d, &command(SWEEP, 1, 18)), Err(REPLAY));
    let after = view(&d, 19 * SECOND);
    assert_eq!(after.sample.decision, 0b00111111);
    assert_eq!(after.sample.replies, 0b01111111);
    assert_eq!(after.sample.late, 1);
    assert_eq!(after.accepted, 1);
    assert_eq!(after.applied_ns, before.applied_ns);
    assert_eq!(after.observed_ns, before.observed_ns);
}

#[test]
fn deadline_failures_abandonment_and_source_count_have_distinct_outcomes() {
    let mut d = Data::default();
    apply(&mut d, &command(BEGIN, 1, 10)).unwrap();
    assert_eq!(apply(&mut d, &command(BEGIN, 2, 11)), Err(3));
    for source in 0..3 {
        apply(&mut d, &reading(1, source, 101 * UNIT, 10)).unwrap();
    }
    assert_eq!(apply(&mut d, &command(SWEEP, 1, 17)), Err(3));
    apply(&mut d, &command(SWEEP, 1, 18)).unwrap();
    let v = view(&d, 19 * SECOND);
    assert_eq!(
        (v.mark, v.sample.reason, v.sample.outcome),
        (101 * UNIT, TIMEOUT, PRIMARY)
    );
    apply(&mut d, &command(BEGIN, 2, 20)).unwrap();
    for source in 0..8 {
        let price = if source < 2 { 102 * UNIT } else { 0 };
        apply(&mut d, &reading(2, source, price, 21)).unwrap();
    }
    let v = view(&d, 21 * SECOND);
    assert_eq!((v.sample.reason, v.sample.outcome), (COMPLETE, WEAK));
    assert_eq!(v.mark_fetch, 1);
    apply(&mut d, &command(BEGIN, 3, 22)).unwrap();
    for source in 0..3 {
        apply(&mut d, &reading(3, source, 102 * UNIT, 22)).unwrap();
    }
    apply(&mut d, &command(SWEEP, 3, 38)).unwrap();
    let v = view(&d, 38 * SECOND);
    assert_eq!((v.sample.reason, v.sample.outcome), (ABANDONED, 0));
    assert_eq!((v.finalized, v.accepted), (3, 1));
    assert!(!sample(&d.oracle, 1, 1, 130 * SECOND).available);
    assert_eq!(apply(&mut d, &reading(1, 4, UNIT, 130)), Err(8));
}

#[test]
fn jump_confirmation_keeps_clock_and_uses_observations() {
    let mut d = Data::default();
    put_anchor(&mut d, 1, 9, 0, 99 * UNIT);
    quorum(&mut d, 1, 10, 103 * UNIT);
    let v = view(&d, 10 * SECOND);
    assert_eq!(v.mark, 100 * UNIT);
    assert_eq!(v.sample.outcome, PENDING);
    assert!(v.alarm_bps > 300);
    quorum(&mut d, 2, 39, 103 * UNIT);
    let v = view(&d, 39 * SECOND);
    assert_eq!(v.pending_since_ns, 10 * SECOND);
    assert_eq!(v.mark, 100 * UNIT);
    quorum(&mut d, 3, 40, 103 * UNIT + UNIT / 10);
    let v = view(&d, 40 * SECOND);
    assert_eq!(v.mark, 103 * UNIT + UNIT / 10);
    assert_eq!(v.pending_price, 0);
    put_anchor(&mut d, 2, 41, 0, 103 * UNIT);
    quorum(&mut d, 4, 42, 103 * UNIT);
    assert_eq!(view(&d, 42 * SECOND).alarm_bps, 0);
}

#[test]
fn jump_boundaries_direction_and_timeout() {
    let mut feed = Feed::default();
    let base = 100 * UNIT;
    let mut accepts = |price, t| feed.accepts(price, t * SECOND, base, 1);
    assert!(accepts(102 * UNIT + UNIT / 2, 1));
    assert!(!accepts(103 * UNIT, 2));
    assert!(!accepts(106 * UNIT, 30));
    assert!(accepts(106 * UNIT, 32));
    assert!(!accepts(103 * UNIT, 40));
    assert!(!accepts(97 * UNIT, 80));
    assert!(!accepts(97 * UNIT, 81));
    assert!(accepts(97 * UNIT, 380));
    assert!(!accepts(103 * UNIT, 400));
    assert!(!accepts(103 * UNIT, 701));
    assert!(accepts(103 * UNIT, 731));
}

#[test]
fn fallback_observation_cannot_be_restamped_or_rewind() {
    let mut d = Data::default();
    quorum(&mut d, 1, 60, 100 * UNIT);
    put_anchor(&mut d, 1, 130, 120, 101 * UNIT);
    apply(&mut d, &command(BEGIN, 2, 131)).unwrap();
    apply(&mut d, &reading(2, 3, 108 * UNIT, 132)).unwrap();
    apply(&mut d, &command(SWEEP, 2, 139)).unwrap();
    let v = view(&d, 139 * SECOND);
    assert_eq!((v.mark, v.mark_source), (101 * UNIT, FALLBACK));
    assert_eq!(v.observed_ns, 120 * SECOND);
    assert_eq!(v.applied_ns, 139 * SECOND);
    assert_eq!(v.dispatched_ns, 131 * SECOND);
    assert_eq!(v.fallbacks, 1);
    apply(&mut d, &command(BEGIN, 3, 141)).unwrap();
    apply(&mut d, &command(SWEEP, 3, 149)).unwrap();
    assert_eq!(view(&d, 149 * SECOND).sample.outcome, STALE);
    put_anchor(&mut d, 2, 150, 140, 102 * UNIT);
    apply(&mut d, &command(BEGIN, 4, 313)).unwrap();
    apply(&mut d, &command(SWEEP, 4, 321)).unwrap();
    let v = view(&d, 321 * SECOND);
    assert!(!v.anchor_fresh);
    assert_eq!(v.sample.outcome, WEAK);
    assert_eq!(v.mark, 101 * UNIT);
}

#[test]
fn stale_or_old_epoch_callbacks_never_replace_a_newer_publication() {
    let mut d = Data::default();
    apply(&mut d, &command(BEGIN, 1, 10)).unwrap();
    apply(&mut d, &reading(1, 0, 102 * UNIT, 11)).unwrap();
    tick(&mut d, OPEN, 12 * SECOND, 12 * SECOND, 101 * UNIT).unwrap();
    put_anchor(&mut d, 1, 14, 14, 102 * UNIT);
    apply(&mut d, &command(SWEEP, 1, 18)).unwrap();
    let v = view(&d, 18 * SECOND);
    assert_eq!(v.sample.outcome, STALE);
    assert_eq!(v.mark, 101 * UNIT);
    assert_eq!(v.observed_ns, 12 * SECOND);
    apply(&mut d, &command(BEGIN, 2, 19)).unwrap();
    apply(&mut d, &command(ROLL, 0, 20)).unwrap();
    assert_eq!(apply(&mut d, &reading(2, 1, 104 * UNIT, 21)), Err(2));
    assert_eq!(apply(&mut d, &command(ROLL, 0, 20)), Err(REPLAY));
    assert!(!sample(&d.oracle, 1, 2, 21 * SECOND).available);
    let begin = Action {
        extra: 2,
        ..command(BEGIN, 1, 22)
    };
    apply(&mut d, &begin).unwrap();
    assert_eq!(apply(&mut d, &reading(1, 1, 104 * UNIT, 23)), Err(2));
    assert_eq!(view(&d, 23 * SECOND).sample.replies, 0);
}

#[test]
fn rolling_slot_reuse_keeps_old_ids_out_and_enforces_minimum_dispatch_interval() {
    let mut d = Data::default();
    quorum(&mut d, 1, 1, 100 * UNIT);
    assert_eq!(apply(&mut d, &command(BEGIN, 2, 1)), Err(3));
    for n in 2..=121 {
        quorum(&mut d, n, n, 100 * UNIT);
    }
    assert!(!sample(&d.oracle, 1, 1, 121 * SECOND).available);
    assert!(sample(&d.oracle, 1, 121, 121 * SECOND).available);
    assert_eq!(apply(&mut d, &reading(1, 5, 107 * UNIT, 121)), Err(8));
    assert_eq!(view(&d, 121 * SECOND).sample.late, 0);
}

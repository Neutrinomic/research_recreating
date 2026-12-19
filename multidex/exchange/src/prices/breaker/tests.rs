// The literal boundaries in verification/breaker/Breaker.tla use seconds and
// milli-USD. Exercise the same decisions at native IC and price precision.
use super::*;

const E8: u128 = 100_000_000;
const FIRST: u64 = 120 * SECOND;
const JUMP: u128 = 103 * E8;

fn base() -> Market {
    Market {
        price: 100 * E8,
        source: 1,
        published: 1,
        accepted: 1,
        dispatch_ns: 59 * SECOND,
        observed_ns: 60 * SECOND,
        applied_ns: 61 * SECOND,
        ..Market::default()
    }
}

fn event(id: u64, dispatch_ns: u64, observed_ns: u64, closed_ns: u64) -> Round {
    Round {
        id,
        dispatch_ns,
        observed_ns,
        closed_ns,
        ..Round::default()
    }
}

fn instant(id: u64, at: u64) -> Round {
    event(id, at - SECOND, at, at)
}

fn weak(id: u64, now: u64) -> Round {
    event(id, now - 8 * SECOND, now - 7 * SECOND, now)
}

fn anchor(m: Market, price: u128, at: u64) -> Market {
    Market {
        anchor: price,
        anchor_ns: at,
        ..m
    }
}

fn held(m: Market, pending: u128, first_ns: u64, latest_ns: u64) -> Market {
    Market {
        pending,
        first_ns,
        latest_ns,
        ..m
    }
}

fn publication(m: Market, r: Round, price: u128, source: u8) -> Market {
    Market {
        price,
        source,
        published: r.id,
        accepted: m.accepted + 1,
        fallbacks: m.fallbacks + u64::from(source == 2),
        dispatch_ns: r.dispatch_ns,
        observed_ns: if source == 2 {
            m.anchor_ns
        } else {
            r.observed_ns
        },
        applied_ns: r.closed_ns,
        ..held(m, 0, 0, 0)
    }
}

// Specify both complete images. In particular a fallback does not overwrite
// the round's original primary observation. A refusal has no candidate.
#[track_caller]
fn check(m: Market, r: Round, primary: Option<u128>, outcome: u8, expected: Market) -> Market {
    let (candidate, candidate_ns) = match outcome {
        1..=3 => primary
            .map(|p| (p, r.observed_ns))
            .unwrap_or((m.anchor, m.anchor_ns)),
        4 | 5 => (0, 0),
        _ => unreachable!(),
    };
    let (mut after, mut decision) = (m, r);
    judge(&mut after, &mut decision, primary);
    assert_eq!(
        decision,
        Round {
            outcome,
            candidate,
            candidate_ns,
            ..r
        }
    );
    assert_eq!(after, expected);
    after
}

fn proposed() -> Market {
    check(
        base(),
        instant(2, FIRST),
        Some(JUMP),
        3,
        held(base(), JUMP, FIRST, FIRST),
    )
}

#[test]
fn breaker_grid_matches_both_paths() {
    // All 70 combinations from Boundary(g). The scaled table has no ratios
    // or timer calculations in common with the breaker implementation.
    let first = proposed();
    for age in [1, 29, 30, 300, 301] {
        let o = FIRST + age * SECOND;
        for milli in [
            96_000u128, 97_500, 102_500, 102_501, 103_000, 103_515, 103_516,
        ] {
            let price = milli * 100_000;
            for (m, r, input, source) in [
                (first, instant(3, o), Some(price), 1),
                (anchor(first, price, o), weak(3, o + 9 * SECOND), None, 2),
            ] {
                let (outcome, expected) = match (milli, age) {
                    (97_500 | 102_500, _) => (source, publication(m, r, price, source)),
                    (96_000, _) | (_, 301) => (3, held(m, price, o, o)),
                    (103_516, _) => (3, held(m, price, FIRST, o)),
                    (_, 1 | 29) => (3, held(m, JUMP, FIRST, o)),
                    _ => (source, publication(m, r, price, source)),
                };
                check(m, r, input, outcome, expected);
            }
        }
    }
}

#[test]
fn jump_and_confirmation_bands_are_exact_in_both_directions() {
    let first = instant(2, FIRST);
    for edge in [9_750_000_000, 10_250_000_000] {
        check(
            base(),
            first,
            Some(edge),
            1,
            publication(base(), first, edge, 1),
        );
    }
    for p in [9_749_999_999, 10_250_000_001] {
        check(base(), first, Some(p), 3, held(base(), p, FIRST, FIRST));
    }
    let at = FIRST + 30 * SECOND;
    let r = instant(3, at);
    // Measure the confirmation band relative to the proposed price.
    for (p, edge, beyond) in [
        (103 * E8, 10_351_500_000, 10_351_500_001),
        (97 * E8, 9_651_500_000, 9_651_499_999),
    ] {
        let m = check(base(), first, Some(p), 3, held(base(), p, FIRST, FIRST));
        check(m, r, Some(edge), 1, publication(m, r, edge, 1));
        check(m, r, Some(beyond), 3, held(m, beyond, FIRST, at));
    }
}

#[test]
fn observation_age_controls_confirmation_at_nanosecond_edges() {
    let m = proposed();
    let t = FIRST + 30 * SECOND;
    let p = JUMP + E8 / 10;
    let early = event(3, t - 2 * SECOND, t - 1, t + 4 * SECOND);
    let waiting = check(m, early, Some(p), 3, held(m, JUMP, FIRST, t - 1));
    let r = event(4, t - SECOND, t, t + 5 * SECOND);
    check(waiting, r, Some(p), 1, publication(waiting, r, p, 1));

    let end = FIRST + 300 * SECOND;
    let at_end = event(3, end - SECOND, end, end + 1);
    check(m, at_end, Some(p), 1, publication(m, at_end, p, 1));
    check(
        m,
        instant(3, end + 1),
        Some(p),
        3,
        held(m, p, end + 1, end + 1),
    );
}

#[test]
fn replacements_and_reversals_keep_distinct_clocks() {
    let m = proposed();
    let t = FIRST + 60 * SECOND;
    let up = 106 * E8;
    let down = 97 * E8;
    let same = check(m, instant(3, t), Some(up), 3, held(m, up, FIRST, t));
    let r = instant(4, t + SECOND);
    check(same, r, Some(up), 1, publication(same, r, up, 1));
    let flip = check(m, instant(3, t), Some(down), 3, held(m, down, t, t));
    let e = t + 30 * SECOND;
    let early = check(
        flip,
        instant(4, e - 1),
        Some(down),
        3,
        held(flip, down, t, e - 1),
    );
    let confirm = event(5, e, e, e + SECOND);
    check(
        early,
        confirm,
        Some(down),
        1,
        publication(early, confirm, down, 1),
    );
}

#[test]
fn dispatch_and_observation_must_each_advance_before_fallback() {
    let m = anchor(base(), 101 * E8, 61 * SECOND);
    for r in [
        event(2, 59 * SECOND, 62 * SECOND, 62 * SECOND),
        event(2, 60 * SECOND, 60 * SECOND, 67 * SECOND),
    ] {
        check(m, r, None, 5, m);
        check(m, r, Some(110 * E8), 5, m);
    }
    let newer = event(3, 62 * SECOND, 66 * SECOND, 68 * SECOND);
    let price = 100 * E8;
    let current = check(
        base(),
        newer,
        Some(price),
        1,
        publication(base(), newer, price, 1),
    );
    for r in [
        event(4, 63 * SECOND, 65 * SECOND, 69 * SECOND),
        event(2, 61 * SECOND, 68 * SECOND, 70 * SECOND),
    ] {
        check(current, r, Some(101 * E8), 5, current);
    }
    // A dispatch can precede the previous application and still qualify.
    let r = event(4, 67 * SECOND, 69 * SECOND, 71 * SECOND);
    check(
        current,
        r,
        Some(101 * E8),
        1,
        publication(current, r, 101 * E8, 1),
    );
}

#[test]
fn fallback_preserves_anchor_age_and_publication_clocks() {
    let p = 101 * E8;
    let r = weak(2, 139 * SECOND);
    check(base(), r, None, 4, base());
    for at in [60 * SECOND - 1, 60 * SECOND] {
        let old = anchor(base(), p, at);
        check(old, r, None, 5, old);
    }
    let m = anchor(base(), p, FIRST);
    let future = anchor(base(), p, r.closed_ns + 1);
    check(future, r, None, 4, future);
    let accepted = check(m, r, None, 2, publication(m, r, p, 2));
    assert_eq!(
        (
            accepted.observed_ns,
            accepted.dispatch_ns,
            accepted.applied_ns
        ),
        (120 * SECOND, 131 * SECOND, 139 * SECOND)
    );
    check(accepted, weak(3, 149 * SECOND), None, 5, accepted);
    let limit = FIRST + 180 * SECOND;
    let edge = weak(2, limit);
    check(m, edge, None, 2, publication(m, edge, p, 2));
    check(m, weak(2, limit + 1), None, 4, m);
}

#[test]
fn a_cached_anchor_cannot_confirm_or_replace_a_pending_jump() {
    let t = 180 * SECOND;
    let price = 106 * E8;
    let m = anchor(proposed(), price, t);
    let replaced = check(
        m,
        weak(3, t + 9 * SECOND),
        None,
        3,
        held(m, price, FIRST, t),
    );
    check(replaced, weak(4, t + 10 * SECOND), None, 5, replaced);
    let approved = anchor(replaced, price, t + 1);
    let r = weak(5, t + 11 * SECOND);
    check(approved, r, None, 2, publication(approved, r, price, 2));

    // Early corroboration fences older observations, including an in-band
    // move that would clear the proposal and a jump that would raise an alarm.
    let q = FIRST + 29 * SECOND;
    let old = proposed();
    let waiting = check(
        old,
        instant(3, q),
        Some(JUMP + 1),
        3,
        held(old, JUMP, FIRST, q),
    );
    let with_anchor = anchor(waiting, 100 * E8, FIRST);
    let delayed = event(4, q - 2 * SECOND, q - 1, q + SECOND);
    check(with_anchor, delayed, Some(99 * E8), 5, with_anchor);
    let equal = event(4, q - SECOND, q, q + SECOND);
    check(with_anchor, equal, Some(106 * E8), 5, with_anchor);
}

#[test]
fn warnings_round_up_and_never_substitute_a_pending_primary() {
    let m = anchor(base(), 100 * E8, FIRST - SECOND);
    let r = instant(2, FIRST);
    check(m, r, Some(JUMP), 3, held(m, JUMP, FIRST, FIRST));
    let warned = Market {
        warning_bps: 301,
        warning_ns: FIRST,
        ..held(m, JUMP + 1, FIRST, FIRST)
    };
    check(m, r, Some(JUMP + 1), 3, warned);
    let normal = instant(3, FIRST + 10 * SECOND);
    check(
        warned,
        normal,
        Some(101 * E8),
        1,
        publication(m, normal, 101 * E8, 1),
    );
    // The warning survives a later publication when the anchor has expired.
    let later = instant(3, FIRST + 181 * SECOND);
    check(
        warned,
        later,
        Some(JUMP + 1),
        1,
        publication(warned, later, JUMP + 1, 1),
    );
}

#[test]
fn full_price_and_time_ranges_use_exact_comparisons() {
    let max = 10u128.pow(23) - 1;
    let first = instant(1, FIRST);
    for p in [1, 99_000_000, 100_000 * E8 + 1, max] {
        let empty = Market::default();
        check(empty, first, Some(p), 1, publication(empty, first, p, 1));
    }
    let top = max / 41 * 41;
    let m = Market {
        price: max / 41 * 40,
        ..base()
    };
    let r = instant(2, u64::MAX);
    check(m, r, Some(top), 1, publication(m, r, top, 1));
    check(m, r, Some(top + 1), 3, held(m, top + 1, u64::MAX, u64::MAX));
    let tiny = anchor(Market::default(), 1, u64::MAX - SECOND);
    let warned = Market {
        warning_bps: (max - 1) * 10_000,
        warning_ns: u64::MAX,
        ..tiny
    };
    check(tiny, r, Some(max), 1, publication(warned, r, max, 1));
    // The highest possible zero-decimal anchor exceeds the primary cap.
    let largest = u128::from(u64::MAX) * E8;
    let big = anchor(Market::default(), largest, u64::MAX - SECOND);
    check(big, r, None, 2, publication(big, r, largest, 2));
    let warning = Market {
        warning_bps: 10_000,
        warning_ns: u64::MAX,
        ..big
    };
    check(big, r, Some(1), 1, publication(warning, r, 1, 1));
    let now = u64::MAX - 30 * SECOND;
    let pending = held(base(), JUMP, now, now);
    check(pending, r, Some(JUMP), 1, publication(pending, r, JUMP, 1));
}

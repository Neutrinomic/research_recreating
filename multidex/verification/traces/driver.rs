// Compiled in root::tests in a disposable copy. Reuse real admission,
// Rechain, Takt and production decision functions for all financial effects.
#[derive(serde::Deserialize)]
struct TraceFrame {
    action: String,
    event: String,
    kind: String,
    now: u8,
    status: u8,
    free: u128,
    locked: u128,
    tries: u8,
    queued: bool,
    tip: u64,
    cursor: u64,
}

fn replay_witness(raw: &str) {
    use crate::{engine, recovery, saved};
    let frames: Vec<TraceFrame> = serde_json::from_str(raw).unwrap();
    let who = Principal::from_slice(&[21, 1]);
    let peer = Principal::from_slice(&[22, 1]);
    let admin = Principal::from_slice(&[23, 1]);
    let reserve = Principal::from_slice(&[24, 1]);
    let minter = Principal::from_slice(&[25, 1]);
    let pull = frames[0].kind == "pull";
    const KEY: u64 = 10;
    const SENT: u64 = 2 * SECOND;
    const SCALE: u128 = FEE[0];
    const WIDTH: u64 = crate::evidence::PAGE;
    // The first two abstract history rows become two unrelated full pages.
    const HIT: u64 = 2 * WIDTH;
    install(()).unwrap();
    let submit = |a| assert_eq!(runtime::submit(&a), 0);
    submit(Action {
        when: SECOND,
        peer,
        minter,
        ..Action::new(admin, 1, 0)
    });
    submit(Action {
        when: SECOND,
        amount: SCALE * if pull { 9 } else { 110 },
        index: 0,
        peer: reserve,
        ..Action::new(who, 9, 1)
    });
    let original = Action {
        when: SENT,
        extra: SENT + 300 * SECOND,
        peer: reserve,
        amount: 100 * SCALE,
        ..Action::new(who, if pull { 3 } else { 4 }, KEY)
    };
    submit(original);
    let issue = Action {
        when: SENT + 1,
        ..Action::new(who, 5, KEY)
    };
    let uncertain = |attempt| Action {
        when: SENT + 2,
        side: attempt,
        ..Action::new(who, 8, KEY)
    };
    submit(issue);
    submit(uncertain(1));
    let ticket = || saved(who, KEY).unwrap().1;
    let mut previous = 0;
    for f in &frames {
        let when = match f.now {
            1 => SENT + 3,
            2 => SENT + recovery::trace_delay(),
            3 => SENT + recovery::trace_delay() + 1,
            _ => panic!("invalid time"),
        };
        let before = log_length();
        match f.action.as_str() {
            "Initial" | "Tick" | "Late" | "AppendOther" => (),
            "Begin" => assert_eq!(recovery::trace_closed(&ticket(), when), f.event == "pinned"),
            "Retry" => {
                let result = runtime::submit(&Action { when, ..issue });
                if f.event == "retryDenied" {
                    assert_eq!(result, 9);
                } else {
                    assert_eq!(result, 0);
                    submit(Action {
                        when,
                        ..uncertain(2)
                    });
                }
            }
            "KnownBlock" => assert_eq!(runtime::settle(who, KEY, HIT), 0),
            "Post" => match f.event.as_str() {
                "posted" => drain(when),
                // Rollback is supplied by the environment. This does not
                // exercise host trap or callback cleanup behavior.
                "trap" => assert_eq!(queue_size(), 1),
                event => panic!("unexpected Post {event}"),
            },
            "Stale" => {
                let result = runtime::submit(&recovery::trace_page(
                    &ticket(),
                    who,
                    when,
                    f.tip * WIDTH,
                    f.tip * WIDTH,
                ));
                assert_eq!(result, 9);
            }
            "Read" => match f.event.as_str() {
                "progress" | "absent" => {
                    let receipt = ticket();
                    assert_eq!(receipt.block, previous * WIDTH);
                    submit(recovery::trace_page(
                        &receipt,
                        who,
                        when,
                        f.cursor * WIDTH,
                        f.tip * WIDTH,
                    ));
                }
                "found" => {
                    assert_eq!(previous * WIDTH, HIT);
                    assert_eq!(runtime::settle(who, KEY, HIT), 0);
                }
                "archiveError" | "gap" | "wrongPeer" => assert_eq!(f.cursor, previous),
                event => panic!("unexpected Read {event}"),
            },
            action => panic!("unsupported step {action}"),
        }
        let t = ticket();
        assert_eq!((t.status, t.attempts), (f.status, f.tries), "{}", f.action);
        assert_eq!(queue_size(), u32::from(f.queued));
        runtime::inspect(|d| {
            let u = d.user(t.owner);
            assert_eq!((u.free[0], u.locked[0]), (f.free * SCALE, f.locked * SCALE));
            assert_eq!(d.consumed(0, HIT), f.status == 4);
        });
        if f.status == 3 && !f.queued {
            assert_eq!(t.block, f.cursor * WIDTH);
            if t.block > 0 {
                assert_eq!(t.last_send, f.tip * WIDTH);
            }
        }
        if f.status == 4 {
            assert_eq!(t.block, HIT);
        }
        let commits = match (f.action.as_str(), f.event.as_str()) {
            ("Retry", "retry") => 2,
            ("Read", "progress" | "absent") | ("Post", "posted") => 1,
            _ => 0,
        };
        assert_eq!(log_length() - before, commits);
        previous = f.cursor;
    }
    // Drain queued work at the end of partial paths outside observations.
    if queue_size() > 0 {
        drain(SENT + recovery::trace_delay() + 2);
    }
    assert_eq!(runtime::submit(&original), engine::REPLAY);
    shutdown().unwrap();
}

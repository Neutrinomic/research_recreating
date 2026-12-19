use super::*;
use crate::{
    Action,
    history::VenueLog,
    runtime,
    state::{FEE, SECOND},
};
use cdk_rsx_rechain::Chain;

fn queue_size() -> u32 {
    read(|app| app.settlements().pending())
}

fn log_length() -> u64 {
    read(|app| Ok(app.history().stats(VenueLog::ID)?.unwrap().next_index))
}

fn drain(now: u64) {
    for _ in 0..4 {
        with(|app| {
            let runtime = app.settlements().runtime_handle();
            runtime.scheduler().run(app.access, || now, || 0)?;
            Ok(())
        });
        if queue_size() == 0 {
            return;
        }
    }
    panic!("settlement did not finish in four scheduler turns");
}

fn send(who: Principal, key: u64, op: u8, amount: u128, start: u64) {
    let a = Action {
        amount,
        extra: start + 300 * SECOND,
        when: start,
        peer: Principal::from_slice(&[80, 1]),
        ..Action::new(who, op, key)
    };
    assert_eq!(runtime::submit(&a), 0);
    let issue = Action {
        when: start + 1,
        ..Action::new(who, 5, key)
    };
    assert_eq!(runtime::submit(&issue), 0);
}

#[test]
fn queued_settlement_rechecks_evidence_and_never_credits_twice() {
    install(()).unwrap();
    let alice = Principal::from_slice(&[11, 1]);
    let bob = Principal::from_slice(&[12, 1]);
    let admin = Principal::from_slice(&[13, 1]);
    let config = Action {
        peer: Principal::from_slice(&[14, 1]),
        minter: Principal::from_slice(&[15, 1]),
        when: SECOND,
        ..Action::new(admin, 1, 0)
    };
    assert_eq!(runtime::submit(&config), 0);
    send(alice, 7, 3, 10_000, 2 * SECOND);
    send(bob, 7, 3, 20_000, 2 * SECOND);

    let before = log_length();
    assert_eq!(runtime::settle(alice, 7, 0), 0);
    assert_eq!(runtime::settle(alice, 7, 0), 0);
    assert_eq!(runtime::settle(alice, 7, 1), 15);
    assert_eq!(queue_size(), 1);
    assert_eq!(log_length(), before);
    runtime::inspect(|d| assert_eq!(d.user(d.seat(alice).unwrap()).free[0], 0));
    drain(3 * SECOND);
    assert_eq!(runtime::settle(alice, 7, 0), 0);
    assert_eq!(runtime::settle(bob, 7, 0), 15);
    assert_eq!(queue_size(), 0);
    assert_eq!(log_length(), before + 1);
    runtime::inspect(|d| {
        assert_eq!(d.user(d.seat(alice).unwrap()).free[0], 10_000);
        assert_eq!(d.user(d.seat(bob).unwrap()).free[0], 0);
        assert!(d.consumed(0, 0));
    });

    // A report of an uncertain send may arrive while the final posting is
    // queued. The withdrawal stays reserved until the confirmed turn commits.
    send(alice, 8, 4, 5000, 4 * SECOND);
    assert_eq!(runtime::settle(alice, 8, 1), 0);
    let uncertain = Action {
        side: 1,
        when: 5 * SECOND,
        ..Action::new(alice, 8, 8)
    };
    assert_eq!(runtime::submit(&uncertain), 0);
    let balances = || {
        runtime::inspect(|d| {
            let p = d.user(d.seat(alice).unwrap());
            (p.free[0], p.locked[0])
        })
    };
    let debit = 5000 + FEE[0];
    assert_eq!(balances(), (10_000 - debit, debit));
    let after_unknown = log_length();
    assert_eq!(runtime::submit(&Action { op: 5, ..uncertain }), 9);
    assert_eq!(
        runtime::submit(&Action {
            op: 21,
            ..uncertain
        }),
        9
    );
    assert_eq!(log_length(), after_unknown);
    assert_eq!(queue_size(), 1);
    drain(6 * SECOND);
    assert_eq!(balances(), (10_000 - debit, 0));
    assert_eq!(runtime::settle(alice, 8, 1), 0);
    assert_eq!(queue_size(), 0);
    assert_eq!(balances(), (10_000 - debit, 0));
    shutdown().unwrap();
}

#[test]
fn more_than_two_journal_pages_preserve_exact_replay_after_rebind() {
    install(()).unwrap();
    let who = Principal::from_slice(&[11, 1]);
    let admin = Principal::from_slice(&[13, 1]);
    let config = Action {
        peer: Principal::from_slice(&[14, 1]),
        minter: Principal::from_slice(&[15, 1]),
        when: SECOND,
        ..Action::new(admin, 1, 0)
    };
    assert_eq!(runtime::submit(&config), 0);
    let funded = Action {
        index: 1,
        amount: 10_000_000,
        when: SECOND,
        ..Action::new(who, 9, 1)
    };
    assert_eq!(runtime::submit(&funded), 0);
    let payout = |key| Action {
        amount: 5_000,
        extra: 301 * SECOND,
        when: SECOND,
        ..Action::new(who, 4, key)
    };
    let instruction = |op, key| Action {
        when: 2 * SECOND,
        ..Action::new(who, op, key)
    };
    for key in 2..=280 {
        assert_eq!(runtime::submit(&payout(key)), 0);
        match key % 3 {
            0 => assert_eq!(runtime::submit(&instruction(15, key)), 0),
            1 => {
                assert_eq!(runtime::submit(&instruction(5, key)), 0);
                assert_eq!(
                    runtime::submit(&Action {
                        side: 1,
                        ..instruction(7, key)
                    }),
                    0
                );
            }
            _ => {
                assert_eq!(runtime::submit(&instruction(5, key)), 0);
                assert_eq!(
                    runtime::submit(&Action {
                        index: key,
                        ..instruction(6, key)
                    }),
                    0
                );
            }
        }
    }
    assert!(log_length() > 512);
    let check = || {
        let start = log_length();
        let expected = 10_000_000 - (2..=280).filter(|k| k % 3 == 2).count() as u128 * 6_000;
        runtime::inspect(|d| {
            assert_eq!(d.moves, 49);
            assert_eq!(d.user(1).free[0], expected);
            assert_eq!(d.user(1).locked[0], 0);
        });
        for key in [49, 50, 51, 190, 258, 279] {
            let tx = crate::saved(who, key).unwrap().1;
            assert_eq!(tx.status, [6, 5, 4][key as usize % 3]);
            assert_eq!(runtime::submit(&payout(key)), crate::engine::REPLAY);
            assert_eq!(
                runtime::submit(&Action {
                    amount: 100,
                    ..payout(key)
                }),
                10
            );
            assert_eq!(runtime::submit(&instruction(10, key)), 10);
            assert_eq!(
                runtime::submit(&Action {
                    index: key,
                    ..instruction(18, 999)
                }),
                10
            );
            if tx.status == 4 {
                assert_eq!(runtime::settle(who, key, key), 0);
                assert_eq!(runtime::settle(who, key, key + 1), 15);
            }
        }
        assert_eq!(log_length(), start);
    };
    check();
    read(|app| app.venue().rebuild(app.history(), source()));
    check();
    // An old payout block remains consumed even after its slot is reused.
    assert_eq!(runtime::submit(&payout(281)), 0);
    assert_eq!(runtime::submit(&instruction(5, 281)), 0);
    assert_eq!(runtime::settle(who, 281, 50), 15);
    assert_eq!(runtime::inspect(|d| d.user(1).locked[0]), 6_000);
    shutdown().unwrap();
}

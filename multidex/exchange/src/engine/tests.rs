use super::*;

fn owner(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn entry(op: u8, key: u64) -> Action {
    Action {
        amount: 10_000,
        peer: owner(77),
        when: SECOND,
        extra: 61 * SECOND,
        ..Action::new(owner(1), op, key)
    }
}
fn fixture() -> Box<Data> {
    let mut d = Box::new(Data::default());
    for k in 0..ASSETS {
        d.ledger[k] = owner(100 + k as u8);
        d.mint[k] = owner(200 + k as u8);
    }
    d.count = 1;
    d.user_mut(1).who = owner(1);
    d.user_mut(1).free[0] = 1_000_000;
    d
}
fn commit(d: &mut Box<Data>, a: Action) {
    *d = decide(d, &a).expect("admitted");
}
fn refuse(d: &Data, a: Action, code: u8) {
    assert_eq!(decide(d, &a).err(), Some(code));
}

#[test]
fn uncertain_then_late_refusal_never_releases_the_original_payout() {
    let mut d = fixture();
    commit(&mut d, entry(4, 1));
    commit(&mut d, entry(5, 1));
    refuse(&d, entry(5, 1), 9);
    refuse(&d, entry(15, 1), 9);
    refuse(
        &d,
        Action {
            who: owner(2),
            ..entry(6, 1)
        },
        4,
    );
    commit(
        &mut d,
        Action {
            side: 1,
            ..entry(8, 1)
        },
    );
    let original = d.transfers[0];
    refuse(
        &d,
        Action {
            when: original.expires,
            ..entry(5, 1)
        },
        12,
    );
    commit(
        &mut d,
        Action {
            when: 2 * SECOND,
            ..entry(5, 1)
        },
    );
    assert_eq!(d.transfers[0].created, original.created);
    refuse(
        &d,
        Action {
            side: 1,
            ..entry(7, 1)
        },
        REPLAY,
    );
    commit(
        &mut d,
        Action {
            side: 2,
            ..entry(7, 1)
        },
    );
    refuse(&d, entry(5, 1), 16);
    assert_eq!(d.user(1).locked[0], 11_000);
    assert_eq!(d.transfers[0].status, 3);
    let ok = Action {
        when: original.expires + SECOND,
        ..entry(6, 1)
    };
    commit(&mut d, ok);
    refuse(&d, ok, REPLAY);
    refuse(&d, Action { index: 1, ..ok }, 15);
    assert_eq!(d.user(1).free[0], 989_000);
    assert_eq!(d.user(1).locked[0], 0);
    assert!(d.consumed(0, 0));
    assert!(!d.consumed(1, 0));
}

#[test]
fn recorded_fee_drives_receipts_cancellation_refusal_and_payment() {
    for outcome in [15, 7, 6] {
        let mut d = fixture();
        commit(&mut d, entry(4, 1));
        // Simulate terms retained from a deployment with a 975-atom fee.
        d.transfers[0].fee = 975;
        d.user_mut(1).free[0] += 25;
        d.user_mut(1).locked[0] -= 25;
        assert_eq!(crate::Receipt::from(d.transfers[0]).fee, 975);
        if outcome != 15 {
            commit(&mut d, entry(5, 1));
        }
        commit(
            &mut d,
            Action {
                side: 1,
                ..entry(outcome, 1)
            },
        );
        assert_eq!(d.user(1).locked[0], 0);
        assert_eq!(
            d.user(1).free[0],
            if outcome == 6 { 989_025 } else { 1_000_000 }
        );
        refuse(
            &d,
            Action {
                profile: 0,
                ..entry(4, 2)
            },
            2,
        );
    }
}

#[test]
fn uncertain_work_uses_one_slot_even_across_retries_and_reserves_two_exits() {
    let mut d = fixture();
    for key in 1..=7 {
        commit(&mut d, entry(3, key));
        if key <= 6 {
            commit(&mut d, entry(5, key));
            commit(
                &mut d,
                Action {
                    side: 1,
                    ..entry(8, key)
                },
            );
        }
    }
    refuse(&d, entry(5, 7), 7);
    d.count = 2;
    d.user_mut(2).who = owner(2);
    d.user_mut(2).free[1] = 100_000;
    let payout = |op, key| Action {
        who: owner(2),
        asset: 1,
        ..entry(op, key)
    };
    for key in 8..=10 {
        commit(&mut d, payout(4, key));
        if key < 10 {
            commit(&mut d, payout(5, key));
        }
    }
    refuse(&d, payout(5, 10), 7);
    commit(&mut d, entry(5, 1));
    assert_eq!(d.transfers[0].attempts, 2);
    commit(&mut d, payout(6, 8));
    commit(&mut d, payout(5, 10));
    assert_eq!(d.user(2).locked[1], 2 * (10_000 + FEE[1]));
}

#[test]
fn every_seat_has_one_exit_on_every_ledger_and_delayed_inbound_still_posts() {
    let mut d = fixture();
    let direct = entry(16, 19);
    commit(&mut d, direct);
    refuse(&d, entry(15, 19), 9);
    refuse(&d, entry(5, 19), 13);
    for key in 20..(19 + ORDINARY_MOVES as u64) {
        commit(&mut d, entry(3, key));
    }
    assert_eq!(d.moves as usize, ORDINARY_MOVES);
    refuse(&d, entry(16, 500), 7);
    refuse(&d, entry(3, 500), 7);
    d.count = SEATS as u8;
    d.paused = true;
    for id in 1..=d.count {
        d.user_mut(id).who = owner(id);
        for k in 0..ASSETS {
            let amount = 2 * MAX;
            d.user_mut(id).free[k] = amount + FEE[k];
            let out = Action {
                who: owner(id),
                asset: k as u8,
                amount,
                ..entry(4, 80 + k as u64)
            };
            commit(&mut d, out);
            refuse(&d, Action { key: 500, ..out }, 7);
        }
    }
    assert_eq!(d.moves as usize, MOVES);
    let claim = Action {
        op: 17,
        when: 120 * SECOND,
        extra: direct.when,
        ..direct
    };
    refuse(
        &d,
        Action {
            extra: 2 * SECOND,
            ..claim
        },
        10,
    );
    commit(&mut d, claim);
    refuse(&d, claim, REPLAY);
    assert_eq!(d.user(1).free[0], direct.amount);
    assert!(d.consumed(0, 0));
}

#[test]
fn receipt_deduplication_is_global_per_ledger_not_per_seat() {
    let mut d = fixture();
    let claim = Action {
        extra: 0,
        ..entry(9, 1)
    };
    commit(&mut d, claim);
    refuse(&d, claim, REPLAY);
    let second = Action {
        who: owner(2),
        ..claim
    };
    refuse(&d, second, 15);
    commit(&mut d, Action { asset: 1, ..second });
    assert_eq!(d.user(2).free, [0, 10_000, 0, 0, 0]);
    refuse(
        &d,
        Action {
            who: d.mint[0],
            ..entry(3, 3)
        },
        2,
    );
    refuse(
        &d,
        Action {
            who: d.ledger[2],
            ..entry(4, 3)
        },
        2,
    );
    refuse(
        &d,
        Action {
            who: Principal::anonymous(),
            ..entry(3, 3)
        },
        1,
    );
    assert_eq!(d.revision, 2);
}

#[test]
fn fallback_proof_cannot_take_a_key_prepared_during_the_await() {
    let mut d = fixture();
    let direct = entry(16, 99);
    let fallback = Action {
        op: 9,
        index: 7,
        extra: 0,
        ..direct
    };
    assert!(decide(&d, &fallback).is_ok());
    commit(&mut d, direct);
    refuse(&d, fallback, 10);
    assert!(!d.consumed(0, 7));
    assert_eq!(d.user(1).free[0], 1_000_000);
    commit(
        &mut d,
        Action {
            op: 17,
            extra: direct.when,
            ..fallback
        },
    );
    assert!(d.consumed(0, 7));
    assert_eq!(d.user(1).free[0], 1_010_000);
}

#[test]
fn audit_staleness_and_a_refusal_after_a_retry_cannot_release_an_uncertain_debit() {
    let mut d = fixture();
    commit(&mut d, entry(4, 1));
    let audit = Action {
        peer: d.ledger[0],
        amount: 999_999,
        index: d.revision,
        ..entry(19, 0)
    };
    assert!(decide(&d, &audit).unwrap().paused);
    commit(&mut d, entry(5, 1));
    refuse(&d, audit, 9);
    assert_eq!(reserve_floor(&d, 0), Ok(989_000));
    refuse(
        &d,
        Action {
            index: d.revision,
            amount: 989_000,
            ..audit
        },
        REPLAY,
    );
    assert!(
        decide(
            &d,
            &Action {
                index: d.revision,
                amount: 988_999,
                ..audit
            }
        )
        .unwrap()
        .paused
    );
    commit(
        &mut d,
        Action {
            side: 1,
            ..entry(8, 1)
        },
    );
    commit(&mut d, entry(5, 1));
    commit(
        &mut d,
        Action {
            side: 2,
            price: 1,
            ..entry(8, 1)
        },
    );
    assert!(d.paused);
    assert_eq!(d.transfers[0].status, 3);
    assert_eq!(d.user(1).locked[0], 11_000);
    commit(&mut d, entry(6, 1));
    assert_eq!(d.user(1).locked[0], 0);
    assert_eq!(d.user(1).free[0], 989_000);
    assert!(d.paused);
}

#[test]
fn one_owner_and_one_ledger_cannot_exhaust_pending_exits() {
    let mut d = fixture();
    d.count = 2;
    d.user_mut(2).who = owner(2);
    d.user_mut(2).free[0] = 1_000_000;
    for id in 1..=2 {
        d.user_mut(id).free[1] = 1_000_000;
    }
    let bo = |op, key, asset| Action {
        who: owner(2),
        asset,
        ..entry(op, key)
    };
    for key in 1..=6 {
        commit(&mut d, entry(3, key));
        commit(&mut d, entry(5, key));
        if key < 6 {
            commit(
                &mut d,
                Action {
                    side: 1,
                    ..entry(8, key)
                },
            );
        }
    }
    // A different owner and ledger cannot take the seventh slot for a pull.
    commit(&mut d, bo(3, 5, 1));
    refuse(&d, bo(5, 5, 1), 7);
    commit(
        &mut d,
        Action {
            asset: 1,
            ..entry(4, 7)
        },
    );
    refuse(&d, entry(5, 7), 7);
    for (key, asset) in [(1, 0), (2, 0), (3, 1), (4, 1)] {
        commit(&mut d, bo(4, key, asset));
    }
    commit(&mut d, bo(5, 1, 0));
    refuse(&d, bo(5, 2, 0), 7);
    commit(&mut d, bo(5, 3, 1));
    refuse(&d, bo(5, 4, 1), 7);
    for (who, key) in [(1, 7), (2, 2), (2, 4), (2, 5)] {
        let t = d.transfers[d.transfer(owner(who), key).unwrap()];
        assert_eq!((t.status, t.attempts), (1, 0));
    }
    // Resume the same unresolved instruction even at all three limits.
    commit(&mut d, entry(5, 1));
    assert_eq!(d.transfers[0].attempts, 2);
    refuse(&d, bo(5, 4, 1), 7);
    commit(&mut d, entry(6, 1));
    commit(&mut d, bo(5, 2, 0));
}

#[test]
fn old_unresolved_cohort_reuses_slots_without_new_admission() {
    let mut d = fixture();
    for key in 1..=8 {
        commit(&mut d, entry(4, key));
        let t = &mut d.transfers[key as usize - 1];
        t.status = 3;
        t.attempts = 1;
    }
    commit(&mut d, entry(4, 9));
    refuse(&d, entry(5, 9), 7);
    for key in 1..=8 {
        commit(&mut d, entry(5, key));
    }
    assert!(
        d.transfers[..8]
            .iter()
            .all(|t| t.status == 2 && t.attempts == 2)
    );
}

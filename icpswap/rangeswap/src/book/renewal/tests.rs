use super::*;
use cdk_rsx_rechain::block;

fn principal(i: u8) -> Principal {
    Principal::from_slice(&[i, 1])
}
fn apply_event(d: &mut Data, event: Action) {
    let encoded = block::encode(&event).unwrap();
    assert!(encoded.len() <= 2048);
    let restored: Action = block::decode(&encoded).unwrap();
    let delta = decide(d, &restored).unwrap();
    apply(d, delta);
}

fn start(d: &mut Data, slot: u32, now: u64) {
    apply_event(
        d,
        Action::Assign {
            slot,
            leg: 1,
            execution: u64::from(slot),
        },
    );
    apply_event(
        d,
        Action::Send {
            slot,
            leg: 1,
            execution: u64::from(slot),
            now,
            args: vec![4],
        },
    );
}
fn finish(d: &mut Data, slot: u32, now: u64, verdict: u8) {
    apply_event(
        d,
        Action::Finish {
            slot,
            leg: 1,
            execution: u64::from(slot),
            now,
            verdict,
            block: slot.into(),
        },
    );
}
fn exhausted() -> Data {
    let mut d = Data::empty();
    let owner = principal(3);
    apply_event(
        &mut d,
        Action::Configure {
            ledgers: [principal(1), principal(2)],
            fees: [2, 3],
        },
    );
    let mut a = Account::empty(owner);
    a.available = [25, 41];
    d.save_account(a);
    // Construct the exact precondition for the 16 real signed exits below.
    d.count = GENERAL as u32;
    for i in 0..16 {
        let slot = d.count;
        let asset = usize::from(i >= 8);
        let terms = Terms {
            id: u64::MAX - 15 + i,
            route: WITHDRAW,
            zero_for_one: i < 8,
            amount: a.available[asset],
            fees: d.fees,
            expires: 1000,
            ..Default::default()
        };
        apply_event(
            &mut d,
            Action::Admit {
                owner,
                terms,
                now: 1,
                execution: 0,
            },
        );
        start(&mut d, slot, 2);
        finish(&mut d, slot, 3, RELEASED);
    }
    assert_eq!(d.accounts[0].high, u64::MAX);
    assert_eq!(d.accounts[0].exits, [8, 8]);
    assert_eq!(d.accounts[0].available, [25, 41]);
    d
}
fn action(d: &Data, zero: bool, now: u64) -> Action {
    let owner = principal(3);
    let c = d.capacity(owner, zero, now);
    Action::Renew {
        owner,
        terms: Terms {
            id: c.next,
            route: ROUTE,
            amount: c.available,
            zero_for_one: zero,
            fees: d.fees,
            expires: now + LIFETIME,
            ..Default::default()
        },
        ledger: c.ledger,
        epoch: c.epoch,
        now,
    }
}

#[test]
fn same_id_on_both_assets_and_max_ordinary_high_remain_disjoint() {
    let mut d = exhausted();
    let actor = principal(3);
    let old = d.find(actor, u64::MAX).unwrap();
    let legacy = d.rows[&old];
    let (a, b) = (action(&d, true, 10), action(&d, false, 10));
    let first = d.count;
    apply_event(&mut d, a.clone());
    let second = d.count;
    apply_event(&mut d, b);
    assert_eq!(d.accounts[0].reserved, [25, 41]);
    assert_eq!(d.accounts[0].available, [0; 2]);
    assert_eq!(d.find_renewal(actor, true, 1), Some(first));
    assert_eq!(d.find_renewal(actor, false, 1), Some(second));
    assert_eq!(d.find_renewal(principal(4), false, 1), None);
    assert_eq!(d.find(actor, 1), None);
    assert_eq!(d.find(actor, u64::MAX), Some(old));
    assert_eq!(d.accounts[0].high, u64::MAX);
    assert_eq!(d.rows[&first].legs[1].fee, 2);
    assert_eq!(d.rows[&second].legs[1].fee, 3);
    assert_eq!(decide(&d, &a).err(), Some(OK));
    start(&mut d, first, 11);
    start(&mut d, second, 11);
    finish(&mut d, second, 12, PAID);
    assert_eq!(d.capacity(actor, false, COOLDOWN + 11).reason, "below_fee");
    assert_eq!(
        d.capacity(actor, true, COOLDOWN + 11).reason,
        "pending_obligation"
    );
    assert_eq!(d.accounts[0].reserved, [25, 0]);
    assert_eq!(
        decide(
            &d,
            &Action::ReturnRefused {
                owner: actor,
                id: 1,
                leg: 1
            }
        )
        .err(),
        Some(INVALID)
    );
    finish(&mut d, first, 12, FEE_HOLD);
    assert_eq!(d.capacity(actor, true, COOLDOWN + 9).reason, "cooldown");
    assert_eq!(d.capacity(actor, true, COOLDOWN + 10).reason, "ready");
    assert_eq!(d.accounts[0].available, [25, 0]);
    assert_eq!(d.rows[&old], legacy);
    assert_eq!(d.rows[&first].legs[1].state, RELEASED);
    assert_eq!(d.rows[&second].legs[1].state, PAID);
}

#[test]
fn exhausted_shared_pool_preserves_other_asset_and_ordinary_exit_rows() {
    let mut d = exhausted();
    let owner = principal(3);
    // All but the final shared slot have gone to other owners.
    d.requests.insert(USED, SHARED - 1);
    d.requests.insert(TOTAL, SHARED - 1);
    d.count = ROW_LIMIT as u32 + SHARED - 2;
    for i in 0..9 {
        let now = 5 + i * COOLDOWN;
        let a = action(&d, true, now);
        let slot = d.count;
        apply_event(&mut d, a);
        start(&mut d, slot, now + 1);
        finish(&mut d, slot, now + 2, RELEASED);
        assert!(!d.ordinary_rows_full());
    }
    let at = 10 * COOLDOWN;
    let q = d.capacity(owner, true, at);
    assert_eq!(
        (q.next, q.protected_remaining, q.shared_remaining),
        (10, 0, 0)
    );
    assert_eq!(q.reason, "capacity_exhausted");
    assert_eq!(d.capacity(owner, false, at).reason, "ready");
    assert_eq!(decide(&d, &action(&d, true, at)).err(), Some(BUSY));
    let b = action(&d, false, at);
    apply_event(&mut d, b);
    assert_eq!(d.accounts[0].reserved, [0, 41]);
    assert_eq!(d.accounts[0].available, [25, 0]);
    assert!(!d.ordinary_rows_full());
    d.count += 1;
    assert!(d.ordinary_rows_full());
}
#[test]
fn fresh_authorization_requires_live_guard_and_released_predecessor() {
    let mut d = exhausted();
    let owner = principal(3);
    let a = action(&d, true, 10);
    let Action::Renew {
        terms,
        ledger,
        epoch,
        ..
    } = a
    else {
        unreachable!()
    };
    let check = |d: &Data, t: Terms, l: Principal, e: u64, now: u64| {
        d.check_renewal(owner, t, l, e, now).err().unwrap().0
    };
    for revised in [
        Terms {
            amount: 24,
            ..terms
        },
        Terms {
            fees: [4, 3],
            ..terms
        },
        Terms {
            minimum: 1,
            ..terms
        },
        Terms { id: 2, ..terms },
        Terms {
            custom: true,
            ..terms
        },
        Terms {
            sub: [1; 32],
            ..terms
        },
        Terms {
            route: WITHDRAW,
            ..terms
        },
        Terms {
            partial: true,
            ..terms
        },
        Terms {
            expires: 10,
            ..terms
        },
        Terms {
            expires: 11 + LIFETIME,
            ..terms
        },
    ] {
        assert_ne!(check(&d, revised, ledger, epoch, 10), OK);
    }
    assert_eq!(check(&d, terms, d.ledgers[1], epoch, 10), BUSY);
    assert_eq!(check(&d, terms, ledger, epoch + 1, 10), BUSY);
    let slot = d.find(owner, u64::MAX - 8).unwrap();
    for state in [DISPUTED, SENT, PAID, FEE_HOLD, RESERVED] {
        d.rows.get_mut(&slot).unwrap().legs[1].state = state;
        assert_eq!(check(&d, terms, ledger, epoch, 10), BUSY);
    }
    d.rows.get_mut(&slot).unwrap().legs[1].state = RELEASED;
    d.mode = 2;
    assert_eq!(check(&d, terms, ledger, epoch, 10), POLICY);
    d.mode = 1;
    apply_event(&mut d, a);
    assert_eq!(check(&d, terms, ledger, epoch + 1, LIFETIME + 11), OK);
    assert_eq!(
        check(
            &d,
            Terms {
                amount: 24,
                ..terms
            },
            ledger,
            epoch,
            11
        ),
        CONFLICT
    );
    assert_eq!(check(&d, terms, d.ledgers[1], epoch, 11), CONFLICT);
    assert_eq!(d.accounts[0].reserved, [25, 0]);
}

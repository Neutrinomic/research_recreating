use super::*;

const READY: u64 = 2 * DAY;

fn admission(id: u64, generation: u64, now: u64) -> Admission {
    let payment = ledger::sample();
    Admission {
        terms: Terms {
            id,
            icp: false,
            owner: payment.sender,
            ledger: payment.ledger,
            recipient: payment.to,
            gross: payment.gross,
            fee: payment.fee,
            opening: payment.gross * 20,
            decided: DAY,
        },
        caller: Principal::from_slice(&[9, 1]),
        generation,
        balance: payment.gross,
        now,
    }
}

fn reserve(request: Admission, operation: u64) -> Command {
    Command::Reserve {
        request,
        execution: 100 + operation,
        operation,
    }
}

fn payment(operation: u64, block: Option<u64>) -> Payment {
    Payment {
        id: operation,
        block,
        failed: block.is_none(),
        from: vec![],
        ..ledger::sample()
    }
}

fn resolve(id: u64, payment: Payment, at: u64) -> Command {
    Command::Resolve {
        id,
        execution: 100 + payment.id,
        payment,
        at,
    }
}

fn commit(data: &mut Data, cmd: &Command) {
    apply(data, decide(data, cmd).unwrap());
}

#[test]
fn single_limit_counts_fee_and_uses_the_opening_balance() {
    let t = admission(1, 0, READY).terms;
    let check = |recipient, gross| check_grant(t.owner, recipient, gross, t.fee, t.opening);
    assert!(check(t.recipient, t.gross).is_ok());
    assert!(check(t.recipient, t.gross + 1).is_err());
    assert!(check(t.recipient, t.fee).is_err());
    for bad in [
        t.owner,
        Principal::anonymous(),
        Principal::management_canister(),
    ] {
        assert!(check(bad, t.gross).is_err());
    }
    let mut a = admission(1, 0, READY);
    a.balance -= 1;
    assert!(a.check(&Data::default()).is_err());
    a.balance = u64::MAX;
    a.terms.gross += 1;
    assert!(a.check(&Data::default()).is_err());
}

#[test]
fn only_the_admission_clock_is_constrained_by_the_vote_window() {
    let d = Data::default();
    let deadline = READY + WINDOW;
    for (time, valid) in [
        (READY - 1, false),
        (READY, true),
        (deadline - 1, true),
        (deadline, false),
    ] {
        let a = admission(1, 0, time);
        assert_eq!(a.check(&d).is_ok(), valid);
        assert_eq!(a.terms.intent().unwrap().deadline, deadline);
    }
    let mut overflow = admission(1, 0, READY);
    overflow.terms.decided = u64::MAX;
    assert!(overflow.check(&d).is_err());
}

#[test]
fn lost_reply_holds_one_asset_and_stale_balances_cannot_spend_after_release() {
    let mut d = Data::default();
    let first = reserve(admission(1, 0, READY), 1);
    let stale = admission(2, 0, READY);
    assert_eq!(audit(&first), (1, 1, 1));
    commit(&mut d, &first);
    assert!(decide(&d, &first).is_err());
    assert!(stale.check(&d).is_err());
    assert!(admission(2, 1, READY).check(&d).is_err());
    let mut icp = admission(3, 0, READY);
    icp.terms.icp = true;
    icp.terms.ledger = Principal::from_slice(&[8, 1]);
    commit(&mut d, &reserve(icp, 2));
    assert_eq!(d.treasuries[1].hold, 3);

    let late = READY + WINDOW + DAY;
    let mut unknown = payment(1, None);
    unknown.failed = false;
    assert!(decide(&d, &resolve(1, unknown, late)).is_err());
    assert_eq!(d.treasuries[0].hold, 1);
    let receipt = resolve(1, payment(1, Some(0)), late);
    assert_eq!(audit(&receipt), (2, 1, -1));
    commit(&mut d, &receipt);
    assert_eq!(d.treasuries[1].hold, 3);
    assert_eq!(d.treasuries[0].hold, 0);
    assert!(stale.check(&d).is_err());
    assert_eq!(d.records[&1].public().block, Some(0));
    assert_eq!(d.records[&1].public().status, "Confirmed");
    assert_eq!(
        d.treasuries[0].spent(late + WINDOW - 1),
        ledger::sample().gross
    );
    assert_eq!(d.treasuries[0].spent(late + WINDOW), 0);
    assert!(decide(&d, &receipt).is_err());
    assert_eq!(d.treasuries[0].recent.len(), 1);
}

#[test]
fn late_refusal_and_unrelated_ledger_receipts_never_release_the_hold() {
    let mut d = Data::default();
    commit(&mut d, &reserve(admission(1, 0, READY), 1));
    let ok = payment(1, Some(100));
    let other = Principal::from_slice(&[8, 1]);
    let invalid = [
        Payment {
            attempts: 2,
            ..payment(1, None)
        },
        Payment {
            failed: true,
            ..ok.clone()
        },
        Payment {
            attempts: 0,
            ..ok.clone()
        },
        Payment {
            ledger: other,
            ..ok.clone()
        },
        Payment {
            to: other,
            ..ok.clone()
        },
        Payment {
            sender: other,
            ..ok.clone()
        },
        Payment {
            from: vec![0; 32],
            ..ok.clone()
        },
        Payment {
            sub: vec![0; 32],
            ..ok.clone()
        },
        Payment {
            gross: ok.gross - 1,
            ..ok.clone()
        },
        Payment {
            fee: ok.fee + 1,
            ..ok.clone()
        },
        Payment {
            id: 2,
            ..ok.clone()
        },
    ];
    for p in invalid {
        assert!(decide(&d, &resolve(1, p, READY)).is_err());
    }
    assert!(decide(&d, &resolve(1, ok, READY - 1)).is_err());
    assert_eq!(d.treasuries[0].hold, 1);
    assert_eq!(d.records[&1].state, State::Pending);
}

#[test]
fn retry_requires_a_definitive_first_refusal_and_a_fresh_identity() {
    let mut d = Data::default();
    commit(&mut d, &reserve(admission(1, 0, READY), 1));
    let refused = resolve(1, payment(1, None), READY);
    assert_eq!(audit(&refused), (3, 1, -1));
    commit(&mut d, &refused);
    assert_eq!(d.records[&1].public().status, "Declined");
    assert!(d.treasuries[0].recent.is_empty());
    assert!(decide(&d, &reserve(admission(1, 1, READY), 1)).is_err());
    let mut changed = admission(1, 1, READY);
    changed.terms.gross -= 1;
    assert!(decide(&d, &reserve(changed, 2)).is_err());

    commit(&mut d, &reserve(admission(1, 1, READY), 2));
    assert!(decide(&d, &refused).is_err());
    assert_eq!(d.records[&1].operation, 2);
    commit(&mut d, &resolve(1, payment(2, Some(0)), READY));
    assert!(decide(&d, &reserve(admission(1, 2, READY), 3)).is_err());
}

#[test]
fn rolling_gross_limit_reopens_exactly_seven_days_after_confirmation() {
    let mut d = Data::default();
    for n in 1..=2 {
        commit(&mut d, &reserve(admission(n, n - 1, READY + n), n));
        commit(&mut d, &resolve(n, payment(n, Some(n)), READY + n));
    }
    assert!(admission(3, 2, READY + 3).check(&d).is_err());
    let mut fresh = admission(3, 2, READY + WINDOW);
    fresh.terms.decided += DAY;
    assert!(fresh.check(&d).is_err());
    fresh.now += 1;
    commit(&mut d, &reserve(fresh, 3));
    commit(&mut d, &resolve(3, payment(3, Some(3)), READY + WINDOW + 1));
    let book = &d.treasuries[0];
    assert_eq!(book.recent.len(), 2);
    assert_eq!(book.spent(READY + WINDOW + 1), 2 * ledger::sample().gross);
    assert_eq!(book.spent(READY + WINDOW + 2), ledger::sample().gross);
}

#[test]
fn an_admission_always_leaves_a_slot_for_delayed_confirmation() {
    let mut d = Data::default();
    let mut a = admission(1, 0, READY);
    a.terms.opening = u64::MAX;
    for _ in 0..MAX_CHARGES {
        d.treasuries[0].recent.push(Charge {
            at: READY,
            gross: 1,
        });
    }
    assert!(a.check(&d).is_err());
    d.treasuries[0].recent.pop();
    commit(&mut d, &reserve(a, 1));
    commit(&mut d, &resolve(1, payment(1, Some(1)), READY + WINDOW));
    assert_eq!(d.treasuries[0].recent.len(), 1);
}

fn config() -> Network {
    use crate::types::UNIT;
    let p = ledger::sample();
    let role = |n| Principal::from_slice(&[n, 1]);
    Network::from(crate::types::Config {
        governance: p.sender,
        swap: role(4),
        root: role(5),
        token: p.ledger,
        icp: role(6),
        apps: vec![],
        opens: 100,
        closes: 600,
        pool: 1_000_000 * UNIT,
        reserve: p.gross * 20,
        min_raise: UNIT,
        min_buyers: 3,
        min_bid: UNIT / 5,
        max_bid: UNIT,
        cap: 10 * UNIT,
        token_fee: p.fee,
        icp_fee: 10_000,
    })
}

#[test]
fn icp_cap_uses_only_confirmed_net_proceeds() {
    let c = config();
    let p = ledger::sample();
    let mut s = Stats::default();
    assert!(validate(&c, &s, false, p.to, p.gross).is_ok());
    assert!(validate(&c, &s, true, p.to, p.gross).is_err());
    s.icp_treasury = p.gross * 20 - 1;
    assert!(validate(&c, &s, true, p.to, p.gross).is_err());
    s.icp_treasury += 1;
    assert!(validate(&c, &s, true, p.to, p.gross).is_ok());
}

#[test]
fn store_records_only_accepted_grant_transitions_and_excludes_payment_bytes() {
    use cdk_rsx_rechain::{Disclosure, ReadContext, TransactionRange};
    root::reset_for_graph(config());
    let dispatch = |cmd: &Command| root::with(|app| app.grants().dispatch(app.audit(), cmd));
    let request = admission(1, 0, READY);
    preflight(&config(), &request).unwrap();
    let held = reserve(request, 1);
    assert_eq!(dispatch(&held), Ok(0));
    assert_eq!(existing(1), Some(101));
    assert!(dispatch(&held).is_err());
    let authorizes = |entry: &Entry| root::read(|app| app.grants().authorizes(entry));
    let mut entry = Entry {
        key: Key::Grant(1),
        payment: Payment {
            failed: false,
            ..payment(1, None)
        },
        flow: Flow::Payment(101),
        deadline: READY + WINDOW,
        bytes: vec![],
    };
    entry.bytes = ledger::encode(&entry.payment).unwrap();
    assert!(authorizes(&entry));
    for changed in [
        Entry {
            key: Key::Grant(2),
            ..entry.clone()
        },
        Entry {
            flow: Flow::Payment(102),
            ..entry.clone()
        },
        Entry {
            deadline: entry.deadline + 1,
            ..entry.clone()
        },
        Entry {
            payment: Payment {
                gross: 0,
                ..entry.payment.clone()
            },
            ..entry.clone()
        },
    ] {
        assert!(!authorizes(&changed));
    }
    let mut unrelated = payment(1, Some(99));
    unrelated.fee += 1;
    assert!(dispatch(&resolve(1, unrelated, READY)).is_err());
    assert_eq!(record(1).unwrap().state, State::Pending);
    let paid = payment(1, Some(42));
    entry.payment = paid.clone();
    assert!(authorizes(&entry));
    let memo = paid.memo.clone();
    let receipt = resolve(1, paid, READY + WINDOW);
    assert_eq!(dispatch(&receipt), Ok(1));
    assert!(!authorizes(&entry));
    assert!(dispatch(&receipt).is_err());
    assert_eq!(existing(1), Some(101));
    assert_eq!(record(1).unwrap().public().block, Some(42));
    let blocks = root::read(|app| {
        let context = ReadContext {
            caller: Principal::anonymous(),
            now_ns: 0,
        };
        Ok(app
            .history()
            .get_blocks(
                4,
                &[TransactionRange {
                    start: 0,
                    length: 10,
                }],
                &context,
            )?
            .unwrap()
            .blocks)
    });
    assert_eq!(blocks.len(), 2);
    for (n, record) in blocks.iter().enumerate() {
        let Disclosure::Original { payload, .. } = &record.block.disclosure else {
            panic!("missing grant record")
        };
        assert_eq!(record.id, n as u64);
        assert_eq!(&payload[..4], b"CIV\x01");
        assert_eq!(payload[4..6], [4, n as u8 + 1]);
        assert!(!payload.windows(memo.len()).any(|part| part == memo));
    }
}

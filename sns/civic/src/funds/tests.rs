use super::*;
use crate::types::UNIT;

fn principal(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn config() -> Network {
    Network::from(crate::types::Config {
        governance: principal(1),
        swap: principal(2),
        root: principal(3),
        token: principal(4),
        icp: principal(5),
        apps: vec![],
        opens: 1,
        closes: 100,
        pool: 1_000_000 * UNIT,
        reserve: 250_000 * UNIT,
        min_raise: 3 * UNIT,
        min_buyers: 3,
        min_bid: UNIT / 5,
        max_bid: 3 * UNIT,
        cap: 12 * UNIT,
        token_fee: 10_000,
        icp_fee: 12_000,
    })
}

fn grant(id: u64) -> Intent {
    let c = config();
    Intent {
        key: Route::Grant(id),
        ledger: c.token,
        from: vec![],
        to: principal(7),
        sub: vec![],
        gross: UNIT,
        fee: c.token_fee,
        deadline: u64::MAX,
    }
}

const CREATED: u64 = 171 * SECOND + 15;

fn hold(id: u64, flow: Flow, intent: Intent, paired: bool) -> Command {
    let cfg = config();
    let sender = match intent.key {
        Route::Fund(_) | Route::Sweep(_) | Route::Refund(..) | Route::Residue => cfg.swap,
        _ => cfg.governance,
    };
    Command::Hold {
        id,
        flow,
        cfg,
        sender,
        intent,
        paired,
        now_ns: CREATED,
    }
}

fn recorded(cmd: Command) -> Result<u64, String> {
    root::with(|app| app.funds().dispatch(app.audit(), &cmd))
}

fn length() -> u64 {
    root::read(|app| Ok(app.history().stats(3)?.unwrap().next_index))
}

fn get(id: u64) -> Entry {
    root::read(|app| app.funds().get(id)).unwrap()
}

fn retry(id: u64, now_ns: u64) -> Result<Entry, String> {
    root::with(|app| app.funds().retry(app.audit(), id, now_ns))
}

fn finish(id: u64, flow: Flow, block: Option<u64>) -> Result<Entry, String> {
    root::with(|app| app.funds().finish(app.audit(), id, flow, block))
}

#[test]
fn recorded_retry_keeps_request_and_only_positive_evidence_can_close() {
    root::reset_for_graph(config());
    let flow = Flow::Payment(12);
    recorded(hold(1, flow, grant(91), false)).unwrap();
    assert!(
        recorded(Command::Retry {
            id: 1,
            now_ns: CREATED + BACKOFF_NS
        })
        .is_err()
    );
    let first = get(1);
    assert_eq!(first.bytes, ledger::encode(&first.payment).unwrap());
    assert_eq!(first.payment.created_at_time, CREATED);
    assert_eq!(first.payment.attempts, 1);
    // A key and execution are independently unique, even before a receipt.
    assert!(recorded(hold(2, flow, grant(92), false)).is_err());
    assert!(recorded(hold(2, Flow::Payment(13), grant(91), false)).is_err());
    assert!(retry(1, CREATED - 1).is_err());
    assert!(retry(1, CREATED + BACKOFF_NS - 1).is_err());
    assert_eq!(get(1), first);
    assert_eq!(length(), 1);
    let mut second = first.clone();
    second.payment.attempts += 1;
    second.payment.last_attempt += BACKOFF_NS;
    assert_eq!(retry(1, CREATED + BACKOFF_NS).unwrap(), second);
    assert_eq!(ledger::encode(&second.payment).unwrap(), first.bytes);
    assert!(finish(1, flow, None).is_err());
    assert!(finish(1, Flow::Payment(13), Some(7)).is_err());
    assert!(
        retry(1, CREATED + REPLAY_WINDOW_NS)
            .unwrap_err()
            .contains("history")
    );
    assert_eq!(length(), 2);
    assert_eq!(get(1), second);
    // A verification started before the retry may finish afterward, provided
    // it authenticates the exact same request and workflow.
    let mut stale = first.clone();
    stale.bytes.push(0);
    assert!(record_verified(&stale, 0).is_err());
    let paid = record_verified(&first, 0).unwrap();
    assert_eq!(paid.payment.attempts, 2);
    assert_eq!(paid.payment.block, Some(0));
    assert_eq!(finish(1, flow, Some(0)).unwrap(), paid);
    assert!(finish(1, flow, Some(4)).is_err());
    assert!(finish(1, flow, None).is_err());
    assert!(retry(1, CREATED + 2 * BACKOFF_NS).is_err());
    assert_eq!(length(), 3);
    assert_eq!(root::read(|app| app.funds().by_execution(12)), Some(paid));
    assert_eq!(root::read(|app| app.funds().next_id()), 2);
    recorded(hold(2, Flow::Payment(13), grant(92), false)).unwrap();
    assert!(finish(2, Flow::Payment(13), Some(0)).is_err());
    assert_eq!(length(), 4);
    assert_eq!(get(2).payment.block, None);
}

#[test]
fn a_conclusive_refusal_needs_new_execution_and_identical_terms() {
    root::reset_for_graph(config());
    let first = Flow::Payment(7);
    let second = Flow::Payment(8);
    let intent = Intent {
        deadline: 500,
        ..grant(6)
    };
    recorded(hold(1, first, intent.clone(), false)).unwrap();
    let declined = finish(1, first, None).unwrap();
    assert!(declined.payment.failed);
    assert!(finish(1, first, Some(8)).is_err());
    let mut changed = intent.clone();
    changed.to = principal(8);
    assert!(recorded(hold(2, second, changed, false)).is_err());
    assert!(recorded(hold(2, first, intent.clone(), false)).is_err());
    recorded(hold(2, second, intent.clone(), false)).unwrap();
    let replacement = get(2);
    assert_ne!(replacement.payment.memo, declined.payment.memo);
    assert_eq!(
        root::read(|app| app.funds().lookup(intent.key)),
        Some(replacement)
    );
    assert_eq!(
        root::read(|app| app.funds().by_execution(7)),
        Some(declined)
    );
    assert!(retry(2, 500 * SECOND).is_err());
    assert!(retry(2, 500 * SECOND - 1).is_ok());
    assert!(finish(2, second, Some(8)).is_ok());
}

#[test]
fn only_a_confirmed_buyer_allocation_can_consume_its_sweep_reservation() {
    let c = config();
    root::reset_for_role(c.clone(), c.swap);
    let owner = principal(20);
    let flow = Flow::Settlement(9);
    let fund = Intent {
        key: Route::Fund(owner),
        to: c.governance,
        sub: ledger::staking(owner),
        ..grant(1)
    };
    let sweep = |p| Intent {
        key: Route::Sweep(p),
        ledger: c.icp,
        from: ledger::escrow(p),
        to: c.governance,
        fee: c.icp_fee,
        ..grant(1)
    };
    assert!(recorded(hold(1, flow, sweep(owner), false)).is_err());
    assert!(
        recorded(hold(
            1,
            flow,
            Intent {
                sub: ledger::staking(principal(21)),
                ..fund.clone()
            },
            false
        ))
        .is_err()
    );
    let admission = hold(1, flow, fund, false);
    assert_eq!(audit(&admission).2, 3);
    recorded(admission).unwrap();
    assert!(
        recorded(Command::GovernanceRetry {
            id: 1,
            now_ns: CREATED + BACKOFF_NS
        })
        .is_err()
    );
    assert!(recorded(hold(2, flow, sweep(owner), false)).is_err());
    assert!(finish(1, flow, None).is_err());
    finish(1, flow, Some(10)).unwrap();
    assert!(recorded(hold(2, flow, sweep(principal(21)), false)).is_err());
    assert!(recorded(hold(2, Flow::Settlement(8), sweep(owner), false)).is_err());
    let next = hold(2, flow, sweep(owner), false);
    assert_eq!(audit(&next).2, -1);
    recorded(next).unwrap();
    // Two different ledgers may issue the same numeric block.
    finish(2, flow, Some(10)).unwrap();
    assert_eq!(length(), 4);
}

#[test]
fn fee_and_owner_payout_consume_exactly_their_reserved_slots() {
    root::reset_for_graph(config());
    let owner = principal(23);
    let fee = Intent {
        key: Route::Fees(owner, 5),
        to: config().governance,
        from: ledger::staking(owner),
        ..grant(1)
    };
    let payout = Intent {
        key: Route::Disburse(owner, 6),
        to: owner,
        ..fee.clone()
    };
    let first = hold(1, Flow::Payment(20), fee, false);
    assert_eq!(audit(&first).2, 3);
    recorded(first).unwrap();
    finish(1, Flow::Payment(20), Some(52)).unwrap();
    assert!(recorded(hold(2, Flow::Payment(21), payout.clone(), false)).is_err());
    let paired = hold(2, Flow::Payment(21), payout.clone(), true);
    assert_eq!(audit(&paired).2, -1);
    recorded(paired).unwrap();
    finish(2, Flow::Payment(21), None).unwrap();
    assert!(recorded(hold(3, Flow::Payment(22), payout.clone(), true)).is_err());
    recorded(hold(3, Flow::Payment(22), payout, false)).unwrap();
    finish(3, Flow::Payment(22), Some(53)).unwrap();
    assert_eq!(length(), 6);
}

// Exercise the Funds reducer and Rechain together, with unrelated reservations
// occupying the rest of the quota. Only this fixture writes the synthetic load.
// The expected records are (kind, operation, delta) from the public envelope.
fn assert_pair_log(limit: u64, expected: &[(u8, u64, i32)]) {
    use cdk_rsx_rechain::{Disclosure, ReadContext, TransactionRange};
    root::with(|app| {
        let context = ReadContext {
            caller: Principal::anonymous(),
            now_ns: CREATED,
        };
        let page = app
            .history()
            .get_blocks(
                3,
                &[TransactionRange {
                    start: 0,
                    length: 8,
                }],
                &context,
            )?
            .unwrap();
        assert_eq!(page.log_length, expected.len() as u64);
        assert_eq!(page.blocks.len(), expected.len());
        let mut pending = 0u64;
        for (index, (item, &(kind, id, delta))) in page.blocks.iter().zip(expected).enumerate() {
            assert_eq!(item.id, index as u64);
            let Disclosure::Original { payload, .. } = &item.block.disclosure else {
                panic!("missing public Funds record");
            };
            assert_eq!(payload.len(), 50);
            assert_eq!(&payload[..5], b"CIV\x01\x03");
            assert_eq!(payload[5], kind);
            assert_eq!(&payload[6..14], &id.to_be_bytes());
            assert_eq!(&payload[14..18], &delta.to_be_bytes());
            pending = pending.checked_add_signed(i64::from(delta)).unwrap();
            assert!(item.id + 1 + pending <= limit);
        }
        let free = limit - page.log_length - pending;
        assert!(app.audit().available(3, free)?);
        assert!(!app.audit().available(3, free + 1)?);
        Ok(())
    });
}

fn fee_pair(owner: Principal) -> (Intent, Intent) {
    let fee = Intent {
        key: Route::Fees(owner, 1),
        from: ledger::staking(owner),
        to: config().governance,
        ..grant(1)
    };
    let payout = Intent {
        key: Route::Disburse(owner, 2),
        to: owner,
        ..fee.clone()
    };
    (fee, payout)
}

#[test]
fn paired_fee_admission_needs_four_slots_and_decline_frees_two_for_another_owner() {
    let (a, _) = fee_pair(principal(21));
    let (b, payout) = fee_pair(principal(22));
    let first = Flow::Payment(10);
    let second = Flow::Payment(11);
    root::reset_for_graph(config());
    root::with(|app| app.audit().leave_funds_room(7));
    assert_eq!(recorded(hold(1, first, a, false)), Ok(0));
    let next = || recorded(hold(2, second, b.clone(), false));
    assert!(next().unwrap_err().contains("history full"));
    assert_eq!(root::read(|app| app.funds().next_id()), 2);
    assert_eq!(root::read(|app| app.funds().lookup(b.key)), None);
    assert_pair_log(7, &[(1, 1, 3)]);
    assert!(finish(1, first, None).unwrap().payment.failed);
    assert_pair_log(7, &[(1, 1, 3), (4, 1, -3)]);
    assert_eq!(next(), Ok(2));
    assert!(finish(2, second, Some(9)).is_ok());
    assert_eq!(recorded(hold(3, Flow::Payment(12), payout, true)), Ok(4));
    assert!(finish(3, Flow::Payment(12), None).unwrap().payment.failed);
    assert_pair_log(
        7,
        &[
            (1, 1, 3),
            (4, 1, -3),
            (1, 2, 3),
            (3, 2, -1),
            (1, 3, -1),
            (4, 3, -1),
        ],
    );
}

#[test]
fn paired_fee_payouts_survive_full_history_in_reverse_order() {
    root::reset_for_graph(config());
    root::with(|app| app.audit().leave_funds_room(8));
    let (fee_a, payout_a) = fee_pair(principal(21));
    let (fee_b, payout_b) = fee_pair(principal(22));
    let [a, b, pay_b, pay_a] = [10, 11, 12, 13].map(Flow::Payment);
    assert_eq!(recorded(hold(1, a, fee_a, false)), Ok(0));
    assert_eq!(recorded(hold(2, b, fee_b, false)), Ok(1));
    let before = get(1);
    assert!(
        retry(1, CREATED + BACKOFF_NS)
            .unwrap_err()
            .contains("history full")
    );
    assert_eq!(get(1), before);
    let outsider = fee_pair(principal(23)).1;
    assert!(
        recorded(hold(3, pay_b, outsider.clone(), false))
            .unwrap_err()
            .contains("history full")
    );
    assert_pair_log(8, &[(1, 1, 3), (1, 2, 3)]);
    let fee = finish(1, a, Some(5)).unwrap();
    assert!(
        finish(2, b, Some(5))
            .unwrap_err()
            .contains("already credited")
    );
    assert_eq!(get(2).payment.block, None);
    finish(2, b, Some(6)).unwrap();
    assert!(
        recorded(hold(3, pay_b, outsider, true))
            .unwrap_err()
            .contains("unmatched fee")
    );
    let mut redirected = payout_b.clone();
    redirected.to = payout_a.to;
    assert!(
        recorded(hold(3, pay_b, redirected, true))
            .unwrap_err()
            .contains("unauthorized")
    );
    assert_eq!(finish(1, a, Some(5)).unwrap(), fee);
    assert_pair_log(8, &[(1, 1, 3), (1, 2, 3), (3, 1, -1), (3, 2, -1)]);
    assert_eq!(recorded(hold(3, pay_b, payout_b.clone(), true)), Ok(4));
    assert_eq!(recorded(hold(4, pay_a, payout_a.clone(), true)), Ok(5));
    assert!(finish(4, pay_b, Some(7)).is_err());
    assert_eq!(finish(3, pay_b, Some(7)).unwrap().key, payout_b.key);
    assert_eq!(finish(4, pay_a, Some(8)).unwrap().key, payout_a.key);
    assert_pair_log(
        8,
        &[
            (1, 1, 3),
            (1, 2, 3),
            (3, 1, -1),
            (3, 2, -1),
            (1, 3, -1),
            (1, 4, -1),
            (3, 3, -1),
            (3, 4, -1),
        ],
    );
}

#[test]
fn paired_sweeps_cannot_exchange_buyers_at_full_history() {
    let c = config();
    root::reset_for_role(c.clone(), c.swap);
    root::with(|app| app.audit().leave_funds_room(8));
    let [a, b] = [21, 22].map(principal);
    let [first, second] = [9, 10].map(Flow::Settlement);
    let fund = |owner| Intent {
        key: Route::Fund(owner),
        to: c.governance,
        sub: ledger::staking(owner),
        ..grant(1)
    };
    let sweep = |owner| Intent {
        key: Route::Sweep(owner),
        ledger: c.icp,
        from: ledger::escrow(owner),
        to: c.governance,
        fee: c.icp_fee,
        ..grant(1)
    };
    assert_eq!(recorded(hold(1, first, fund(a), false)), Ok(0));
    assert_eq!(recorded(hold(2, second, fund(b), false)), Ok(1));
    assert!(finish(2, second, None).is_err());
    finish(2, second, Some(7)).unwrap();
    finish(1, first, Some(8)).unwrap();
    // Both buyers have a valid receipt and the same amount. The settlement
    // execution still has to match the owner of the debited escrow.
    assert!(
        recorded(hold(3, first, sweep(b), false))
            .unwrap_err()
            .contains("matching funding receipt")
    );
    assert_eq!(root::read(|app| app.funds().lookup(Route::Sweep(b))), None);
    assert_pair_log(8, &[(1, 1, 3), (1, 2, 3), (3, 2, -1), (3, 1, -1)]);
    assert_eq!(recorded(hold(3, second, sweep(b), false)), Ok(4));
    assert_eq!(recorded(hold(4, first, sweep(a), false)), Ok(5));
    assert_eq!(finish(4, first, Some(7)).unwrap().key, Route::Sweep(a));
    assert!(finish(3, second, Some(7)).is_err());
    assert_eq!(finish(3, second, Some(8)).unwrap().key, Route::Sweep(b));
    assert_pair_log(
        8,
        &[
            (1, 1, 3),
            (1, 2, 3),
            (3, 2, -1),
            (3, 1, -1),
            (1, 3, -1),
            (1, 4, -1),
            (3, 4, -1),
            (3, 3, -1),
        ],
    );
}

#[test]
fn route_checks_reject_wrong_subaccount_role_fee_or_owner() {
    let c = config();
    let owner = principal(17);
    let refund = Intent {
        key: Route::Refund(owner, 1),
        ledger: c.icp,
        from: ledger::escrow(owner),
        to: owner,
        fee: c.icp_fee,
        ..grant(1)
    };
    assert!(refund.validate(&c, c.swap, CREATED).is_ok());
    assert!(refund.validate(&c, c.governance, CREATED).is_err());
    for bad in [
        Intent {
            to: principal(18),
            ..refund.clone()
        },
        Intent {
            from: ledger::staking(owner),
            ..refund.clone()
        },
        Intent {
            ledger: c.token,
            fee: c.token_fee,
            ..refund.clone()
        },
        Intent {
            fee: c.icp_fee + 1,
            ..refund.clone()
        },
        Intent {
            gross: c.icp_fee,
            ..refund.clone()
        },
        Intent {
            sub: vec![0; 32],
            ..refund
        },
    ] {
        assert!(bad.validate(&c, c.swap, CREATED).is_err());
    }
}

fn mint(request: u64) -> Intent {
    Intent {
        key: Route::Maturity(8, request),
        from: ledger::mint(),
        sub: vec![7; 32],
        fee: 0,
        ..grant(1)
    }
}

fn book(intent: Intent) -> Result<(), String> {
    root::with(|app| app.funds().book_maturity(app.audit(), &config(), intent))
}

#[test]
fn maturity_booking_reserves_one_pair_for_its_exact_account() {
    let c = config();
    let intent = mint(1);
    let first = Flow::Payment(12);
    let second = Flow::Payment(13);
    root::reset_for_graph(c.clone());
    let limit = crate::audit::FUNDS_EXIT_SLOTS + 3;
    root::with(|app| app.audit().leave_funds_room(limit));
    assert!(recorded(hold(1, first, intent.clone(), false)).is_err());
    assert!(book(grant(1)).is_err());
    book(intent.clone()).unwrap();
    // Two specific future records and the general exit floor are protected.
    assert!(book(mint(2)).is_err());
    assert_eq!(length(), 1);
    assert_eq!(root::read(|app| app.funds().required_slots(intent.key)), 0);
    for changed in [
        Intent {
            to: principal(8),
            ..intent.clone()
        },
        Intent {
            sub: vec![8; 32],
            ..intent.clone()
        },
        Intent {
            gross: UNIT + 1,
            ..intent.clone()
        },
        mint(2),
    ] {
        assert!(recorded(hold(1, first, changed, true)).is_err());
    }
    recorded(hold(1, first, intent.clone(), true)).unwrap();
    let held = get(1);
    assert!(matches_payment(&intent, &held.payment));
    assert!(held.valid_route(&c));
    assert_eq!(held.payment.net().unwrap(), intent.gross);
    assert!(recorded(hold(2, second, intent.clone(), true)).is_err());
    finish(1, first, Some(99)).unwrap();
    assert!(recorded(hold(2, second, intent, false)).is_err());
    assert_pair_log(limit, &[(5, 0, 2), (1, 1, -1), (3, 1, -1)]);
}

#[test]
fn a_declined_mint_can_retry_only_with_original_terms_and_fresh_capacity() {
    root::reset_for_graph(config());
    let intent = mint(2);
    let first = Flow::Payment(12);
    let next = Flow::Payment(13);
    book(intent.clone()).unwrap();
    assert!(book(intent.clone()).is_err());
    recorded(hold(1, first, intent.clone(), true)).unwrap();
    finish(1, first, None).unwrap();
    assert!(book(intent.clone()).is_err());
    assert_eq!(root::read(|app| app.funds().required_slots(intent.key)), 2);
    let changed = Intent {
        sub: vec![10; 32],
        ..intent.clone()
    };
    assert!(recorded(hold(2, next, changed, false)).is_err());
    assert!(recorded(hold(2, next, intent.clone(), true)).is_err());
    recorded(hold(2, next, intent, false)).unwrap();
    let held = get(2);
    // An unanswered attempt keeps the same encoded bytes, even after retry.
    assert_eq!(retry(2, CREATED + BACKOFF_NS).unwrap().bytes, held.bytes);
    assert!(finish(2, next, None).is_err());
    let paid = record_verified(&held, 100).unwrap();
    assert_eq!(paid.payment.block, Some(100));
    assert_eq!(length(), 6);
}

#[test]
fn split_and_exit_routes_cannot_impersonate_issuance() {
    let c = config();
    let owner = principal(7);
    let child = ledger::child(owner, 5);
    let split = Intent {
        key: Route::Split(owner, 5),
        from: ledger::staking(owner),
        to: c.governance,
        sub: child.clone(),
        gross: crate::types::MIN_STAKE + c.token_fee,
        ..grant(1)
    };
    let allowed = |i: &Intent| i.validate(&c, c.governance, CREATED).is_ok();
    assert!(allowed(&split));
    assert!(split.validate(&c, c.swap, CREATED).is_err());
    assert!(!allowed(&Intent {
        gross: split.gross - 1,
        ..split.clone()
    }));
    assert!(!allowed(&Intent {
        key: Route::Split(owner, 6),
        ..split.clone()
    }));
    assert!(!allowed(&Intent {
        from: child.clone(),
        ..split.clone()
    }));
    let pay = Intent {
        key: Route::ChildPay(4, 1),
        from: child.clone(),
        ..grant(1)
    };
    let chosen = Intent {
        key: Route::PrimaryPay(owner, 1),
        from: ledger::staking(owner),
        to: principal(8),
        sub: vec![8; 32],
        ..grant(1)
    };
    for intent in [pay.clone(), chosen.clone(), mint(1)] {
        assert!(allowed(&intent));
        for bad in [
            Intent {
                to: c.governance,
                sub: vec![],
                ..intent.clone()
            },
            Intent {
                to: c.governance,
                sub: ledger::mint(),
                ..intent.clone()
            },
            Intent {
                to: Principal::anonymous(),
                ..intent.clone()
            },
            Intent {
                sub: vec![0; 32],
                ..intent.clone()
            },
            Intent {
                sub: vec![7; 31],
                ..intent.clone()
            },
        ] {
            assert!(!allowed(&bad));
        }
    }
    let threshold = (100 * c.token_fee).div_ceil(95);
    assert!(allowed(&Intent {
        gross: threshold,
        ..mint(1)
    }));
    assert!(!allowed(&Intent {
        gross: threshold - 1,
        ..mint(1)
    }));
    assert!(!allowed(&Intent {
        ledger: c.icp,
        ..mint(1)
    }));
    assert!(!allowed(&Intent {
        from: child,
        ..mint(1)
    }));
    assert!(!allowed(&Intent {
        fee: c.token_fee,
        ..mint(1)
    }));
    for intent in [split, chosen, pay, grant(2)] {
        for fee in [0, c.token_fee] {
            assert!(!allowed(&Intent {
                from: ledger::mint(),
                fee,
                ..intent.clone()
            }));
        }
    }
}

#[test]
fn child_fee_reservations_cannot_cross_neurons_or_sources() {
    let c = config();
    root::reset_for_graph(c.clone());
    root::with(|app| app.audit().leave_funds_room(4));
    let fee = Intent {
        key: Route::ChildFees(4, 1),
        from: ledger::child(principal(21), 3),
        to: c.governance,
        ..grant(1)
    };
    let pay = Intent {
        key: Route::ChildPay(4, 2),
        to: principal(8),
        sub: vec![2; 32],
        ..fee.clone()
    };
    let first = Flow::Payment(1);
    let second = Flow::Payment(2);
    recorded(hold(1, first, fee, false)).unwrap();
    finish(1, first, Some(12)).unwrap();
    for changed in [
        Intent {
            key: Route::ChildPay(5, 2),
            ..pay.clone()
        },
        Intent {
            from: ledger::child(principal(21), 4),
            ..pay.clone()
        },
        Intent {
            key: Route::ChildExtra(4, 2),
            sub: vec![],
            ..pay.clone()
        },
    ] {
        assert!(recorded(hold(2, second, changed, true)).is_err());
    }
    recorded(hold(2, second, pay, true)).unwrap();
    finish(2, second, Some(13)).unwrap();
    assert_pair_log(4, &[(1, 1, 3), (3, 1, -1), (1, 2, -1), (3, 2, -1)]);
}

#[test]
fn legacy_and_explicit_primary_payout_share_a_single_generation() {
    let owner = principal(8);
    let (fee, default) = fee_pair(owner);
    let explicit = Intent {
        key: Route::PrimaryPay(owner, 2),
        to: principal(9),
        ..default.clone()
    };
    for (first, other) in [(default.clone(), explicit.clone()), (explicit, default)] {
        root::reset_for_graph(config());
        recorded(hold(1, Flow::Payment(1), fee.clone(), false)).unwrap();
        finish(1, Flow::Payment(1), Some(7)).unwrap();
        recorded(hold(2, Flow::Payment(2), first, true)).unwrap();
        finish(2, Flow::Payment(2), Some(8)).unwrap();
        for paired in [true, false] {
            assert!(recorded(hold(3, Flow::Payment(3), other.clone(), paired)).is_err());
        }
        assert_eq!(length(), 4);
    }
}

#[test]
fn v1_indexes_and_postcard_bytes_survive_conversion_and_new_writes() {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let owner = principal(12);
    let routes = [
        Route::Refund(owner, 3),
        Route::Disburse(owner, 3),
        Route::Fees(owner, 3),
        Route::Extra(owner, 3),
        Route::Grant(5),
        Route::Residue,
        Route::Fund(owner),
        Route::Sweep(owner),
    ];
    for (ordinal, route) in routes.into_iter().enumerate() {
        let v1 = postcard::to_allocvec(&route.original().unwrap()).unwrap();
        assert_eq!(v1[0], ordinal as u8);
        assert_eq!(postcard::to_allocvec(&route).unwrap(), v1);
        assert_eq!(postcard::from_bytes::<Route>(&v1).unwrap(), route);
    }
    let mut old = memory::v1::Data::default();
    let flow = Flow::Payment(8);
    let (fee, default) = fee_pair(owner);
    let p = Payment {
        id: 1,
        ledger: fee.ledger,
        sender: config().governance,
        from: fee.from.clone(),
        to: fee.to,
        sub: fee.sub.clone(),
        gross: fee.gross,
        fee: fee.fee,
        memo: memo(1),
        created_at_time: CREATED,
        attempts: 1,
        last_attempt: CREATED,
        block: Some(9),
        failed: false,
    };
    // These are the V1 fields in the original serialized order. The
    // conversion must preserve the exact bytes without a decoder loop.
    let bytes = ledger::encode(&p).unwrap();
    let legacy = (Key::Fees(owner, 1), flow, p, bytes, fee.deadline);
    old.records.insert(1, pack(&legacy));
    old.last_id = 1;
    old.first.insert(flow, 1);
    old.latest.insert(legacy.0, 1);
    old.receipts.insert((fee.ledger, 9), 1);
    let mut data = Data::from(old);
    let old_entry = data.lookup(fee.key).unwrap();
    assert_eq!(
        postcard::to_allocvec(&legacy).unwrap(),
        postcard::to_allocvec(&old_entry).unwrap()
    );
    assert!(old_entry.valid_route(&config()));
    assert_eq!(data.first.get(&flow), Some(&1));
    assert!(data.paired(default.key));
    let chosen = Intent {
        key: Route::PrimaryPay(owner, 2),
        to: principal(9),
        ..default
    };
    let second = Flow::Payment(9);
    let admission = hold(2, second, chosen.clone(), true);
    let plan = decide(&data, &admission).unwrap();
    apply(&mut data, plan);
    assert!(data.lookup(chosen.key).unwrap().matches(&chosen));
    assert_eq!(data.lookup(fee.key), Some(old_entry));
    assert!(
        decide(
            &data,
            &Command::Finish {
                id: 2,
                key: chosen.key,
                flow: second,
                block: Some(9)
            }
        )
        .is_err()
    );
}

#[test]
fn no_grant_or_payout_can_burn_tokens_at_either_issuer() {
    let c = config();
    for intent in [
        grant(1),
        Intent {
            ledger: c.icp,
            fee: c.icp_fee,
            ..grant(2)
        },
        Intent {
            key: Route::ChildPay(3, 1),
            from: ledger::child(principal(21), 17),
            ..grant(3)
        },
        mint(3),
    ] {
        for (to, sub) in [
            (ledger::fixed_issuer(), vec![]),
            (c.governance, ledger::mint()),
        ] {
            let burned = Intent {
                to,
                sub,
                ..intent.clone()
            };
            assert!(burned.validate(&c, c.governance, CREATED).is_err());
        }
    }
}

#[test]
fn protected_grants_cannot_create_a_hold_or_retry_but_preserve_historical_evidence() {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut c = config();
    let index = principal(19);
    c.index = Some(index);
    for (ledger, fee) in [(c.icp, c.icp_fee), (c.token, c.token_fee)] {
        for to in [c.root, c.swap, c.governance, c.icp, c.token, index] {
            let intent = Intent {
                ledger,
                fee,
                to,
                ..grant(1)
            };
            assert!(intent.validate(&c, c.governance, CREATED).is_err());
            let data = Data::default();
            let flow = Flow::Payment(1);
            let mut request = hold(1, flow, intent, false);
            let Command::Hold { cfg, .. } = &mut request else {
                unreachable!()
            };
            *cfg = c.clone();
            assert!(decide(&data, &request).is_err());
            assert_eq!(data.last_id, 0);
            let mut entry = Entry {
                key: Route::Grant(1),
                flow,
                payment: Payment {
                    id: 1,
                    ledger,
                    sender: c.governance,
                    from: vec![],
                    to,
                    sub: vec![],
                    gross: UNIT,
                    fee,
                    memo: memo(1),
                    created_at_time: CREATED,
                    attempts: 1,
                    last_attempt: CREATED,
                    block: None,
                    failed: false,
                },
                bytes: vec![],
                deadline: u64::MAX,
            };
            entry.bytes = ledger::encode(&entry.payment).unwrap();
            assert!(!entry.valid_route(&c));
            // The old release never allowed a self-transfer to governance.
            let historical = to != c.governance;
            assert_eq!(entry.valid_receipt_route(&c), historical);
            entry.payment.block = Some(6);
            assert_eq!(entry.valid_route(&c), historical);
            entry.payment.memo = memo(2);
            assert!(!entry.valid_receipt_route(&c));
        }
    }
}

fn sale_hold(owner: Principal, execution: u64, slots: u64) -> Entry {
    let c = config();
    root::reset_for_role(c.clone(), c.swap);
    root::with(|app| app.audit().leave_funds_room(slots));
    let intent = Intent {
        key: Route::Fund(owner),
        to: c.governance,
        sub: ledger::staking(owner),
        ..grant(1)
    };
    recorded(hold(1, Flow::Settlement(execution), intent, false)).unwrap();
    get(1)
}

fn check_range(
    entry: &Entry,
    execution: u64,
    tip: u64,
    end: u64,
    start: u64,
    cutoff: Option<u64>,
    now_ns: u64,
) -> Command {
    Command::CheckSettlement {
        id: entry.payment.id,
        execution,
        key: entry.key,
        cfg: config(),
        now_ns,
        evidence: crate::history::exclusion::Exclusion::fixture(
            &entry.payment,
            tip,
            end,
            start,
            cutoff,
        ),
    }
}

#[test]
fn exclusion_is_contiguous_and_can_renew_only_the_same_expired_leg() {
    let room = crate::audit::SWAP_FUNDS_SLOTS + 6;
    let original = sale_hold(principal(21), 12, room);
    let at = CREATED + REPLAY_WINDOW_NS;
    let first = || check_range(&original, 12, 135, 135, 7, None, at);
    for cmd in [
        check_range(&original, 12, 135, 135, 7, None, at - 1),
        check_range(&original, 12, 135, 135, 6, None, at),
        check_range(&original, 12, 135, 134, 7, None, at),
        check_range(&original, 13, 135, 135, 7, None, at),
        check_range(&original, 12, 135, 135, 135, None, at),
    ] {
        assert!(recorded(cmd).is_err());
    }
    assert_eq!(length(), 1);
    recorded(first()).unwrap();
    let cursor = || root::read(|app| app.funds().scan(1));
    assert_eq!(cursor(), Some([CREATED, 135, 7]));
    assert_eq!(get(1), original);
    // Stale pages, a different ledger, skipped boundary and a block
    // exactly at the permitted drift must all preserve the reservation.
    let mut other = original.clone();
    other.payment.ledger = config().icp;
    for cmd in [
        first(),
        check_range(&original, 12, 135, 6, 0, None, at),
        check_range(&original, 12, 136, 7, 0, None, at),
        check_range(&original, 12, 135, 7, 6, Some(CREATED - 60 * SECOND), at),
        check_range(&other, 12, 135, 7, 0, None, at),
    ] {
        assert!(recorded(cmd).is_err());
    }
    assert_eq!(cursor(), Some([CREATED, 135, 7]));
    assert_pair_log(room, &[(1, 1, 3), (7, 1, 0)]);
    let renew = || {
        check_range(
            &original,
            12,
            135,
            7,
            6,
            Some(CREATED - 60 * SECOND - 1),
            at,
        )
    };
    recorded(renew()).unwrap();
    assert_eq!(cursor(), None);
    let mut expected = original.clone();
    expected.payment.attempts += 1;
    expected.payment.created_at_time = at;
    expected.payment.last_attempt = at;
    expected.bytes = ledger::encode(&expected.payment).unwrap();
    assert_eq!(get(1), expected);
    assert!(recorded(renew()).is_err());
    assert!(
        recorded(check_range(
            &original,
            12,
            7,
            7,
            0,
            None,
            at + REPLAY_WINDOW_NS
        ))
        .is_err()
    );
    // An earlier history lookup in flight cannot apply to the renewed bytes.
    assert!(record_verified(&original, 65).is_err());
    assert_eq!(get(1), expected);
    assert!(finish(1, expected.flow, None).is_err());
    assert!(retry(1, at + BACKOFF_NS).is_err()); // protected margin
    record_verified(&expected, 66).unwrap();
    assert_pair_log(room, &[(1, 1, 3), (7, 1, 0), (8, 1, 0), (3, 1, -1)]);
}

#[test]
fn receipt_during_exclusion_clears_the_cursor_and_blocks_any_renewal() {
    let room = crate::audit::SWAP_FUNDS_SLOTS + 6;
    let original = sale_hold(principal(22), 9, room);
    let at = CREATED + REPLAY_WINDOW_NS;
    recorded(check_range(&original, 9, 10, 10, 2, None, at)).unwrap();
    let end = check_range(&original, 9, 10, 2, 0, None, at);
    record_verified(&original, 1).unwrap();
    assert!(recorded(end).is_err());
    assert_eq!(get(1).payment.block, Some(1));
    assert_eq!(root::read(|app| app.funds().scan(1)), None);
    assert_pair_log(room, &[(1, 1, 3), (7, 1, 0), (3, 1, -1)]);
}

#[test]
fn no_history_scan_can_displace_a_reserved_receipt_or_refresh_a_grant() {
    for slots in [4, crate::audit::SWAP_FUNDS_SLOTS + 4] {
        let old = sale_hold(principal(28), 9, slots);
        for start in [0, 1] {
            let cmd = check_range(&old, 9, 10, 10, start, None, CREATED + REPLAY_WINDOW_NS);
            assert!(recorded(cmd).unwrap_err().contains("history full"));
            assert_eq!(get(1), old);
        }
        finish(1, old.flow, Some(0)).unwrap();
        assert_pair_log(slots, &[(1, 1, 3), (3, 1, -1)]);
    }
    root::reset_for_graph(config());
    recorded(hold(1, Flow::Payment(9), grant(91), false)).unwrap();
    let old = get(1);
    let cmd = check_range(&old, 9, 10, 10, 0, None, CREATED + REPLAY_WINDOW_NS);
    assert!(recorded(cmd).unwrap_err().contains("route"));
    assert_eq!(get(1), old);
    assert_eq!(length(), 1);
}

#[test]
fn merge_and_payout_book_independent_pairs_and_refusal_consumes_merge_authority() {
    let c = config();
    root::reset_for_graph(c.clone());
    let delayed = mint(1);
    let intent = Intent {
        key: Route::merge(8, 1),
        to: c.governance,
        sub: ledger::staking(principal(8)),
        ..mint(1)
    };
    assert_ne!(intent.key, delayed.key);
    assert!(
        recorded(Command::BookMerge {
            cfg: c.clone(),
            intent: delayed.clone()
        })
        .is_err()
    );
    assert!(
        recorded(Command::BookMaturity {
            cfg: c.clone(),
            intent: intent.clone()
        })
        .is_err()
    );
    for bad in [
        Intent {
            key: delayed.key,
            ..intent.clone()
        },
        Intent {
            key: intent.key,
            ..delayed.clone()
        },
        Intent {
            sub: ledger::mint(),
            ..intent.clone()
        },
        Intent {
            sub: vec![],
            ..intent.clone()
        },
        Intent {
            gross: c.token_fee,
            ..intent.clone()
        },
        Intent {
            key: Route::Maturity(MERGE_DOMAIN | 8, 0),
            ..intent.clone()
        },
        Intent {
            key: Route::Maturity(MERGE_DOMAIN | 10001, 1),
            ..intent.clone()
        },
    ] {
        assert!(book(bad).is_err());
    }
    book(delayed.clone()).unwrap();
    book(intent.clone()).unwrap();
    let flow = Flow::Payment(1);
    let changed = Intent {
        sub: ledger::staking(principal(9)),
        ..intent.clone()
    };
    assert!(recorded(hold(1, flow, changed, true)).is_err());
    recorded(hold(1, flow, intent.clone(), true)).unwrap();
    finish(1, flow, None).unwrap();
    assert!(recorded(hold(2, Flow::Payment(2), intent.clone(), false)).is_err());
    assert!(book(intent).is_err());
    recorded(hold(2, Flow::Payment(2), delayed, true)).unwrap();
    finish(2, Flow::Payment(2), Some(78)).unwrap();
}

fn check_exit(entry: &Entry, execution: u64, end: u64, start: u64, now_ns: u64) -> Command {
    Command::CheckWithdrawal {
        id: entry.payment.id,
        execution,
        key: entry.key,
        cfg: config(),
        now_ns,
        evidence: crate::history::exclusion::Exclusion::fixture(
            &entry.payment,
            135,
            end,
            start,
            None,
        ),
    }
}

#[test]
fn withdrawal_scans_bind_the_generation_and_release_exactly_the_held_slots() {
    let owner = principal(19);
    let at = CREATED + REPLAY_WINDOW_NS;
    for (intent, delta) in [(fee_pair(owner).0, 3), (fee_pair(owner).1, 1)] {
        let c = config();
        root::reset_for_graph(c);
        let room = crate::audit::FUNDS_EXIT_SLOTS + 8;
        root::with(|app| app.audit().leave_funds_room(room));
        let flow = Flow::Payment(12);
        recorded(hold(1, flow, intent, false)).unwrap();
        let held = retry(1, CREATED + BACKOFF_NS).unwrap();
        assert!(finish(1, flow, None).is_err());
        let mut wrong = held.clone();
        wrong.payment.created_at_time += 1;
        for cmd in [
            check_exit(&held, 12, 135, 7, at - 1),
            check_exit(&held, 13, 135, 7, at),
            check_exit(&wrong, 12, 135, 7, at),
            check_exit(&held, 12, 135, 6, at),
            check_exit(&held, 12, 7, 0, at),
        ] {
            assert!(recorded(cmd).is_err());
        }
        let cursor = || root::read(|app| app.funds().scan(1));
        assert_eq!(cursor(), None);
        recorded(check_exit(&held, 12, 135, 7, at)).unwrap();
        assert!(recorded(check_exit(&held, 12, 6, 0, at)).is_err());
        assert_eq!(cursor(), Some([CREATED, 135, 7]));
        assert_eq!(get(1), held);
        recorded(check_exit(&held, 12, 7, 0, at)).unwrap();
        assert_eq!(cursor(), None);
        let mut declined = held.clone();
        declined.payment.failed = true;
        assert_eq!(get(1), declined);
        assert!(recorded(check_exit(&held, 12, 7, 0, at)).is_err());
        assert!(retry(1, at).is_err());
        assert!(finish(1, flow, Some(12)).is_err());
        assert_eq!(finish(1, flow, None).unwrap(), declined);
        assert_pair_log(
            room,
            &[(1, 1, delta), (6, 1, 0), (12, 1, 0), (13, 1, -delta)],
        );
    }
}

#[test]
fn receipt_wins_over_stale_exit_pages_and_scans_cannot_use_protected_room() {
    for room in [2, crate::audit::FUNDS_EXIT_SLOTS + 3] {
        root::reset_for_graph(config());
        root::with(|app| app.audit().leave_funds_room(room));
        let flow = Flow::Payment(13);
        recorded(hold(1, flow, fee_pair(principal(21)).1, false)).unwrap();
        let held = get(1);
        let at = CREATED + REPLAY_WINDOW_NS;
        let searched = recorded(check_exit(&held, 13, 135, 7, at));
        if room == 2 {
            assert!(searched.unwrap_err().contains("history full"));
        } else {
            searched.unwrap();
        }
        let paid = finish(1, flow, Some(12)).unwrap();
        assert_eq!(root::read(|app| app.funds().scan(1)), None);
        assert!(recorded(check_exit(&held, 13, 7, 0, at)).is_err());
        assert_eq!(get(1), paid);
        assert_eq!(paid.payment.block, Some(12));
        assert!(!paid.payment.failed);
    }
    root::reset_for_graph(config());
    recorded(hold(1, Flow::Payment(13), grant(99), false)).unwrap();
    let held = get(1);
    assert!(recorded(check_exit(&held, 13, 135, 7, CREATED + REPLAY_WINDOW_NS)).is_err());
    assert_eq!(get(1), held);
}

#[test]
fn new_index_rejects_unrecoverable_service_payments_without_consulting_history() {
    let mut c = config();
    let index = principal(19);
    c.index = Some(index);
    for intent in [
        grant(1),
        Intent {
            key: Route::ChildPay(3, 1),
            from: ledger::child(principal(21), 17),
            ..grant(3)
        },
        mint(3),
    ] {
        for sub in [vec![], vec![3; 32]] {
            let payment = Intent {
                to: index,
                sub,
                ..intent.clone()
            };
            let err = payment.validate(&c, c.governance, CREATED).unwrap_err();
            assert!(err.starts_with("protected"));
        }
    }
}

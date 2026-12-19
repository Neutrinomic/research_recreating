use super::*;
use cdk_rsx_rechain::block;

fn user(id: u8) -> Principal {
    Principal::from_slice(&[id, 1])
}
fn setup() -> Action {
    Action::Configure {
        ledgers: [user(10), user(11)],
        fees: [2, 3],
    }
}
fn request(id: u64, route: u8, amount: u64) -> Terms {
    Terms {
        id,
        route,
        amount,
        zero_for_one: true,
        fees: [2, 3],
        expires: 1000,
        partial: route <= PULL,
        ..Default::default()
    }
}
fn admit(t: Terms) -> Action {
    Action::Admit {
        owner: user(1),
        terms: t,
        now: 1,
        execution: t.id,
    }
}
fn assigned(slot: u32, leg: u8) -> Action {
    Action::Assign {
        slot,
        leg,
        execution: 10 + leg as u64,
    }
}
fn dispatch(slot: u32, leg: u8, execution: u64) -> Action {
    Action::Send {
        slot,
        leg,
        execution,
        now: 2,
        args: vec![0xff; 1024],
    }
}
fn resolve(slot: u32, leg: u8, execution: u64, verdict: u8) -> Action {
    Action::Finish {
        slot,
        leg,
        execution,
        verdict,
        block: u64::from(slot) * 3 + u64::from(leg),
        now: 3,
    }
}

fn run(d: &mut Data, e: Action) {
    let delta = decide(d, &e).unwrap();
    apply(d, delta);
}

#[test]
fn replay_every_receipt_order_and_disposition() {
    for output in [PAID, RELEASED] {
        for refund in [PAID, RELEASED] {
            for first in [1u8, 2] {
                let mut d = Data::empty();
                let mut replay = Data::empty();
                let mut physical = [2996u64; 2];
                let outcomes = [0, output, refund];
                let mut actions = vec![
                    setup(),
                    admit(request(1, PULL, 4000)),
                    dispatch(0, 0, 1),
                    resolve(0, 0, 1, PAID),
                ];
                for i in [1, 2] {
                    actions.extend([assigned(0, i), dispatch(0, i, 10 + i as u64)]);
                }
                actions.extend([
                    resolve(0, first, 10 + first as u64, outcomes[first as usize]),
                    resolve(
                        0,
                        3 - first,
                        13 - first as u64,
                        outcomes[(3 - first) as usize],
                    ),
                ]);
                for e in actions {
                    // Replay immutable recorded bytes on an independent projection.
                    let bytes = block::encode(&e).unwrap();
                    assert!(bytes.len() <= 2048);
                    run(&mut replay, block::decode(&bytes).unwrap());
                    run(&mut d, e.clone());
                    assert_eq!(d.accounts, replay.accounts);
                    assert_eq!(d.rows, replay.rows);
                    assert_eq!(d.market, replay.market);
                    assert_eq!(d.inventory, replay.inventory);
                    if let Action::Finish { leg, verdict, .. } = e {
                        if verdict == PAID {
                            match leg {
                                0 => physical[0] += 4000,
                                1 => physical[1] -= 2995,
                                _ => physical[0] -= 985,
                            }
                        }
                        assert_eq!(decide(&d, &e).err(), Some(INVALID));
                    }
                    let mut expected = d.inventory;
                    for i in 0..2 {
                        if d.accounts.is_empty() {
                            break;
                        }
                        expected[i] += d.accounts[0].available[i];
                        let payment = d.rows[&0].legs[2 - i];
                        if matches!(payment.state, SENT | RESERVED) {
                            expected[i] += payment.gross;
                        }
                    }
                    assert_eq!(physical, expected);
                }
                assert!(d.rows[&0].settled());
                assert_eq!(
                    d.accounts[0].available,
                    [
                        if refund == PAID { 0 } else { 985 },
                        if output == PAID { 0 } else { 2995 }
                    ]
                );
            }
        }
    }
}

#[test]
fn reservation_beats_competing_withdrawal_and_stale_worker() {
    let mut d = Data::empty();
    for action in [
        setup(),
        admit(request(1, DEPOSIT_FROM, 100)),
        dispatch(0, 0, 1),
        resolve(0, 0, 1, PAID),
        admit(request(2, PULL, 4000)),
        dispatch(1, 0, 2),
        resolve(1, 0, 2, PAID),
        assigned(1, 2),
    ] {
        run(&mut d, action);
    }
    assert_eq!(
        decide(&d, &admit(request(3, WITHDRAW, 101))).err(),
        Some(INSUFFICIENT)
    );
    run(&mut d, admit(request(3, WITHDRAW, 100)));
    assert_eq!(d.rows[&1].legs[2].gross, 985);
    run(&mut d, Action::Mode(user(3), 2));
    run(&mut d, Action::Mode(user(3), 0));
    assert_eq!(decide(&d, &dispatch(1, 2, 12)).err(), Some(POLICY));
    run(&mut d, resolve(1, 2, 12, NO_SEND));
    run(
        &mut d,
        Action::Assign {
            slot: 1,
            leg: 2,
            execution: 42,
        },
    );
    assert_eq!(decide(&d, &dispatch(1, 2, 12)).err(), Some(POLICY));
    run(&mut d, dispatch(1, 2, 42));
    assert_eq!(decide(&d, &resolve(1, 2, 42, NO_SEND)).err(), Some(INVALID));
    run(&mut d, Action::Mode(user(3), 2));
    run(&mut d, resolve(1, 2, 42, PAID));
    assert_eq!(d.accounts[0].available, [0; 2]);
}

#[test]
fn full_book_allows_replay_and_completion() {
    let mut d = Data::empty();
    run(&mut d, setup());
    for id in 1..=GENERAL as u64 {
        run(&mut d, admit(request(id, STAGED, 1000)));
    }
    assert_eq!(
        decide(&d, &admit(request(GENERAL as u64 + 1, PULL, 1000))).err(),
        Some(BUSY)
    );
    assert_eq!(
        decide(&d, &admit(request(GENERAL as u64, STAGED, 1000))).err(),
        Some(OK)
    );
    assert_eq!(
        decide(&d, &admit(request(GENERAL as u64, PULL, 1000))).err(),
        Some(CONFLICT)
    );
    run(&mut d, dispatch(GENERAL as u32 - 1, 0, GENERAL as u64));
    run(&mut d, resolve(GENERAL as u32 - 1, 0, GENERAL as u64, PAID));
    assert_eq!(d.rows[&(GENERAL as u32 - 1)].gross, 996);
    assert_eq!(d.rows[&(GENERAL as u32 - 1)].legs[1].state, RESERVED);
}

#[test]
fn expiry_after_funding_does_not_change_market() {
    let mut d = Data::empty();
    for e in [setup(), admit(request(1, PULL, 1000)), dispatch(0, 0, 1)] {
        run(&mut d, e)
    }
    run(
        &mut d,
        Action::Finish {
            slot: 0,
            leg: 0,
            execution: 1,
            now: 1000,
            verdict: PAID,
            block: 0,
        },
    );
    assert_eq!(d.rows[&0].decision, REFUNDED);
    assert_eq!(d.rows[&0].legs[2].gross, 1000);
    assert_eq!(d.market, amm::Indexed::from_c9(amm::initial()).unwrap());
    assert_eq!(d.inventory, [2996; 2]);
}

#[test]
fn protection_and_fresh_fees_survive_the_old_limits() {
    let mut d = Data::empty();
    assert_eq!(d.inventory, [0; 2]);
    assert_eq!(d.market.active, 0);
    run(&mut d, setup());
    for i in 0..MAX_REPRICINGS {
        let epoch = d.epoch;
        let refresh = Action::Refresh {
            actor: user(3),
            epoch,
            fees: [3 - u64::from(i % 2), 3],
            now: u64::from(i),
        };
        run(&mut d, refresh.clone());
        assert_eq!(decide(&d, &refresh).err(), Some(INVALID));
    }
    assert_eq!(d.policy.repricings, MAX_REPRICINGS);
    assert_eq!(
        decide(
            &d,
            &Action::Refresh {
                actor: user(3),
                epoch: d.epoch,
                fees: [7, 7],
                now: 999
            }
        )
        .err(),
        Some(BUSY)
    );
    for i in 0..253 {
        run(&mut d, Action::Mode(user(3), 1 + i % 2));
    }
    assert_eq!(decide(&d, &Action::Mode(user(3), 0)).err(), Some(INVALID));
    run(&mut d, Action::Mode(user(3), 2));
    assert!(!d.permitted(user(3), true));
    run(&mut d, Action::Mode(user(3), 1));
    d.policy.activation.creator = user(3);
    assert!(d.permitted(user(3), true));
    assert!(!d.permitted(user(3), false));
    assert_eq!(decide(&d, &Action::Mode(user(3), 0)).err(), Some(INVALID));
}

#[test]
fn exit_slots_and_request_numbers_survive_ordinary_saturation() {
    let mut d = Data::empty();
    run(&mut d, setup());
    assert_eq!(
        decide(&d, &admit(request(u64::MAX, DEPOSIT_FROM, 100))).err(),
        Some(INVALID)
    );
    for slot in 0..GENERAL {
        let id = slot as u64 + 1;
        let mut t = request(id, DEPOSIT_FROM, 1_000_000_000_000);
        t.zero_for_one = (slot / USERS).is_multiple_of(2);
        let owner = Principal::from_slice(&((slot % USERS + 100) as u64).to_le_bytes());
        run(
            &mut d,
            Action::Admit {
                owner,
                terms: t,
                now: 1,
                execution: id,
            },
        );
        run(&mut d, dispatch(slot as u32, 0, id));
        run(&mut d, resolve(slot as u32, 0, id, PAID));
    }
    for i in 0..USERS {
        let owner = Principal::from_slice(&((i + 100) as u64).to_le_bytes());
        for asset in 0..2 {
            let slot = d.count;
            let mut t = request(slot as u64 + 1, WITHDRAW, d.accounts[i].available[asset]);
            t.zero_for_one = asset == 0;
            let exit = Action::Admit {
                owner,
                terms: t,
                now: 1,
                execution: 0,
            };
            run(&mut d, exit.clone());
            assert_eq!(decide(&d, &exit).err(), Some(OK));
            run(&mut d, assigned(slot, 1));
            run(&mut d, dispatch(slot, 1, 11));
            run(&mut d, resolve(slot, 1, 11, PAID));
        }
    }
    assert_eq!(d.count as usize, GENERAL + 2 * USERS);
    assert!(d.accounts.iter().all(|a| a.available == [0, 0]));
}

#[test]
fn receipt_identity_is_per_ledger_not_per_operation() {
    let mut d = Data::empty();
    for e in [
        setup(),
        admit(request(1, PULL, 4000)),
        dispatch(0, 0, 1),
        resolve(0, 0, 1, PAID),
    ] {
        run(&mut d, e);
    }
    for leg in [1, 2] {
        let execution = 10 + leg as u64;
        run(&mut d, assigned(0, leg));
        run(&mut d, dispatch(0, leg, execution));
        run(
            &mut d,
            Action::Finish {
                slot: 0,
                leg,
                execution,
                verdict: PAID,
                block: 0,
                now: 3,
            },
        );
    }
    assert_eq!(d.rows[&0].legs[1].state, PAID);
    assert_eq!(d.rows[&0].legs[2].state, DISPUTED);
    assert!(!d.rows[&0].settled());
    assert_eq!(d.accounts[0].available, [0; 2]);
    assert_eq!(decide(&d, &assigned(0, 2)).err(), Some(POLICY));
}
#[test]
fn authoritative_refusals_never_turn_unknown_into_available() {
    let mut d = Data::empty();
    for a in [
        setup(),
        admit(request(1, DEPOSIT_FROM, 100)),
        dispatch(0, 0, 1),
        resolve(0, 0, 1, PAID),
        admit(request(2, WITHDRAW, 100)),
    ] {
        run(&mut d, a);
    }
    let restore = Action::ReturnRefused {
        owner: d.accounts[0].owner,
        id: 2,
        leg: 1,
    };
    for n in 1..=MAX_FEE_REFUSALS {
        let execution = 100 + u64::from(n);
        run(
            &mut d,
            Action::Assign {
                slot: 1,
                leg: 1,
                execution,
            },
        );
        run(&mut d, dispatch(1, 1, execution));
        assert_eq!(decide(&d, &restore).err(), Some(INVALID));
        assert_eq!(d.accounts[0].reserved, [100, 0]);
        run(&mut d, resolve(1, 1, execution, FEE_HOLD));
        if n < MAX_FEE_REFUSALS {
            assert_eq!(d.rows[&1].legs[1].state, FEE_HOLD);
            assert_eq!(d.accounts[0].available, [0; 2]);
        }
    }
    assert_eq!(d.rows[&1].legs[1].state, RELEASED);
    assert_eq!(d.accounts[0].available, [100, 0]);
    assert_eq!(d.accounts[0].reserved, [0; 2]);
    assert!(d.rows[&1].settled());
    assert_eq!(decide(&d, &restore).err(), Some(INVALID));
    assert_eq!(decide(&d, &assigned(1, 1)).err(), Some(POLICY));
}

#[test]
fn several_exit_refusals_preserve_replay_and_eventual_success() {
    let mut d = Data::empty();
    for a in [
        setup(),
        admit(request(1, DEPOSIT_FROM, 100)),
        dispatch(0, 0, 1),
        resolve(0, 0, 1, PAID),
    ] {
        run(&mut d, a);
    }
    // Exercise the last reserved exit slot beyond the old 16-bit boundary.
    d.count = ROW_LIMIT as u32 - u32::from(EXIT_TRIES);
    for n in 1..=EXIT_TRIES {
        let slot = d.count;
        let mut t = request(u64::from(n) + 1, WITHDRAW, 100);
        t.custom = true;
        t.sub[0] = n;
        let a = admit(t);
        run(&mut d, a.clone());
        run(&mut d, assigned(slot, 1));
        run(&mut d, dispatch(slot, 1, 11));
        run(
            &mut d,
            resolve(slot, 1, 11, if n == EXIT_TRIES { PAID } else { RELEASED }),
        );
        assert_eq!(decide(&d, &a).err(), Some(OK));
        assert_eq!(d.accounts[0].reserved, [0, 0]);
    }
    assert_eq!(d.accounts[0].available, [0, 0]);
    assert_eq!(d.count as usize, ROW_LIMIT);
}

#[test]
fn refresh_is_versioned_and_dispatch_is_fenced_across_fee_changes() {
    let mut d = Data::empty();
    run(&mut d, setup());
    run(&mut d, admit(request(1, PULL, 4000)));
    let change = Action::Refresh {
        actor: user(3),
        epoch: 1,
        fees: [7, 3],
        now: 4,
    };
    run(&mut d, change.clone());
    assert_eq!(decide(&d, &change).err(), Some(INVALID));
    assert_eq!(decide(&d, &dispatch(0, 0, 1)).err(), Some(POLICY));
    run(&mut d, resolve(0, 0, 1, NO_SEND));
    assert_eq!(d.rows[&0].decision, DENIED);
    assert_eq!(d.rows[&0].terms.fees, [2, 3]);
    assert_eq!(d.fees, [7, 3]);
    assert_eq!(d.accounts[0].available, [0, 0]);
}
#[test]
fn creator_access_ends_at_first_mode_change_and_roles_remain_revocable() {
    let owner = user(1);
    let mut d = Data::empty();
    d.epoch = 1;
    d.mode = 1;
    d.policy.activation.creator = owner;
    assert!(d.permitted(owner, false));
    assert!(!d.permitted(user(2), false));
    for mode in [0, 1, 2, 1] {
        run(&mut d, Action::Mode(user(3), mode));
        assert_eq!(d.permitted(owner, false), mode == 0);
        assert_eq!(d.permitted(owner, true), mode != 2);
    }
    for role in [policy::ALLOW, 0, policy::ADMIN, policy::DENY] {
        run(
            &mut d,
            Action::Govern {
                actor: user(3),
                change: Control::Rule {
                    principal: owner,
                    role,
                },
            },
        );
        assert_eq!(
            d.permitted(owner, false),
            matches!(role, policy::ALLOW | policy::ADMIN)
        );
        assert_eq!(d.permitted(owner, true), role != policy::DENY);
    }
}

#[test]
fn protocol_moves_once_at_general_capacity_without_spending_an_exit_slot() {
    let mut d = Data::empty();
    run(&mut d, setup());
    let receiver = user(1);
    d.policy.receiver = receiver;
    d.count = GENERAL as u32;
    d.portfolio.protocol = [11, 7];
    let before = d.inventory;
    let collect = Action::Collect { receiver, now: 1 };
    run(&mut d, collect.clone());
    assert_eq!(d.count, GENERAL as u32);
    assert_eq!(d.accounts[0].available, [11, 7]);
    assert_eq!(d.inventory, [before[0] - 11, before[1] - 7]);
    assert_eq!(d.portfolio.protocol, [0; 2]);
    assert_eq!(decide(&d, &collect).err(), Some(POLICY));
    let later = Action::Collect {
        receiver,
        now: 604_800_000_000_001,
    };
    assert_eq!(decide(&d, &later).err(), Some(BUSY));
    d.accounts[0].exits[0] = EXIT_TRIES;
    d.portfolio.protocol = [11, 0];
    assert_eq!(decide(&d, &later).err(), Some(BUSY));
    d.accounts[0].exits[0] = 0;
    d.count = ROW_LIMIT as u32;
    assert_eq!(decide(&d, &later).err(), Some(BUSY));
}

// A3 seed and one [60,180) range. The last direct swap reaches tick 180
// and selects the order. The next controller change races its worker.
fn executing_order() -> Data {
    let owner = user(1);
    let mut d = Data::empty();
    run(&mut d, setup());
    let mut account = Account::empty(owner);
    account.available = [3000, 6062];
    d.save_account(account);
    for (id, command) in [
        (
            1,
            positions::Command {
                op: positions::MINT,
                lower: 60,
                upper: 180,
                desired: [3000, 0],
                ..Default::default()
            },
        ),
        (
            2,
            positions::Command {
                op: positions::PLACE,
                id: 1,
                limit: 120,
                ..Default::default()
            },
        ),
    ] {
        run(
            &mut d,
            Action::Liquidity {
                owner,
                command,
                terms: request(id, LIQUIDITY, 0),
                now: 1,
            },
        );
    }
    run(
        &mut d,
        admit(Terms {
            zero_for_one: false,
            ..request(3, DIRECT, 6062)
        }),
    );
    run(&mut d, Action::Begin { now: 2 });
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::EXECUTING);
    d
}

#[test]
fn refresh_rechecks_conversion_and_retires_only_the_interrupted_ticket() {
    let mut d = executing_order();
    let first = d.work;
    let stale = Action::Execute {
        ticket: first,
        now: 6,
    };
    let epoch = d.epoch;
    run(
        &mut d,
        Action::Refresh {
            actor: user(2),
            epoch,
            fees: [2, 7],
            now: 3,
        },
    );
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::SELECTED);
    assert_eq!(d.work.generation, 0);
    assert_eq!(decide(&d, &stale).err(), Some(POLICY));
    run(&mut d, Action::Begin { now: 4 });
    let second = d.work;
    assert!(second.generation > first.generation);
    run(
        &mut d,
        Action::Govern {
            actor: user(3),
            change: Control::Rule {
                principal: user(4),
                role: policy::DENY,
            },
        },
    );
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::SELECTED);
    run(&mut d, Action::Begin { now: 5 });
    let ticket = d.work;
    assert!(ticket.generation > second.generation);
    assert_eq!(decide(&d, &stale).err(), Some(POLICY));
    assert_eq!(
        decide(
            &d,
            &Action::Execute {
                ticket: second,
                now: 6
            }
        )
        .err(),
        Some(POLICY)
    );
    assert_eq!(d.count, 3);
    run(&mut d, Action::Execute { ticket, now: 7 });
    assert_eq!(decide(&d, &stale).err(), Some(POLICY));
    assert_eq!(d.count, 4);
    assert_eq!(d.rows[&3].order_state, positions::FILLED);
    assert_eq!(d.rows[&3].legs[2].fee, 7);
    assert_eq!(d.accounts[0].reserved, [0, 3044]);
}

#[test]
fn owner_block_and_withdraw_only_suspend_dispatch_without_faking_failure() {
    let mut d = executing_order();
    let first = d.work;
    let rule = |role| Action::Govern {
        actor: user(3),
        change: Control::Rule {
            principal: user(1),
            role,
        },
    };
    run(&mut d, rule(policy::DENY));
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::RESTING);
    assert!(decide(&d, &Action::Begin { now: 3 }).is_err());
    run(&mut d, rule(0));
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::SELECTED);
    run(&mut d, Action::Begin { now: 4 });
    run(&mut d, Action::Mode(user(3), 1));
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::SELECTED);
    assert_eq!(decide(&d, &Action::Begin { now: 5 }).err(), Some(POLICY));
    run(&mut d, Action::Mode(user(3), 0));
    run(&mut d, Action::Begin { now: 6 });
    assert_eq!(
        decide(
            &d,
            &Action::Execute {
                ticket: first,
                now: 7
            }
        )
        .err(),
        Some(POLICY)
    );
    let ticket = d.work;
    run(&mut d, Action::Execute { ticket, now: 8 });
    assert_eq!(d.accounts[0].reserved, [0, 3044]);
}

#[test]
fn refresh_after_reversal_restores_an_owner_cancelable_order() {
    let mut d = executing_order();
    let old = d.work;
    run(&mut d, admit(request(4, DIRECT, 3)));
    assert_eq!(d.market.tick, 179);
    run(
        &mut d,
        Action::Govern {
            actor: user(3),
            change: Control::Receiver(user(5)),
        },
    );
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::RESTING);
    assert!(d.portfolio.next_order().is_none());
    run(
        &mut d,
        Action::Liquidity {
            owner: user(1),
            terms: request(5, LIQUIDITY, 0),
            command: positions::Command {
                op: positions::CANCEL,
                id: 1,
                order: 1,
                ..Default::default()
            },
            now: 4,
        },
    );
    assert_eq!(
        decide(
            &d,
            &Action::Execute {
                ticket: old,
                now: 5
            }
        )
        .err(),
        Some(POLICY)
    );
    assert_eq!(d.count, 5);
    assert_eq!(d.rows[&4].order_state, positions::CANCELED);
}

#[test]
fn refresh_preserves_prior_watchdog_losses_and_true_failure() {
    let mut d = executing_order();
    for _ in 0..2 {
        let now = d.portfolio.get(1).unwrap().retry_at;
        run(&mut d, Action::Begin { now });
    }
    let old = d.work;
    let epoch = d.epoch;
    run(
        &mut d,
        Action::Refresh {
            actor: user(2),
            epoch,
            fees: [5, 3],
            now: 40_000_000_000,
        },
    );
    run(
        &mut d,
        Action::Begin {
            now: 41_000_000_000,
        },
    );
    assert!(d.work.generation > old.generation);
    let p = d.portfolio.get(1).unwrap();
    assert_eq!(p.attempts, 3);
    run(&mut d, Action::Begin { now: p.retry_at });
    assert_eq!(d.portfolio.get(1).unwrap().state, positions::FAILED);
    assert!(d.portfolio.next_order().is_none());
    assert_eq!(d.count, 3);
    assert_eq!(d.accounts[0].reserved, [0; 2]);
}
fn extension_cut() -> Data {
    let mut d = Data::empty();
    for a in [
        setup(),
        admit(request(1, DEPOSIT_FROM, 200)),
        dispatch(0, 0, 1),
        resolve(0, 0, 1, PAID),
    ] {
        run(&mut d, a);
    }
    d.count = GENERAL as u32;
    d
}

#[test]
fn extension_uses_height_and_preserves_every_withdrawal_attempt() {
    let mut d = extension_cut();
    let height = u64::from(d.count) + 3;
    let a = admit(request(2, WITHDRAW, 50));
    assert_eq!(decide(&d, &a).err(), Some(BUSY));
    let event = d.select(a.clone(), height);
    assert!(matches!(event,Action::Expanded{records,..} if records==height));
    assert_eq!(decide(&d, &d.select(a, 0)).err(), Some(BUSY));
    let bytes = block::encode(&event).unwrap();
    assert!(bytes.len() <= 2048);
    run(&mut d, block::decode(&bytes).unwrap());
    assert_eq!(decide(&d, &event).err(), Some(OK));
    assert_eq!(d.accounts[0].exits, [0; 2]);
    assert_eq!(d.accounts[0].available, [150, 0]);
    assert_eq!(d.accounts[0].reserved, [50, 0]);
    let room = d.remaining(height + 1);
    let at = u64::from(d.count - 1);
    run(&mut d, assigned(at as u32, 1));
    run(&mut d, dispatch(at as u32, 1, 11));
    run(&mut d, resolve(at as u32, 1, 11, PAID));
    assert!(d.remaining(height + 4) >= room);
    let upper = u64::MAX - positions::LIVE_CAP as u64 - 2 * EXIT_TRIES as u64;
    assert!(d.continuation(user(1), height + 4, upper));
    assert!(!d.continuation(user(1), height + 4, upper + 1));
    assert!(!d.continuation(user(1), RECORD_LIMIT, 3));
}

#[test]
fn final_attempt_waits_for_unresolved_transfer_and_legacy_tail_stays_terminal() {
    let mut d = extension_cut();
    d.count = 1;
    run(&mut d, admit(request(2, WITHDRAW, 50)));
    run(&mut d, assigned(1, 1));
    run(&mut d, dispatch(1, 1, 11));
    d.count = GENERAL as u32;
    for id in 3..3 + u64::from(EXIT_TRIES - 1) {
        let slot = d.count;
        let a = d.select(admit(request(id, WITHDRAW, 150)), RECORD_LIMIT);
        assert!(matches!(a, Action::Admit { .. }));
        run(&mut d, a);
        assert_eq!(d.accounts[0].reserved, [200, 0]);
        assert_eq!(d.owner_room(user(1), u64::from(d.count) + 100), 0);
        assert!(!d.can_receive_position(user(1), Admission::Expanded));
        run(&mut d, assigned(slot, 1));
        run(&mut d, dispatch(slot, 1, 11));
        run(&mut d, resolve(slot, 1, 11, RELEASED));
        assert_eq!(d.accounts[0].reserved, [50, 0]);
        assert_eq!(d.accounts[0].available, [150, 0]);
    }
    assert_eq!(
        decide(&d, &admit(request(20, WITHDRAW, 150))).err(),
        Some(BUSY)
    );
    run(&mut d, resolve(1, 1, 11, RELEASED));
    assert_eq!(
        decide(&d, &resolve(1, 1, 11, RELEASED)).err(),
        Some(INVALID)
    );
    let slot = d.count;
    run(&mut d, admit(request(20, WITHDRAW, 200)));
    run(&mut d, assigned(slot, 1));
    run(&mut d, dispatch(slot, 1, 11));
    run(&mut d, resolve(slot, 1, 11, PAID));
    assert_eq!(d.accounts[0].exits, [EXIT_TRIES, 0]);
    assert_eq!(d.accounts[0].available, [0; 2]);
    assert_eq!(d.accounts[0].reserved, [0; 2]);
}

// Bytes emitted by C10's own block::encode after successful d.select
// and decision, including its last affordable continuation at MAX - 80.
#[test]
fn c10_historical_continuations_keep_the_old_tag_and_reserve() {
    const FROZEN: &[(u64, &[u8])] = &[
        (
            1993089,
            &[
                13, 2, 1, 1, 175, 255, 255, 255, 255, 255, 255, 255, 255, 1, 5, 1, 50, 0, 0, 2, 3,
                232, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 175, 255, 255, 255, 255, 255, 255, 255, 255, 1, 129,
                211, 121, 0,
            ],
        ),
        (
            32780,
            &[
                13, 2, 1, 1, 2, 5, 1, 50, 0, 0, 2, 3, 232, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 140, 128,
                2, 0,
            ],
        ),
    ];
    for &(height, bytes) in FROZEN {
        let mut d = extension_cut();
        let e: Action = block::decode(bytes).unwrap();
        assert_eq!(block::encode(&e).unwrap(), bytes);
        let Action::Continued {
            owner,
            terms,
            records,
            ..
        } = e
        else {
            panic!("C10 continuation")
        };
        assert_eq!(records, height);
        if height > 1_000_000 {
            assert_eq!(terms.id, u64::MAX - 80);
            assert_eq!(d.remaining(height), 0);
            assert!(!d.continuation(owner, height, terms.id));
            assert!(d.permits_tag(owner, height, terms.id, Admission::Legacy));
            assert!(!d.permits_tag(owner, height + 1, terms.id, Admission::Legacy));
        }
        run(&mut d, e);
        assert!(!d.expanded);
        assert_eq!(d.accounts[0].exits, [0, 0]);
        assert_eq!(d.accounts[0].reserved, [50, 0]);
        assert_eq!(d.accounts[0].available, [150, 0]);
        // An identical caller replay uses the ordinary identity path.
        let same = d.select(admit(terms), height + 1);
        assert_eq!(decide(&d, &same).err(), Some(OK));
        if height > 1_000_000 {
            let tail = d.select(admit(request(terms.id + 1, WITHDRAW, 150)), height + 1);
            assert!(matches!(tail, Action::Admit { .. }));
            run(&mut d, tail);
            assert_eq!(d.accounts[0].reserved, [200, 0]);
            assert_eq!(d.accounts[0].exits, [1, 0]);
        }
    }
}

#[test]
fn expanded_reserve_recovers_after_settlement_and_rejects_late_old_tags() {
    let mut d = extension_cut();
    let first = admit(request(2, WITHDRAW, 50));
    let event = d.select(first, 32775);
    let bytes = block::encode(&event).unwrap();
    assert_eq!(bytes.first(), Some(&14));
    run(&mut d, event);
    assert!(d.expanded);
    let at = d.count - 1;
    let pending = 4_000_000 - (1024 * 769 + 2 * 150_000 + 1 + 10_000 * 30 + 2 * 4096 * 8 * 14) - 40;
    assert_eq!(d.remaining(pending), 0);
    let refused = d.select(admit(request(3, DEPOSIT_FROM, 10)), pending);
    assert_eq!(decide(&d, &refused).err(), Some(BUSY));
    assert_eq!(d.accounts[0].high, 2);
    run(&mut d, assigned(at, 1));
    run(&mut d, dispatch(at, 1, 11));
    run(&mut d, resolve(at, 1, 11, PAID));
    assert_eq!(d.remaining(pending + 3), 1);
    let e = d.select(admit(request(3, WITHDRAW, 10)), pending + 3);
    let Action::Expanded {
        owner,
        terms,
        command,
        now,
        execution,
        records,
    } = e
    else {
        panic!("expanded admission")
    };
    let late = Action::Continued {
        owner,
        terms,
        command,
        now,
        execution,
        records,
    };
    assert_eq!(decide(&d, &late).err(), Some(BUSY));
    run(&mut d, e);
    assert_eq!(d.accounts[0].exits, [0, 0]);
    assert_eq!(d.accounts[0].reserved, [10, 0]);
}

#[test]
fn guarded_withdrawal_compares_at_the_cut_and_replays_exact_economic_terms() {
    let owner = user(1);
    let mut d = extension_cut();
    let height = u64::from(d.count) + 3;
    let mut g = GuardedWithdrawal {
        id: 2,
        zero_for_one: true,
        ledger: user(10),
        amount: 200,
        fee0: 2,
        fee1: 3,
        expires: 1000,
        storage_mode: 1,
        attempts: EXIT_TRIES,
        available: 200,
        reserved: 0,
        pending: 0,
        epoch: d.epoch,
    };
    assert_eq!(g.terms(), request(2, WITHDRAW, 200));
    assert!(g.intent().subaccount.is_empty());
    assert!(g.current(&d, owner, height));
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.storage_mode = 2;
    assert!(!g.current(&d, owner, height));
    assert!(g.current(&d, owner, RECORD_LIMIT));
    g.attempts -= 1;
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.attempts += 1;
    g.reserved += 1;
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.reserved -= 1;
    g.pending += 1;
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.pending -= 1;
    g.epoch += 1;
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.epoch -= 1;
    g.amount -= 1;
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.amount += 1;
    g.ledger = user(11);
    assert!(!g.current(&d, owner, RECORD_LIMIT));
    g.ledger = user(10);
    assert!(g.current(&d, owner, RECORD_LIMIT));
    let event = d.select(admit(g.terms()), RECORD_LIMIT);
    run(&mut d, event);
    let after = d.accounts[0];
    assert_eq!(
        (after.available[0], after.reserved[0], after.exits[0]),
        (0, 200, 1)
    );
    assert!(g.current(&d, owner, RECORD_LIMIT));
    assert_eq!(
        d.admit(owner, g.terms(), 2000, Admission::Ordinary)
            .unwrap_err(),
        OK
    );
    let t = g.terms();
    for changed in [
        Terms { expires: 1001, ..t },
        Terms { amount: 100, ..t },
        Terms { fees: [5, 3], ..t },
        Terms {
            custom: true,
            sub: [5; 32],
            ..t
        },
        Terms {
            zero_for_one: false,
            ..t
        },
    ] {
        assert_eq!(
            d.admit(owner, changed, 2000, Admission::Ordinary)
                .unwrap_err(),
            CONFLICT
        );
    }
    assert_eq!(d.accounts[0], after);
}

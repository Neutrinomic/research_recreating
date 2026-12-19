//! Direct exercises of the Council reducer and its reservation deltas.
use super::*;

fn enabled(count: u64) -> Fixture {
    let mut f = Fixture::default();
    f.d.launch_rewards = pack(&RewardParameters {
        initial_reward_rate_basis_points: 500,
        final_reward_rate_basis_points: 500,
        ..Default::default()
    });
    for i in 1..=count {
        f.apply(register(count, i, 100 * UNIT));
    }
    f.apply(activate(count));
    f
}

fn submit(f: &mut Fixture, id: u64, action: Action, at: u64) {
    let n = f.d.participants;
    let expected =
        (n + n.div_ceil(PAGE)) as i32 + i32::from(policy::slots(&action)) + rewards::slots(n);
    f.poll(
        Poll::Submit {
            id,
            owner: principal(1),
            at,
            title: "Test vote".into(),
            action,
            config: config(n),
        },
        expected,
    );
}

fn from_neuron(id: u64, owner: u64, neuron_id: u64, at: u64) -> Poll {
    Poll::VoteNeuron {
        id,
        owner: principal(owner),
        neuron_id,
        yes: true,
        at,
    }
}

#[test]
fn split_positions_vote_separately_and_supply_one_direct_critical_supporter() {
    let mut f = Fixture::sale(2);
    f.submit(1, 2, fee_change(2 * UNIT), START);

    // Install a post-split pair while the previous two-seat roll is building.
    // This fixture isolates the voting rules from payment and ledger setup.
    let mut tx = Tx::new(&f.d);
    let mut parent = tx.neuron(1).unwrap();
    let mut child = parent.clone();
    parent.stake -= 40 * UNIT;
    child.id = 3;
    child.stake = 40 * UNIT - 10_000;
    tx.plan.stats.neurons += 1;
    tx.save(parent);
    tx.save(child);
    let plan = tx.plan;
    apply(&mut f.d, plan);
    f.scan(1, 0, START);
    f.rejected(Command::Poll(from_neuron(1, 1, 3, START), -1));
    f.poll(from_neuron(1, 1, 1, START), -1);
    assert_eq!(f.proposal(1).supporters, 2);
    assert_eq!(f.slot(1, 1).power, f.slot(1, 2).power);

    let child_request = |id, owner| Poll::SubmitNeuron {
        id,
        owner: principal(owner),
        neuron_id: 3,
        at: START,
        title: "Independent child".into(),
        action: fee_change(2 * UNIT),
        config: config(2),
    };
    f.rejected(Command::Poll(child_request(2, 2), 5));
    f.poll(child_request(2, 1), 5);
    assert_eq!(f.neuron(1).held, 0);
    assert_eq!(f.neuron(3).held, UNIT);
    f.scan(2, 0, START);
    assert_eq!(f.proposal(2).proposer, 3);
    assert_eq!(f.slot(2, 3).vote, 1);
    f.rejected(Command::Poll(from_neuron(2, 2, 1, START), -1));
    f.vote(2, 1, true, START, -1);
    f.rejected(Command::Poll(from_neuron(2, 1, 1, START), -1));
    let p = f.proposal(2);
    assert_eq!(p.yes, f.slot(2, 1).power + f.slot(2, 3).power);
    assert_eq!(p.supporters, 1);
    assert!(p.leads() && !p.passes());
    f.poll(
        Poll::Close {
            id: 2,
            at: p.deadline,
        },
        -3,
    );
    assert_eq!(f.proposal(2).status, "Rejected");
    assert_eq!((f.neuron(1).fees, f.neuron(3).fees), (0, UNIT));
}

#[test]
fn early_adoption_retains_one_hop_key_votes_without_touching_a_later_hold() {
    let mut f = enabled(5);
    f.edit(2, Edit::Follow(1), START);
    f.edit(3, Edit::Follow(1), START);
    f.edit(5, Edit::Follow(4), START);
    f.apply(Command::MotionKey(motion_key::Change {
        owner: principal(4),
        expected: 0,
        principal: Some(principal(6)),
        had_key: false,
    }));
    submit(&mut f, 1, Action::Motion, START);
    f.scan(1, 0, START);
    let result = f.proposal(1);
    let expiry = result.deadline;
    assert_eq!(result.status, "Adopted");
    assert_eq!(f.neuron(1).held, 0);
    assert_eq!(standings(&f.d).open, 0);
    assert!(f.d.reward_polls.is_empty());
    assert_eq!(f.d.windows[&[expiry, 1]], 5 + rewards::slots(5));
    assert!(!ballot::unsealed(&f.d, expiry - 1));
    assert!(ballot::unsealed(&f.d, expiry));

    submit(&mut f, 2, fee_change(2 * UNIT), START + 1);
    let held = f.neuron(1);
    assert_eq!(held.held, UNIT);
    f.rejected(Command::Poll(
        Poll::Seal {
            id: 1,
            at: expiry - 1,
        },
        -5,
    ));
    let late = |revision, at| Poll::KeyVote {
        id: 1,
        neuron_id: 4,
        signer: principal(6),
        revision,
        yes: false,
        at,
    };
    f.rejected(Command::Poll(late(0, START + 2), -1));
    f.rejected(Command::Poll(late(1, expiry), -1));
    f.poll(late(1, expiry - 1), -1);
    assert_eq!(f.slot(1, 4).vote, 2);
    assert!(f.slot(1, 5).copied);
    assert_eq!(f.slot(1, 5).vote, 2);
    f.rejected(Command::Poll(from_neuron(1, 4, 4, expiry - 1), -1));
    let current = f.proposal(1);
    assert_eq!(current.yes + current.no, current.total);
    assert_eq!(current.status, result.status);
    assert_eq!(current.decided, result.decided);
    assert_eq!(current.deadline, expiry);
    f.poll(Poll::Seal { id: 1, at: expiry }, -4);
    f.rejected(Command::Poll(Poll::Seal { id: 1, at: expiry }, -4));
    assert_eq!(f.neuron(1), held);
    assert!(f.d.windows.is_empty());
    assert_eq!(standings(&f.d).open, 1);
    assert!(f.d.reward_polls.contains_key(&[expiry, 1]));
    assert!(!ballot::unsealed(&f.d, expiry));
}

#[test]
fn rejected_motion_keeps_its_extended_deadline_and_charges_the_fee_once() {
    let mut f = enabled(4);
    submit(&mut f, 1, Action::Motion, START);
    f.scan(1, 0, START);
    f.vote(1, 2, false, START + 3 * DAY, -1);
    let expiry = f.proposal(1).deadline;
    assert!(expiry > START + 4 * DAY);
    f.vote(1, 3, false, START + 3 * DAY + 1, -1);
    let decision = f.proposal(1);
    assert_eq!(decision.status, "Rejected");
    assert_eq!(f.neuron(1).fees, UNIT);
    f.poll(from_neuron(1, 4, 4, expiry - 1), -1);
    f.rejected(Command::Poll(Poll::Close { id: 1, at: expiry }, -1));
    f.poll(Poll::Seal { id: 1, at: expiry }, -1);
    let p = f.proposal(1);
    assert_eq!(
        (p.status, p.decided, p.deadline),
        (decision.status, decision.decided, expiry)
    );
    assert_eq!(f.neuron(1).fees, UNIT);
    assert_eq!(f.reserved, rewards::slots(4));
}

#[test]
fn reward_windows_outlive_active_limit_and_seal_independently() {
    let mut f = enabled(17);
    for id in 1..=17 {
        f.poll(
            Poll::Submit {
                id,
                owner: principal(id),
                at: START,
                title: "Separate owners".into(),
                action: Action::Motion,
                config: config(17),
            },
            18 + rewards::slots(17),
        );
        f.scan(id, 0, START);
        for n in (1..=17).filter(|n| *n != id).take(8) {
            f.vote(id, n, true, START, -1);
        }
    }
    assert_eq!(standings(&f.d).open, 0);
    assert!(f.d.active.is_empty());
    assert_eq!(f.d.windows.len(), 17);
    let expiry = f.proposal(1).deadline;
    for id in (1..=17).rev() {
        assert!(ballot::unsealed(&f.d, expiry));
        // A forged delta cannot also consume another poll's voting slots or
        // the additional records already reserved for reward settlement.
        let stale = Command::Poll(Poll::Seal { id, at: expiry }, -10);
        assert_eq!(
            decide(&f.d, &stale).err().as_deref(),
            Some("stale voting reservation")
        );
        f.poll(Poll::Seal { id, at: expiry }, -9);
        f.rejected(Command::Poll(Poll::Seal { id, at: expiry }, -9));
    }
    assert!(!ballot::unsealed(&f.d, expiry));
    assert_eq!(f.d.reward_polls.len(), 17);
    assert_eq!(f.reserved, 17 * rewards::slots(17));
}

#[test]
fn a_cancelled_roll_returns_its_reward_budget_and_a_critical_close_keeps_both_obligations() {
    let mut f = enabled(3);
    submit(&mut f, 1, Action::Motion, START);
    let reserved = f.reserved;
    f.poll(
        Poll::Scan {
            id: 1,
            cursor: 0,
            at: START + DAY,
        },
        -reserved,
    );
    assert_eq!(f.proposal(1).status, "Cancelled");
    f.rejected(Command::Poll(
        Poll::Scan {
            id: 1,
            cursor: 0,
            at: START + DAY,
        },
        -reserved,
    ));
    f.rejected(Command::Poll(
        Poll::Seal {
            id: 1,
            at: START + DAY,
        },
        -1,
    ));
    assert_eq!(f.neuron(1).held, 0);
    assert_eq!(f.neuron(1).fees, 0);
    assert!(f.d.reward_polls.is_empty());
    assert!(f.d.windows.is_empty());
    assert_eq!(f.reserved, 0);

    let start = START + DAY;
    submit(&mut f, 2, fee_change(2 * UNIT), start);
    f.scan(2, 0, start);
    f.vote(2, 2, true, start, -1);
    let expiry = f.proposal(2).deadline;
    assert!(!ballot::unsealed(&f.d, expiry - 1));
    assert!(ballot::unsealed(&f.d, expiry));
    f.poll(Poll::Close { id: 2, at: expiry }, -2);
    f.rejected(Command::Poll(Poll::Close { id: 2, at: expiry }, -2));
    f.rejected(Command::Poll(Poll::Seal { id: 2, at: expiry }, -2));
    assert_eq!(f.proposal(2).status, "Adopted");
    assert_eq!(f.reserved, 1 + rewards::slots(3));
    assert!(f.d.reward_polls.contains_key(&[expiry, 2]));
    f.apply(Command::Policy(Policy::Fee {
        id: 2,
        at: expiry + DAY,
        transfer_fee: 10_000,
    }));
    assert_eq!(f.reserved, rewards::slots(3));
    assert!(f.d.reward_polls.contains_key(&[expiry, 2]));
}

#[test]
fn late_critical_floor_crossing_extends_even_with_existing_lead_and_quorum() {
    let mut f = Fixture::sale(12);
    f.submit(1, 1, fee_change(2 * UNIT), START);
    f.scan(1, 0, START);
    f.vote(1, 2, true, START, -1);
    let p = f.proposal(1);
    assert!(p.leads() && p.supporters == 2 && !p.passes());
    f.vote(1, 3, true, p.deadline - 1, -1);
    let later = f.proposal(1);
    assert!(later.leads() && later.passes());
    assert_eq!(later.deadline, START + 15 * DAY / 2);
    f.vote(1, 4, true, p.deadline, -1);
    assert_eq!(f.proposal(1).deadline, later.deadline);
}

#[test]
fn grant_priority_protects_only_live_eligible_first_attempts_on_the_same_asset() {
    let mut f = Fixture::sale(5);
    let grant = |icp, gross| Action::Grant {
        icp,
        recipient: principal(9),
        gross,
    };
    for id in 1..=3 {
        f.submit(id, id, grant(false, 5 * UNIT), START);
        f.scan(id, 0, START);
        f.vote(id, 4, true, START, -1);
    }
    let decided = START + 5 * DAY;
    let room = |id, icp, gross_left, receipts_left, now| crate::grants::GrantRoom {
        key: [decided, id],
        now,
        icp,
        gross_left,
        receipts_left,
        balance: 100 * UNIT,
    };
    let c = config(5);
    let later = decided + DAY;
    assert!(policy::priority(&f.d, &c, room(3, false, 0, 0, later)).is_ok());
    for id in 1..=3 {
        let delta = ballot::decide(&mut Tx::new(&f.d), &Poll::Close { id, at: decided }).unwrap();
        f.poll(Poll::Close { id, at: decided }, delta);
    }
    assert_eq!(f.d.mandates.len(), 3);
    assert!(policy::priority(&f.d, &c, room(1, false, 0, 0, later)).is_ok());
    assert!(policy::priority(&f.d, &c, room(2, false, 5 * UNIT, 1, later)).is_ok());
    assert!(policy::priority(&f.d, &c, room(2, false, 5 * UNIT - 1, 1, later)).is_err());
    assert!(policy::priority(&f.d, &c, room(2, false, 5 * UNIT, 0, later)).is_err());
    assert!(policy::priority(&f.d, &c, room(3, true, 0, 0, later)).is_ok());
    assert!(policy::priority(&f.d, &c, room(3, false, 5 * UNIT, 2, later)).is_err());
    let mut late = room(4, false, 0, 0, decided + 8 * DAY);
    late.key[0] += DAY;
    assert!(policy::priority(&f.d, &c, late).is_ok());
    let mut old = f.proposal(1);
    old.action = Action::Grant {
        icp: false,
        recipient: c.swap,
        gross: 5 * UNIT,
    };
    f.d.proposals.insert(1, pack(&old));
    assert!(policy::priority(&f.d, &c, room(2, false, 0, 0, later)).is_ok());
}

#[test]
fn a_late_motion_crossing_three_percent_still_allows_a_response() {
    let mut f = Fixture::sale(50);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    let p = f.proposal(1);
    assert!(p.leads() && !p.passes());
    f.vote(1, 2, true, p.deadline - 1, -1);
    let after = f.proposal(1);
    assert!(after.passes());
    assert_eq!(after.deadline, START + 5 * DAY);
    f.vote(1, 3, false, p.deadline, -1);
}

#[test]
fn a_majority_cannot_loop_early_motions_while_other_owners_can_still_file() {
    for mut f in [enabled(3), Fixture::sale(3)] {
        for id in 1..=2 {
            let vote = Poll::Submit {
                id,
                owner: principal(1),
                title: "Early".into(),
                at: START,
                action: Action::Motion,
                config: config(3),
            };
            let delta = ballot::decide(&mut Tx::new(&f.d), &vote).unwrap();
            f.poll(vote, delta);
            f.scan(id, 0, START);
            let cast = from_neuron(id, 2, 2, START);
            let delta = ballot::decide(&mut Tx::new(&f.d), &cast).unwrap();
            f.poll(cast, delta);
            assert_eq!(f.proposal(id).status, "Adopted");
        }
        let file = |owner, at| Poll::Submit {
            id: 3,
            owner: principal(owner),
            title: "Third".into(),
            at,
            action: Action::Motion,
            config: config(3),
        };
        assert!(
            ballot::decide(&mut Tx::new(&f.d), &file(1, START))
                .unwrap_err()
                .contains("two open")
        );
        assert!(ballot::decide(&mut Tx::new(&f.d), &file(3, START)).is_ok());
        assert!(ballot::decide(&mut Tx::new(&f.d), &file(1, f.proposal(1).deadline)).is_ok());
    }
}

#[test]
fn powerless_followers_cannot_take_a_slot_and_can_still_detach() {
    let mut f = Fixture::sale(4);
    f.edit(1, Edit::Follow(2), START);
    f.edit(1, Edit::Start, START);
    let at = START + YEAR;
    let follow = |owner, target| {
        Command::Member(Member::Edit {
            owner: principal(owner),
            edit: Edit::Follow(target),
            at,
        })
    };
    f.rejected(follow(1, 3));
    f.rejected(follow(3, 1));
    assert_eq!(f.neuron(1).follow, 2);
    assert_eq!(f.neuron(2).followers, vec![1]);
    f.apply(follow(1, 0));
    assert!(f.neuron(2).followers.is_empty());
    assert_eq!(f.neuron(1).follow, 0);
}

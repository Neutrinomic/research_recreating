//! Exercise the real Council and reservation reducers, including schedules
//! where an owner and signer are both trying to use the same frozen ballot.
use super::*;

fn set(expected: u64, had_key: bool, key: Option<u64>) -> Command {
    Command::MotionKey(motion_key::Change {
        owner: principal(2),
        expected,
        principal: key.map(principal),
        had_key,
    })
}

fn vote(id: u64, signer: u64, revision: u64) -> Poll {
    Poll::KeyVote {
        id,
        neuron_id: 2,
        signer: principal(signer),
        revision,
        yes: true,
        at: START + 1,
    }
}

// Exercise the ownership/index boundary without also requiring a ledger.
// The split tests cover the transfer which normally creates this seat.
fn siblings() -> Fixture {
    let mut f = Fixture::sale(4);
    let mut child = f.neuron(2);
    child.id = 5;
    let mut tx = Tx::new(&f.d);
    tx.plan.stats.neurons += 1;
    tx.save(child);
    let plan = tx.plan;
    apply(&mut f.d, plan);
    f.d.accounts.insert(
        5,
        cdk_rsx_collections::nyxus::Vec::from_transient(crate::ledger::child(principal(2), 7)),
    );
    f
}

fn select_key(owner: u64, id: u64, expected: u64, had_key: bool, signer: Option<u64>) -> Command {
    Command::Member(Member::SetKey {
        id,
        change: motion_key::Change {
            owner: principal(owner),
            expected,
            principal: signer.map(principal),
            had_key,
        },
    })
}

fn edit_selected(owner: u64, id: u64, edit: Edit, at: u64) -> Command {
    Command::Member(Member::EditNeuron {
        id,
        owner: principal(owner),
        edit,
        at,
    })
}

#[test]
fn primary_edit_and_key_actions_retain_the_v1_rechain_inputs() {
    let owner = Principal::from_slice(&[42]);
    let edit = Command::Member(Member::Edit {
        owner,
        edit: Edit::Start,
        at: 1,
    });
    let key = Command::MotionKey(motion_key::Change {
        owner,
        expected: 0,
        principal: Some(Principal::from_slice(&[55])),
        had_key: false,
    });
    assert_eq!(audit(&edit), (6, 0, 0));
    assert_eq!(audit(&key), (12, 0, 1));
    assert_eq!(postcard::to_allocvec(&edit).unwrap(), [0, 5, 1, 42, 0, 1]);
    assert_eq!(
        postcard::to_allocvec(&key).unwrap(),
        [4, 1, 42, 0, 1, 1, 55, 0]
    );
}

#[test]
fn primary_and_child_keys_are_independent_and_revocation_survives_a_lock() {
    let mut f = siblings();
    f.apply(set(0, false, Some(9)));
    f.rejected(select_key(9, 5, 0, false, Some(10)));
    f.rejected(select_key(2, 5, 0, false, Some(2)));
    f.apply(select_key(2, 5, 0, false, Some(10)));
    assert_eq!(f.reserved, 2);
    assert_eq!(motion_key::get(&f.d, 2).principal, Some(principal(9)));
    assert_eq!(motion_key::get(&f.d, 5).principal, Some(principal(10)));
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    let child_vote = |signer| Poll::KeyVote {
        id: 1,
        neuron_id: 5,
        signer: principal(signer),
        revision: 1,
        yes: false,
        at: START + 1,
    };
    f.rejected(Command::Poll(child_vote(9), -1));
    f.poll(child_vote(10), -1);
    f.poll(vote(1, 9, 1), -1);
    assert_eq!((f.slot(1, 2).vote, f.slot(1, 5).vote), (1, 2));
    let mut pending = f.neuron(5);
    pending.withdrawing = true;
    f.d.neurons.insert(5, pending.into());
    f.rejected(select_key(2, 5, 1, true, Some(11)));
    let revoke = select_key(2, 5, 1, true, None);
    assert_eq!(audit(&revoke), (12, 5, -1));
    f.apply(revoke);
    f.rejected(select_key(2, 5, 1, true, None));
    assert!(!motion_key::assigned_neuron(&f.d, 5));
    assert!(motion_key::assigned(&f.d, principal(2)));
    f.apply(set(1, true, None));
    assert_eq!(motion_key::get(&f.d, 2).revision, 2);
    assert_eq!(motion_key::get(&f.d, 5).revision, 2);
}

#[test]
fn explicit_edits_preserve_primary_locks_and_cannot_activate_a_pending_child() {
    let mut f = siblings();
    let primary = f.neuron(2);
    f.rejected(edit_selected(1, 5, Edit::Start, START));
    f.rejected(edit_selected(2, 0, Edit::Start, START));
    let start = edit_selected(2, 5, Edit::Start, START);
    assert_eq!(audit(&start), (6, 5, 0));
    f.apply(start);
    assert_eq!(f.neuron(5).unlock, START + YEAR);
    f.apply(edit_selected(2, 5, Edit::Stop, START + DAY));
    assert_eq!(f.neuron(5).delay, YEAR - DAY);
    f.apply(edit_selected(2, 5, Edit::Extend(2 * YEAR), START + DAY));
    f.apply(edit_selected(2, 5, Edit::Follow(3), START + DAY));
    assert_eq!(f.neuron(5).delay, 2 * YEAR);
    assert_eq!(f.neuron(3).followers, vec![5]);
    assert_eq!(member_of(&f.d, principal(2)), Some(primary.clone()));
    f.apply(edit_selected(2, 5, Edit::Follow(0), START + DAY));
    assert!(f.neuron(3).followers.is_empty());
    let mut pending = f.neuron(5);
    pending.withdrawing = true;
    pending.stake = 0;
    f.d.neurons.insert(5, pending.clone().into());
    f.d.accounts.remove(&5);
    for edit in [
        Edit::Follow(3),
        Edit::Start,
        Edit::Stop,
        Edit::Extend(3 * YEAR),
    ] {
        f.rejected(edit_selected(2, 5, edit, START + DAY));
    }
    f.rejected(edit_selected(3, 3, Edit::Follow(5), START + DAY));
    f.rejected(select_key(2, 5, 0, false, Some(9)));
    assert_eq!(f.neuron(5), pending);
    assert_eq!(f.neuron(2), primary);
}

#[test]
fn staked_maturity_boosts_only_its_seat_and_returns_before_relocking() {
    let mut f = siblings();
    f.d.launch_rewards = pack(&RewardParameters {
        initial_reward_rate_basis_points: 500,
        final_reward_rate_basis_points: 500,
        ..RewardParameters::default()
    });
    let mut tx = Tx::new(&f.d);
    maturity::award(&mut tx, 5, 100 * UNIT, START).unwrap();
    let plan = tx.plan;
    apply(&mut f.d, plan);
    let child = f.neuron(5);
    let base = power(&child, START);
    assert_eq!(membership::weight(&f.d, &child, START), base);
    f.apply(Command::Maturity(maturity::Change::Edit {
        id: 5,
        owner: principal(2),
        revision: 1,
        edit: maturity::Edit::Stake(100),
        at: START,
    }));
    assert_eq!(membership::weight(&f.d, &f.neuron(2), START), base);
    let mut effective = child;
    effective.stake += 100 * UNIT;
    assert_eq!(
        membership::weight(&f.d, &f.neuron(5), START),
        power(&effective, START)
    );
    f.apply(edit_selected(2, 5, Edit::Start, START));
    let at = START + YEAR;
    assert_eq!(membership::weight(&f.d, &f.neuron(5), at), 0);
    f.apply(edit_selected(2, 5, Edit::Extend(YEAR), at));
    let relocked = f.neuron(5);
    assert_eq!(maturity::staked(&f.d, &relocked, at), 0);
    assert_eq!(
        membership::weight(&f.d, &relocked, at),
        power(&relocked, at)
    );
    // Both the original credit and the unlock revision must survive.
    f.apply(Command::Maturity(maturity::Change::Edit {
        id: 5,
        owner: principal(2),
        revision: 3,
        edit: maturity::Edit::Stake(100),
        at,
    }));
    assert_eq!(maturity::staked(&f.d, &relocked, at), 100 * UNIT);
}

#[test]
fn signer_and_owner_share_one_vote_and_a_frozen_one_hop_roll() {
    let mut f = Fixture::sale(8);
    f.edit(3, Edit::Follow(2), START);
    f.edit(4, Edit::Follow(3), START);
    f.edit(5, Edit::Follow(2), START);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    f.edit(3, Edit::Follow(0), START);
    f.vote(1, 5, false, START, -1);
    f.rejected(set(0, true, Some(9)));
    f.rejected(set(0, false, Some(2)));
    f.apply(set(0, false, Some(9)));
    f.rejected(set(0, true, None));
    f.apply(set(1, true, Some(10)));
    f.rejected(Command::Poll(vote(1, 9, 2), -1));
    f.apply(set(2, true, None));
    f.rejected(Command::Poll(vote(1, 10, 2), -1));
    f.apply(set(3, false, Some(9)));
    f.rejected(Command::Poll(vote(1, 9, 1), -1));
    f.poll(vote(1, 9, 4), -1);
    assert_eq!(f.slot(1, 2).vote, 1);
    assert!(!f.slot(1, 2).copied);
    assert!(f.slot(1, 3).copied);
    assert_eq!(f.slot(1, 4).vote, 0);
    assert_eq!(f.slot(1, 5).vote, 2);
    assert!(!f.slot(1, 5).copied);
    f.rejected(Command::Poll(
        Poll::Vote {
            id: 1,
            owner: principal(2),
            yes: false,
            at: START + 2,
        },
        -1,
    ));
    f.submit(2, 6, fee_change(UNIT * 2), START);
    f.scan(2, 0, START);
    f.rejected(Command::Poll(vote(2, 9, 4), -1));
    f.vote(2, 2, true, START + 1, -1);
    assert_eq!(f.proposal(2).supporters, 2);
}

#[test]
fn old_roll_barrier_applies_only_to_the_motion_key() {
    let mut f = Fixture::sale(8);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    f.apply(set(0, false, Some(9)));
    // Isolate the exit lifetime boundary from lock duration arithmetic.
    let mut tx = Tx::new(&f.d);
    assert!(motion_key::clear_on_exit(&mut tx, 2).unwrap());
    let saved = tx.plan;
    apply(&mut f.d, saved);
    f.reserved -= 1;
    f.rejected(set(0, false, Some(9)));
    f.apply(set(2, false, Some(9)));
    f.rejected(Command::Poll(vote(1, 9, 3), -1));
    f.vote(1, 2, true, START + 1, -1);
    f.submit(2, 3, Action::Motion, START);
    f.scan(2, 0, START);
    f.poll(vote(2, 9, 3), -1);
}

#[test]
fn grant_reserves_revocation_above_the_ordinary_history_ceiling() {
    root::reset_for_graph(config(3));
    for id in 1..=3 {
        commit(register(3, id, 100 * UNIT)).unwrap();
    }
    commit(activate(3)).unwrap();
    root::with(|app| app.audit().leave_council_room(1));
    assert!(
        commit(set(0, false, Some(9)))
            .unwrap_err()
            .contains("history full")
    );
    assert!(!select(|data| motion_key::assigned(data, principal(2))));
    root::with(|app| app.audit().leave_council_room(2));
    commit(set(0, false, Some(9))).unwrap();
    assert!(
        commit(set(1, true, Some(10)))
            .unwrap_err()
            .contains("history full")
    );
    commit(Command::Member(Member::Edit {
        owner: principal(2),
        edit: Edit::Start,
        at: START,
    }))
    .unwrap();
    commit(set(1, true, None)).unwrap();
    assert!(!select(|data| motion_key::assigned(data, principal(2))));
    root::with(|app| {
        let left = crate::audit::COUNCIL_EXIT_SLOTS - 1;
        assert!(app.audit().available(1, left)?);
        assert!(!app.audit().available(1, left + 1)?);
        Ok(())
    });
}

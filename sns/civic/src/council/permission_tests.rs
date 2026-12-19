use super::*;
use permissions::{Authority, Change, Edit as Grant, checked};
fn change(id: u64, revision: u64, edit: Grant, mask: u16, delta: i32) -> Command {
    Command::Permissions(Change {
        id,
        actor: principal(id),
        target: principal(9),
        revision,
        edit,
        mask,
        delta,
    })
}
fn permit(id: u64, revision: u64) -> Authority {
    Authority {
        id,
        actor: principal(9),
        owner: principal(id),
        revision,
    }
}
fn start(id: u64, owner: u64) -> Command {
    Command::Member(Member::EditNeuron {
        id,
        owner: principal(owner),
        edit: Edit::Start,
        at: START,
    })
}
#[test]
fn inner_action_seat_owner_authority_and_accounting_are_all_bound() {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut f = Fixture::sale(4);
    f.rejected(change(1, 0, Grant::Add, 1, 0));
    f.apply(change(1, 0, Grant::Add, 1, 1));
    let a = permit(1, 1);
    for cmd in [
        start(1, 2),
        start(2, 2),
        start(2, 1),
        register(4, 4, 0),
        change(1, 1, Grant::Remove, 1, -1),
        checked(start(1, 1), Some(a), 0),
        Command::Member(Member::EditNeuron {
            id: 1,
            owner: principal(1),
            edit: Edit::Follow(2),
            at: START,
        }),
    ] {
        assert!(decide(&f.d, &checked(cmd, Some(a), 0)).is_err());
    }
    for bad in [
        Authority {
            owner: principal(2),
            ..a
        },
        Authority {
            actor: principal(8),
            ..a
        },
        permit(2, 1),
        permit(1, 0),
    ] {
        f.rejected(checked(start(1, 1), Some(bad), 0));
    }
    f.rejected(checked(start(1, 1), Some(a), -1));
    f.apply(change(1, 1, Grant::Remove, 1, -1));
    f.apply(change(1, 2, Grant::Add, 1, 1));
    f.rejected(checked(start(1, 1), Some(a), 0));
    f.apply(checked(start(1, 1), Some(permit(1, 3)), 0));
    assert_ne!(f.neuron(1).unlock, 0);
    assert_eq!(f.neuron(2).unlock, 0);
}

#[test]
fn reserve_all_individual_removals_and_preserve_exit_space() {
    root::reset_for_graph(config(3));
    for id in 1..=3 {
        commit(register(3, id, 100 * UNIT)).unwrap();
    }
    commit(activate(3)).unwrap();
    root::with(|app| app.audit().leave_council_room(10));
    assert!(
        commit(change(1, 0, Grant::Add, 1023, 10))
            .unwrap_err()
            .contains("history full")
    );
    assert_eq!(select(|d| permissions::slots(d, 1)), 0);
    root::with(|app| app.audit().leave_council_room(11));
    commit(change(1, 0, Grant::Add, 1023, 10)).unwrap();
    commit(start(1, 1)).unwrap();
    for i in 0..10 {
        commit(change(1, 1 + i, Grant::Remove, 1 << i, -1)).unwrap();
    }
    assert!(select(|d| d.delegates.is_empty()));
    root::with(|app| {
        let left = crate::audit::COUNCIL_EXIT_SLOTS - 1;
        assert!(app.audit().available(1, left)?);
        assert!(!app.audit().available(1, left + 1)?);
        Ok(())
    });
}

#[test]
fn critical_support_tracks_distinct_owners_and_actors_across_legacy_and_crossed_votes() {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    for legacy in [0u64, 1, 2] {
        let mut f = Fixture::sale(4);
        f.submit(
            1,
            1,
            Action::ChangeFee {
                fee: 2 * UNIT,
                revision: 0,
            },
            START,
        );
        let mut p = f.proposal(1);
        let mut owners = std::collections::BTreeSet::new();
        let mut signers = std::collections::BTreeSet::new();
        for who in 1..=legacy {
            owners.insert(who);
            signers.insert(who);
            f.d.yes_owners.insert((1, principal(who)), 1);
            p.supporters += 1;
        }
        // Already-seen owner with a new signer matters just as much as the reverse.
        for (seat, actor) in [
            (1, 9),
            (2, 9),
            (1, 8),
            (9, 2),
            (2, 2),
            (9, 9),
            (7, 7),
            (8, 1),
        ] {
            owners.insert(seat);
            signers.insert(actor);
            let mut tx = Tx::new(&f.d);
            tx.plan.signer = Some(principal(actor));
            permissions::support(&mut tx, &mut p, principal(seat));
            assert_eq!(p.supporters, owners.len().min(signers.len()) as u64);
            let plan = tx.plan;
            apply(&mut f.d, plan);
        }
    }
}

#[test]
fn a_new_grant_cannot_vote_on_a_previous_stake_lifetime() {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut f = Fixture::sale(4);
    f.submit(1, 2, Action::Motion, START);
    f.scan(1, 0, START);
    f.apply(change(1, 0, Grant::Add, 8, 1));
    let mut tx = Tx::new(&f.d);
    permissions::exit(&mut tx, 1);
    motion_key::clear_on_exit(&mut tx, 1).unwrap();
    let plan = tx.plan;
    apply(&mut f.d, plan);
    assert!(!f.d.delegates.contains_key(&(principal(9), 1)));
    f.rejected(change(1, 1, Grant::Add, 8, 1));
    f.apply(change(1, 2, Grant::Add, 8, 1));
    let vote = Command::Poll(
        Poll::VoteNeuron {
            id: 1,
            neuron_id: 1,
            owner: principal(1),
            yes: true,
            at: START + 1,
        },
        0,
    );
    let err = decide(&f.d, &checked(vote, Some(permit(1, 3)), 0))
        .err()
        .unwrap();
    assert!(err.contains("predates"));
}

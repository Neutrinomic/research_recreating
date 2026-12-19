use super::*;
use ballot::Change as Poll;
use membership::{Change as Member, Edit, power};
use policy::{Change as Policy, Effect};

#[path = "permission_tests.rs"]
mod permission_tests;

#[path = "retention.rs"]
mod retention;

#[path = "ballot_tests.rs"]
mod reward_ballots;

fn principal(i: u64) -> Principal {
    Principal::from_slice(&i.to_be_bytes())
}
fn config(count: u64) -> Network {
    let canister = |n| Principal::from_slice(&[n, 1]);
    Network::from(crate::types::Config {
        governance: canister(1),
        root: canister(2),
        swap: canister(3),
        token: canister(4),
        icp: canister(5),
        apps: vec![canister(6)],
        opens: 1,
        closes: 10,
        icp_fee: 10_000,
        token_fee: 10_000,
        pool: count * (100 * UNIT + 10_000),
        reserve: 100 * UNIT,
        min_raise: (count - 1) * UNIT,
        min_buyers: count,
        min_bid: UNIT,
        max_bid: UNIT,
        cap: count * UNIT,
    })
}
const START: u64 = 100;

#[derive(Default)]
struct Fixture {
    d: Data,
    reserved: i32,
}

impl Fixture {
    fn apply(&mut self, c: Command) {
        let plan = decide(&self.d, &c).unwrap();
        apply(&mut self.d, plan);
        self.reserved += audit(&c).2;
        assert!(self.reserved >= 0);
    }
    fn rejected(&self, c: Command) {
        let refusal = decide(&self.d, &c).err().expect("expected refusal");
        assert_ne!(refusal, "stale voting reservation");
    }
    fn poll(&mut self, c: Poll, expected: i32) {
        self.apply(Command::Poll(c, expected));
    }
    fn neuron(&self, id: u64) -> Neuron {
        neuron_of(&self.d, id).unwrap()
    }
    fn proposal(&self, id: u64) -> Proposal {
        proposal_of(&self.d, id).unwrap()
    }
    fn slot(&self, p: u64, id: u64) -> Ballot {
        slot_of(&self.d, p, id).unwrap()
    }
    fn edit(&mut self, id: u64, edit: Edit, at: u64) {
        self.apply(Command::Member(Member::Edit {
            owner: principal(id),
            edit,
            at,
        }));
    }
    fn submit(&mut self, id: u64, owner: u64, action: Action, at: u64) {
        let n = self.d.participants;
        let high = standings(&self.d).neurons;
        let extra = match &action {
            Action::Motion => 0,
            Action::ChangeFee { .. } | Action::ManageSnsMetadata { .. } => 1,
            Action::Grant { .. } | Action::Upgrade(_) => 2,
        };
        self.poll(
            Poll::Submit {
                id,
                owner: principal(owner),
                at,
                title: "Member proposal".into(),
                action,
                config: config(n),
            },
            (high + high.div_ceil(PAGE)) as i32 + extra,
        );
    }
    fn scan(&mut self, id: u64, cursor: u64, at: u64) {
        self.poll(Poll::Scan { id, cursor, at }, -1);
    }
    fn vote(&mut self, id: u64, n: u64, yes: bool, at: u64, delta: i32) {
        self.poll(
            Poll::Vote {
                id,
                owner: principal(n),
                yes,
                at,
            },
            delta,
        );
    }
    fn sale(n: u64) -> Self {
        let mut f = Self::default();
        for i in 1..=n {
            f.apply(register(n, i, 100 * UNIT));
        }
        f.apply(activate(n));
        assert!(standings(&f.d).live);
        f
    }
}
fn register(count: u64, i: u64, balance: u64) -> Command {
    let c = config(count);
    Command::Member(Member::Register {
        actor: c.swap,
        config: c,
        owner: principal(i),
        amount: 100 * UNIT,
        balance,
        at: 20,
    })
}
fn activate(n: u64) -> Command {
    let c = config(n);
    let net = n * (UNIT - c.icp_fee);
    Command::Member(Member::Activate {
        actor: c.swap,
        civ: c.reserve,
        config: c,
        count: n,
        icp: net,
        net,
        at: 21,
    })
}

#[test]
fn sale_only_credits_the_confirmed_allocation_and_requires_all_registrations() {
    let mut f = Fixture::default();
    f.rejected(register(2, 1, 100 * UNIT - 1));
    let mut forged = register(2, 1, 100 * UNIT);
    if let Command::Member(Member::Register { actor, .. }) = &mut forged {
        *actor = principal(1);
    }
    f.rejected(forged);
    f.apply(register(2, 1, 150 * UNIT));
    assert_eq!(f.neuron(1).stake, 100 * UNIT);
    f.rejected(register(2, 1, 150 * UNIT));
    f.rejected(activate(2));
    f.apply(register(2, 2, 100 * UNIT));
    let mut short = activate(2);
    if let Command::Member(Member::Activate { icp, .. }) = &mut short {
        *icp -= 1;
    }
    f.rejected(short);
    f.apply(activate(2));
    f.rejected(register(2, 3, 100 * UNIT));
    assert_eq!(standings(&f.d).icp_treasury, 2 * (UNIT - 10_000));
}

#[test]
fn read_nonce_excludes_stale_observations_and_failed_claims_can_release() {
    let mut f = Fixture::sale(2);
    let owner = principal(3);
    let read = |sequence| {
        Command::Member(Member::Read {
            owner,
            sequence,
            at: START,
        })
    };
    let claim = |sequence, balance| {
        Command::Member(Member::Claim {
            owner,
            sequence,
            balance,
            supply: 100 * UNIT,
            delay: YEAR,
            at: START + 1,
        })
    };
    f.apply(read(1));
    f.rejected(read(2));
    f.rejected(claim(1, MIN_STAKE - 1));
    assert!(Tx::new(&f.d).bump(owner, 0).is_err());
    f.apply(Command::Member(Member::Release { owner, sequence: 1 }));
    f.apply(read(2));
    f.rejected(claim(1, MIN_STAKE));
    f.apply(claim(2, MIN_STAKE));
    f.rejected(read(3));
    f.rejected(claim(2, MIN_STAKE));
    assert_eq!(f.reserved, 0);
    assert_eq!(f.neuron(3).stake, MIN_STAKE);
}
#[test]
fn bonuses_floor_separately_and_dissolving_clears_age() {
    let mut f = Fixture::sale(2);
    let at = START + 5 * YEAR;
    f.edit(1, Edit::Extend(8 * YEAR), at);
    let mut n = f.neuron(1);
    n.stake = MIN_STAKE + 7;
    assert_eq!(power(&n, at), 2 * n.stake + (2 * n.stake) / 4);
    n.delay = YEAR;
    let base = n.stake + n.stake / 8;
    assert_eq!(power(&n, at), base + base / 4);
    f.edit(1, Edit::Start, at);
    let dissolving = f.neuron(1);
    assert_eq!(dissolving.since, 0);
    assert_eq!(power(&dissolving, at), 200 * UNIT);
    assert!(power(&dissolving, dissolving.unlock - YEAR / 2) > 0);
    assert_eq!(power(&dissolving, dissolving.unlock - YEAR / 2 + 1), 0);
    f.edit(1, Edit::Stop, at + YEAR);
    let relocked = f.neuron(1);
    assert_eq!(
        (relocked.unlock, relocked.delay, relocked.since),
        (0, 7 * YEAR, at + YEAR)
    );
}

#[test]
fn retained_preimages_survive_multiple_edits_and_ignore_late_joiners() {
    let mut f = Fixture::sale(130);
    f.edit(130, Edit::Follow(129), START);
    let old = f.neuron(130);
    f.submit(1, 1, Action::Motion, START);
    assert_eq!(f.reserved, 132);
    f.rejected(Command::Poll(
        Poll::Scan {
            id: 1,
            cursor: 1,
            at: START,
        },
        -1,
    ));
    f.scan(1, 0, START);
    assert_eq!(f.proposal(1).cursor, 128);
    assert_eq!(f.slot(1, 1).power, power(&old, START));
    f.rejected(Command::Poll(
        Poll::Vote {
            id: 1,
            owner: principal(2),
            yes: true,
            at: START,
        },
        0,
    ));
    f.edit(130, Edit::Extend(2 * YEAR), START + 1);
    f.edit(130, Edit::Extend(3 * YEAR), START + 2);
    f.edit(130, Edit::Follow(0), START + 3);
    let owner = principal(131);
    f.apply(Command::Member(Member::Read {
        owner,
        sequence: 1,
        at: START + 3,
    }));
    f.apply(Command::Member(Member::Claim {
        owner,
        sequence: 1,
        balance: 100 * UNIT,
        supply: 200 * UNIT,
        delay: YEAR,
        at: START + 4,
    }));
    f.scan(1, 128, START + 5);
    assert_eq!(f.proposal(1).total, 130 * power(&old, START));
    assert_eq!(f.proposal(1).opened, START + 5);
    assert_eq!(f.slot(1, 130).follow, 129);
    assert_eq!(f.slot(1, 129).followers, vec![130]);
    assert!(slot_of(&f.d, 1, 131).is_none());
    f.vote(1, 129, true, START + 6, -1);
    assert!(f.slot(1, 130).copied);
    assert_eq!(f.reserved, 129);
}

#[test]
fn compact_pages_distinguish_zero_preimages_from_absent_and_later_ballots() {
    let mut f = Fixture::sale(131);
    for seat in 129..=131 {
        f.edit(seat, Edit::Start, START);
    }
    let at = START + YEAR + 1;
    f.submit(1, 1, Action::Motion, at);
    f.scan(1, 0, at);
    assert!(ballot_page(&f.d, 1, 0, 128).is_empty());
    // Non-sequential preimages in a short last page. One skip between
    // two saved zeros remains empty, even after the page is scanned.
    for seat in [131, 129] {
        f.edit(seat, Edit::Extend(YEAR), at + 1);
        f.edit(seat, Edit::Extend(2 * YEAR), at + 2);
        assert!(power(&f.neuron(seat), at + 2) > 0);
        assert_eq!(f.slot(1, seat).power, 0);
    }
    assert!(slot_of(&f.d, 1, 130).is_none());
    f.scan(1, 128, at + 3);
    assert_eq!(f.d.pages[&[1, 1]].cells.len(), 3);
    assert_eq!(f.proposal(1).total, 128 * f.slot(1, 1).power);
    f.rejected(Command::Poll(
        Poll::Vote {
            id: 1,
            owner: principal(129),
            yes: true,
            at: at + 4,
        },
        -1,
    ));
    f.submit(2, 2, Action::Motion, at + 5);
    f.scan(2, 0, at + 5);
    f.scan(2, 128, at + 5);
    f.vote(2, 129, true, at + 6, -1);
    assert_eq!(f.slot(2, 129).vote, 1);
    assert!(f.slot(2, 131).power > 0);
    assert_eq!((f.slot(1, 129).power, f.slot(1, 129).vote), (0, 0));
    assert!(slot_of(&f.d, 1, 130).is_none());
    assert_eq!(f.slot(1, 131).power, 0);
    for id in [1, 2] {
        for after in [0, 1, 2, 4, 127, 128, 129, 131, u64::MAX] {
            for limit in [0, 1, 128, u32::MAX] {
                let expected = page(after, limit, 131)
                    .filter_map(|seat| slot_of(&f.d, id, seat))
                    .filter(|b| b.power > 0)
                    .collect::<Vec<_>>();
                assert_eq!(ballot_page(&f.d, id, after, limit), expected);
            }
        }
    }
}

#[test]
fn compact_pages_match_every_frozen_ballot_at_maximum_reverse_edge_density() {
    let mut f = Fixture::sale(MAX_NEURONS);
    // Fill each of the 128 lists in the first page with 64 ordered IDs.
    // The highest ID must survive both the page codec and a copied vote.
    for target in 1..=PAGE {
        for i in 0..64 {
            f.edit(
                MAX_NEURONS - 64 * (target - 1) - i,
                Edit::Follow(target),
                START,
            );
        }
    }
    let mut expected = (1..=MAX_NEURONS)
        .map(|id| {
            let n = f.neuron(id);
            Ballot {
                id,
                owner: n.owner,
                power: power(&n, START),
                follow: n.follow,
                followers: n.followers,
                vote: 0,
                copied: false,
            }
        })
        .collect::<Vec<_>>();
    f.submit(1, PAGE, Action::Motion, START);
    // Change both ends before scanning, then discard a prepared page.
    // The next attempt sees just the preimages already in the owner.
    f.edit(MAX_NEURONS, Edit::Follow(0), START + 1);
    let page = Command::Poll(
        Poll::Scan {
            id: 1,
            cursor: 0,
            at: START + 1,
        },
        -1,
    );
    drop(decide(&f.d, &page).unwrap());
    assert_eq!(f.proposal(1).cursor, 0);
    assert!(slot_of(&f.d, 1, 2).is_none());
    for cursor in (0..MAX_NEURONS).step_by(PAGE as usize) {
        f.scan(1, cursor, START + 2);
    }
    assert_eq!(f.d.pages.len() as u64, MAX_NEURONS.div_ceil(PAGE));
    assert_eq!(f.d.pages[&[1, 0]].followers.len(), 8192);
    f.vote(1, 1, false, START + 3, -1);
    f.rejected(Command::Poll(
        Poll::Vote {
            id: 1,
            owner: principal(1),
            yes: true,
            at: START + 4,
        },
        -1,
    ));
    assert_eq!(f.d.pages[&[1, 0]].followers.len(), 8192);
    for b in &mut expected {
        let target = if b.follow == 0 { b.id } else { b.follow };
        b.vote = match target {
            PAGE => 1,
            1 => 2,
            _ => 0,
        };
        b.copied = b.follow != 0 && b.vote != 0;
        assert_eq!(f.slot(1, b.id), *b);
    }
    for after in [0, 65, 127, 128, 9950] {
        let end = (after + 128).min(expected.len());
        assert_eq!(
            ballot_page(&f.d, 1, after as u64, 128),
            expected[after..end]
        );
    }
}

#[test]
fn incomplete_roll_cancels_without_fees_or_leaked_history_reservations() {
    let mut f = Fixture::sale(258);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    f.poll(
        Poll::Scan {
            id: 1,
            cursor: 128,
            at: START + DAY,
        },
        -260,
    );
    assert_eq!(f.proposal(1).status, "Cancelled");
    assert_eq!((f.neuron(1).held, f.neuron(1).fees), (0, 0));
    assert_eq!(
        (standings(&f.d).open, standings(&f.d).builder, f.reserved),
        (0, 0, 0)
    );
    f.rejected(Command::Poll(
        Poll::Scan {
            id: 1,
            cursor: 128,
            at: START + DAY,
        },
        -1,
    ));
}

#[test]
fn following_does_not_cascade_or_replace_a_direct_vote() {
    let mut f = Fixture::sale(10);
    f.edit(3, Edit::Follow(2), START);
    f.edit(4, Edit::Follow(3), START);
    f.edit(5, Edit::Follow(2), START);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    f.vote(1, 5, true, START + 1, -1);
    let deadline = f.proposal(1).deadline;
    f.vote(1, 2, false, deadline - 1, -1);
    assert_eq!(f.slot(1, 3).vote, 2);
    assert_eq!(f.slot(1, 4).vote, 0);
    assert_eq!(f.slot(1, 5).vote, 1);
    assert!(!f.slot(1, 5).copied);
    assert_eq!(f.proposal(1).deadline, START + 5 * DAY);
    f.rejected(Command::Poll(
        Poll::Vote {
            id: 1,
            owner: principal(3),
            yes: true,
            at: deadline,
        },
        0,
    ));
    f.rejected(Command::Poll(
        Poll::Vote {
            id: 1,
            owner: principal(4),
            yes: true,
            at: START + 5 * DAY,
        },
        0,
    ));
    f.poll(
        Poll::Close {
            id: 1,
            at: START + 5 * DAY,
        },
        -8,
    );
    assert_eq!(f.neuron(1).fees, UNIT);
    assert_eq!(f.reserved, 0);
}

#[test]
fn early_adoption_and_rejection_release_one_hold_each() {
    let mut f = Fixture::sale(4);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    f.vote(1, 2, true, START, -1);
    f.vote(1, 3, true, START, -3);
    assert_eq!(f.proposal(1).status, "Adopted");
    f.submit(2, 1, Action::Motion, START);
    f.scan(2, 0, START);
    f.vote(2, 2, false, START, -1);
    f.vote(2, 3, false, START, -3);
    assert_eq!(f.proposal(2).status, "Rejected");
    assert_eq!((f.neuron(1).held, f.neuron(1).fees), (0, UNIT));
    assert_eq!(f.reserved, 0);
}

fn fee_change(new_fee: u64) -> Action {
    Action::ChangeFee {
        revision: 0,
        fee: new_fee,
    }
}

#[test]
fn closing_one_proposal_releases_only_its_own_reservations() {
    let mut f = Fixture::sale(4);
    f.submit(1, 1, fee_change(2 * UNIT), START);
    f.scan(1, 0, START);
    f.submit(2, 2, fee_change(2 * UNIT), START);
    f.scan(2, 0, START);
    assert_eq!(f.reserved, 10);
    f.vote(1, 2, true, START, -1);
    f.vote(2, 1, false, START, -1);
    f.vote(2, 3, true, START, -1);
    f.vote(2, 4, true, START, -1);
    assert_eq!(f.reserved, 6);
    assert_eq!(f.proposal(2).status, "Open");
    let at = START + 5 * DAY;
    let wrong = Command::Poll(Poll::Close { id: 1, at }, -4);
    assert_eq!(
        decide(&f.d, &wrong).err().as_deref(),
        Some("stale voting reservation")
    );
    f.poll(Poll::Close { id: 1, at }, -3);
    assert_eq!(f.reserved, 3);
    assert_eq!(f.d.active[0].id, 2);
    f.poll(Poll::Close { id: 2, at }, -1);
    assert_eq!(f.reserved, 2);
    assert!(f.d.active.is_empty());
    assert_eq!(f.d.mandates.first_key_value(), Some((&[at, 1], &1)));
    let expire = |id, time, unused| {
        Command::Policy(Policy::Expire {
            id,
            at: time,
            unused,
        })
    };
    f.rejected(expire(1, at + 8 * DAY - 1, 1));
    f.rejected(expire(1, at + 8 * DAY, 2));
    f.apply(expire(1, at + 8 * DAY, 1));
    f.rejected(expire(1, at + 8 * DAY, 1));
    assert_eq!(f.reserved, 1);
    assert_eq!(f.d.mandates.first_key_value(), Some((&[at, 2], &1)));
    f.apply(expire(2, at + 8 * DAY, 1));
    assert_eq!(f.reserved, 0);
    assert!(f.d.mandates.is_empty());
}

#[test]
fn proposer_and_followers_can_finish_on_the_last_page() {
    let mut f = Fixture::sale(3);
    f.edit(2, Edit::Follow(1), START);
    f.submit(1, 1, Action::Motion, START);
    f.poll(
        Poll::Scan {
            id: 1,
            cursor: 0,
            at: START,
        },
        -4,
    );
    assert_eq!(f.proposal(1).status, "Adopted");
    assert!(f.slot(1, 2).copied);
    assert_eq!(f.neuron(1).held, 0);
    assert_eq!(f.reserved, 0);
    assert!(f.d.active.is_empty());
}

#[test]
fn full_voting_round_survives_council_watermark_and_priority_traffic() {
    let cfg = config(3);
    root::reset_for_graph(cfg.clone());
    for id in 1..=3 {
        commit(register(3, id, 100 * UNIT)).unwrap();
    }
    commit(activate(3)).unwrap();
    let next_index = || root::read(|app| Ok(app.history().stats(1)?.unwrap().next_index));
    let before = next_index();
    let submit = || {
        ballot::dispatch(Poll::Submit {
            id: 1,
            owner: principal(1),
            at: START,
            title: "Test change".into(),
            action: fee_change(2 * UNIT),
            config: cfg.clone(),
        })
    };

    // Five slots cover the decision but would strand execution.
    // A refusal must leave both the fee and log unchanged.
    root::with(|app| app.audit().leave_council_room(5));
    assert!(submit().unwrap_err().contains("history full"));
    assert_eq!(next_index(), before);
    assert_eq!(select(|d| d.submitted_seats), 0);
    assert!(proposal(1).is_none());
    assert_eq!(select(|d| neuron_of(d, 1).unwrap().held), 0);
    root::with(|app| app.audit().leave_council_room(6));
    submit().unwrap();
    assert_eq!(select(|d| d.submitted_seats), 3);

    let edit = |edit| {
        commit(Command::Member(Member::Edit {
            owner: principal(3),
            edit,
            at: START + 1,
        }))
    };
    assert!(
        edit(Edit::Extend(2 * YEAR))
            .unwrap_err()
            .contains("history full")
    );
    edit(Edit::Start).unwrap();
    ballot::dispatch(Poll::Scan {
        id: 1,
        cursor: 0,
        at: START + 2,
    })
    .unwrap();
    for voter in [2, 3] {
        ballot::dispatch(Poll::Vote {
            id: 1,
            owner: principal(voter),
            yes: true,
            at: START + 3,
        })
        .unwrap();
    }
    let p = proposal(1).unwrap();
    assert_eq!(p.status, "Open");
    assert_eq!(p.supporters, 3);
    assert_eq!(p.yes, p.total);
    ballot::dispatch(Poll::Close {
        id: 1,
        at: p.deadline,
    })
    .unwrap();
    assert_eq!(proposal(1).unwrap().status, "Adopted");
    assert_eq!(next_index(), before + 6);
    commit(Command::Policy(Policy::Fee {
        id: 1,
        at: p.deadline + DAY,
        transfer_fee: cfg.token_fee,
    }))
    .unwrap();
    assert_eq!(proposal(1).unwrap().status, "Executed");
    assert_eq!(next_index(), before + 7);
    assert_eq!(stats().fee, 2 * UNIT);
    assert_eq!(select(|d| neuron_of(d, 1).unwrap().held), 0);
    root::with(|app| {
        let left = crate::audit::COUNCIL_EXIT_SLOTS - 1;
        assert!(app.audit().available(1, left)?);
        assert!(!app.audit().available(1, left + 1)?);
        Ok(())
    });
}

#[test]
fn cast_thresholds_are_strict_and_quorum_uses_all_power() {
    let mut f = Fixture::sale(3);
    f.submit(1, 1, fee_change(2 * UNIT), START);
    let mut p = f.proposal(1);
    p.total = 100;
    p.supporters = 2;
    for (yes, no, passes) in [
        (67, 33, false),
        (68, 32, true),
        (20, 0, true),
        (19, 0, false),
    ] {
        p.yes = yes;
        p.no = no;
        assert_eq!(p.passes(), passes);
    }
    p.yes = 70;
    p.supporters = 1;
    assert!(!p.passes());
    p.action = Action::Motion;
    for (yes, no, passes) in [(3, 0, true), (2, 0, false), (50, 50, false), (51, 49, true)] {
        p.yes = yes;
        p.no = no;
        assert_eq!(p.passes(), passes);
    }
    p.total = u64::MAX;
    p.no = 0;
    p.yes = u64::MAX;
    assert!(p.passes());
}

#[test]
fn critical_votes_have_no_following_or_early_close_and_policy_rechecks_revision() {
    let mut f = Fixture::sale(4);
    f.edit(2, Edit::Follow(1), START);
    for id in 1..=2 {
        f.submit(id, id, fee_change((id + 1) * UNIT), START);
        f.scan(id, 0, START);
        assert_eq!(f.proposal(id).supporters, 1);
        assert_eq!(f.slot(id, 3 - id).vote, 0);
        f.vote(id, 3 - id, true, START, -1);
        f.vote(id, 3, true, START, -1);
        assert_eq!(f.proposal(id).status, "Open");
        f.rejected(Command::Poll(
            Poll::Close {
                id,
                at: START + 5 * DAY - 1,
            },
            -1,
        ));
        f.poll(
            Poll::Close {
                id,
                at: START + 5 * DAY,
            },
            -2,
        );
        assert_eq!(f.proposal(id).status, "Adopted");
    }
    let execute = |id, at| {
        Command::Policy(Policy::Fee {
            id,
            at,
            transfer_fee: 10_000,
        })
    };
    f.rejected(execute(1, START + 6 * DAY - 1));
    f.apply(execute(1, START + 6 * DAY));
    f.rejected(execute(2, START + 6 * DAY));
    f.rejected(execute(1, START + 6 * DAY));
    assert_eq!(standings(&f.d).revision, 1);
    assert_eq!(standings(&f.d).fee, 2 * UNIT);
    assert_eq!(f.proposal(2).fee, UNIT);
    assert_eq!(f.reserved, 1);
    f.apply(Command::Policy(Policy::Expire {
        id: 2,
        at: START + 13 * DAY,
        unused: 1,
    }));
    assert_eq!(f.reserved, 0);
}

#[test]
fn external_effect_is_bound_to_kind_and_reserves_late_completion() {
    let mut f = Fixture::sale(4);
    f.submit(
        1,
        1,
        Action::Grant {
            icp: false,
            recipient: principal(88),
            gross: UNIT,
        },
        START,
    );
    f.scan(1, 0, START);
    f.vote(1, 2, true, START, -1);
    f.poll(
        Poll::Close {
            id: 1,
            at: START + 5 * DAY,
        },
        -3,
    );
    let start = |kind, at| Command::Policy(Policy::Start { id: 1, kind, at });
    let done = || Command::Policy(Policy::Executed { id: 1 });
    f.rejected(done());
    f.rejected(start(Effect::Grant, START + 6 * DAY - 1));
    f.rejected(start(Effect::Grant, START + 13 * DAY));
    f.rejected(start(Effect::Upgrade, START + 6 * DAY));
    assert_eq!(f.reserved, 2);
    f.rejected(Command::Policy(Policy::RetryGrant {
        id: 1,
        at: START + 6 * DAY,
    }));
    f.apply(start(Effect::Grant, START + 13 * DAY - 1));
    f.rejected(Command::Policy(Policy::Expire {
        id: 1,
        at: START + 13 * DAY,
        unused: 2,
    }));
    f.rejected(start(Effect::Grant, START + 13 * DAY - 1));
    f.rejected(Command::Policy(Policy::Failed {
        id: 1,
        kind: Effect::Upgrade,
    }));
    assert_eq!(f.reserved, 1);
    f.apply(done());
    assert_eq!(f.proposal(1).status, "Executed");
    f.rejected(done());
    assert_eq!(f.reserved, 0);
}

#[test]
fn finalizing_a_different_proposal_preserves_the_building_snapshot() {
    let mut f = Fixture::sale(6);
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    let build = START + 4 * DAY - 1;
    f.submit(2, 2, Action::Motion, build);
    let frozen = power(&f.neuron(1), build);
    f.poll(
        Poll::Close {
            id: 1,
            at: build + 1,
        },
        -6,
    );
    assert_eq!(f.reserved, 7);
    assert_eq!(f.neuron(1).held, 0);
    f.scan(2, 0, build + 1);
    assert_eq!(f.slot(2, 1).power, frozen);
    assert!(power(&f.neuron(1), build) > frozen);
}

#[path = "motion_key_tests.rs"]
mod motion_key_tests;

#[test]
fn first_remote_attempt_uses_its_pair_at_the_watermark_but_a_new_attempt_cannot() {
    for kind in [Effect::Grant, Effect::Upgrade] {
        let cfg = config(3);
        root::reset_for_graph(cfg.clone());
        for id in 1..=3 {
            commit(register(3, id, 100 * UNIT)).unwrap();
        }
        commit(activate(3)).unwrap();
        let action = match kind {
            Effect::Grant => Action::Grant {
                icp: false,
                recipient: principal(8),
                gross: UNIT,
            },
            Effect::Upgrade => Action::Upgrade(Upgrade {
                app: cfg.apps[0],
                old_hash: vec![1; 32],
                new_hash: vec![2; 32],
                args_hash: vec![3; 32],
            }),
        };
        let submit = || {
            ballot::dispatch(Poll::Submit {
                id: 1,
                owner: principal(1),
                at: START,
                title: "Fund a first attempt".into(),
                action: action.clone(),
                config: cfg.clone(),
            })
        };
        root::with(|app| app.audit().leave_council_room(6));
        assert!(submit().unwrap_err().contains("history full"));
        assert_eq!(select(|d| d.submitted_seats), 0);
        root::with(|app| app.audit().leave_council_room(7));
        submit().unwrap();
        ballot::dispatch(Poll::Scan {
            id: 1,
            cursor: 0,
            at: START,
        })
        .unwrap();
        for n in [2, 3] {
            ballot::dispatch(Poll::Vote {
                id: 1,
                owner: principal(n),
                yes: true,
                at: START,
            })
            .unwrap();
        }
        let decided = START + 5 * DAY;
        let at = decided + DAY;
        ballot::dispatch(Poll::Close { id: 1, at: decided }).unwrap();
        let before = crate::audit::council_counters();
        assert_eq!(select(|d| d.mandates.get(&[decided, 1]).copied()), Some(2));
        match kind {
            Effect::Grant => {
                root::with(|app| app.council().grant_started(app.audit(), 1, decided, at)).unwrap();
            }
            Effect::Upgrade => {
                root::with(|app| app.council().upgrade_started(app.audit(), 1, at)).unwrap();
                // A repeated handoff asks for the original workflow.
                root::with(|app| app.council().upgrade_started(app.audit(), 1, at)).unwrap();
            }
        }
        assert_eq!(
            crate::audit::council_counters(),
            (before.0 + 1, before.1 - 1)
        );
        assert!(select(|d| d.mandates.is_empty()));
        match kind {
            Effect::Grant => {
                root::with(|app| app.council().grant_failed(app.audit(), 1)).unwrap();
                let result =
                    root::with(|app| app.council().grant_started(app.audit(), 1, decided, at + 1));
                assert!(result.unwrap_err().contains("history full"));
                assert!(!select(|d| d.executions.contains(&1)));
            }
            Effect::Upgrade => {
                policy::expire_one(decided + 8 * DAY);
                assert!(select(|d| d.executions.contains(&1)));
                root::with(|app| app.council().executed(app.audit(), 1)).unwrap();
                assert_eq!(proposal(1).unwrap().status, "Executed");
            }
        }
        assert_eq!(
            crate::audit::council_counters(),
            (before.0 + 2, before.1 - 2)
        );
    }
}

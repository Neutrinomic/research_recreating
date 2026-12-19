use super::*;
use crate::{
    council::{self, Ballot, neuron_of},
    types::{Action, DAY, Neuron, Stats, UNIT, YEAR},
};
use cdk_rsx::Principal;

const SUPPLY: u64 = 125_000_000_000_000;
const GENESIS: u64 = 100;
const END: u64 = GENESIS + 3 * DAY;
const HIGH: u64 = 257;

fn fixture() -> Data {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut d = Data::default();
    d.launch_rewards = pack(&RewardParameters {
        initial_reward_rate_basis_points: 500,
        final_reward_rate_basis_points: 500,
        ..Default::default()
    });
    let mut tx = Tx::new(&d);
    tx.plan.stats = Stats {
        live: true,
        neurons: HIGH,
        ..Default::default()
    };
    tx.plan.reward.state = Some(State {
        genesis: GENESIS,
        initial_supply: SUPPLY,
        ..State::default()
    });
    for id in 1..=HIGH {
        tx.save(Neuron {
            owner: Principal::self_authenticating(id.to_be_bytes()),
            id,
            stake: 100 * UNIT,
            delay: YEAR,
            unlock: 0,
            since: GENESIS,
            held: 0,
            fees: 0,
            follow: 0,
            followers: vec![],
            withdrawing: false,
        });
    }
    let changes = tx.plan;
    council::apply(&mut d, changes);
    for id in [1, 2, HIGH] {
        let c = Command::Maturity(maturity::Change::Edit {
            id,
            owner: d.neurons[&id].owner,
            revision: 0,
            edit: maturity::Edit::Auto(true),
            at: GENESIS,
        });
        let plan = council::decide(&d, &c).unwrap();
        council::apply(&mut d, plan);
    }
    d
}

// Synthetic frozen rolls deliberately disagree with current stake. The
// second page has no eligible voters and is absent from both roll indexes.
fn enroll(d: &mut Data, id: u64, deadline: u64, votes: &[(u64, u64, u8, bool)]) {
    let mut tx = Tx::new(d);
    let mut p = Proposal {
        id,
        proposer: 1,
        title: "Poll".into(),
        action: Action::Motion,
        fee: UNIT,
        created: GENESIS,
        high: HIGH,
        cursor: HIGH,
        total: 0,
        yes: 0,
        no: 0,
        supporters: 1,
        opened: GENESIS,
        deadline,
        decided: deadline,
        status: "Adopted".into(),
    };
    for &(seat, power, vote, copied) in votes {
        p.total += power;
        if vote == 1 {
            p.yes += power;
        }
        if vote == 2 {
            p.no += power;
        }
        tx.plan.ballots.insert(
            [id, seat],
            Ballot {
                id: seat,
                owner: d.neurons[&seat].owner,
                power,
                vote,
                follow: 0,
                followers: vec![],
                copied,
            },
        );
    }
    closed(&mut tx, &p);
    tx.plan.proposals.insert(id, p);
    let plan = tx.plan;
    council::apply(d, plan);
}

fn open(d: &Data, at: u64, supply: u64) -> Change {
    let s = read(d);
    Change::Open {
        revision: s.revision,
        at,
        supply,
        has_polls: s.queued != 0,
    }
}

fn page(d: &Data, at: u64) -> Change {
    let s = read(d);
    Change::Page {
        revision: s.revision,
        at,
        release: s.event.unwrap().release(),
    }
}

// Every step must be safe to repeat across a missing client reply.
fn dispatch(d: &mut Data, c: Change) -> i32 {
    let delta = audit(&c).2;
    let cmd = Command::Reward(c);
    let plan = council::decide(d, &cmd).unwrap();
    council::apply(d, plan);
    assert!(council::decide(d, &cmd).is_err());
    delta
}

#[test]
fn aggregate_across_pages_excludes_late_polls_and_preserves_every_slot() {
    let mut d = fixture();
    let empty = open(&d, GENESIS + DAY, SUPPLY);
    assert_eq!(dispatch(&mut d, empty), 0);
    let carry = SUPPLY * 4 / (20 * 1461);
    assert_eq!(status(&d).carried, carry);
    enroll(
        &mut d,
        1,
        END - 1,
        &[(1, 3, 1, false), (2, 2, 2, false), (HIGH, 7, 0, false)],
    );
    enroll(
        &mut d,
        2,
        END,
        &[(1, 1, 2, false), (2, 4, 1, false), (HIGH, 2, 1, true)],
    );
    let supply = SUPPLY - 10_000;
    let start = open(&d, END, supply);
    let mut reserved = 2 * slots(HIGH) + dispatch(&mut d, start);
    assert_eq!(status(&d).phase, "Counting");
    let at = END + 1;
    let c = page(&d, at);
    reserved += dispatch(&mut d, c);
    enroll(&mut d, 3, at, &[(2, 4, 1, false)]);
    assert_eq!(status(&d).queued, 1);
    for _ in 1..6 {
        let c = page(&d, at);
        reserved += dispatch(&mut d, c);
    }
    assert_eq!(status(&d).phase, "Crediting");
    assert_eq!(status(&d).total_distributed, 0);
    let first = page(&d, at);
    reserved += dispatch(&mut d, first);
    assert_eq!(read(&d).event.unwrap().cursor, PAGE);
    for _ in 0..2 {
        let c = page(&d, at);
        reserved += dispatch(&mut d, c);
    }
    assert_eq!(reserved, 0);
    assert!(d.reward_shares.is_empty());
    assert_eq!(d.reward_polls.len(), 1);
    let expected = |weight: u64| (carry * 20 * 1461 + 2 * 4 * supply) * weight / (20 * 1461 * 12);
    for (id, weight) in [(1, 4), (2, 6), (HIGH, 2)] {
        assert_eq!(
            maturity::staked(&d, &neuron_of(&d, id).unwrap(), at),
            expected(weight)
        );
    }
    let result = status(&d);
    assert_eq!(result.phase, "Idle");
    assert_eq!(result.round, 3);
    assert_eq!(result.last_proposals, 2);
    assert_eq!(result.carried, 0);
    assert_eq!(
        result.last_distributed,
        expected(4) + expected(6) + expected(2)
    );
    assert_eq!(result.last_budget, expected(12));
    let next = END + DAY;
    let begin = open(&d, next, supply);
    let mut reserved = slots(HIGH) + dispatch(&mut d, begin);
    for _ in 0..6 {
        let c = page(&d, next);
        reserved += dispatch(&mut d, c);
    }
    assert_eq!(reserved, 0);
    assert!(d.reward_polls.is_empty());
    assert_eq!(status(&d).last_proposals, 1);
    assert_eq!(status(&d).last_distributed, supply * 4 / (20 * 1461));
    assert_eq!(
        status(&d).total_distributed,
        result.last_distributed + status(&d).last_distributed
    );
}

#[test]
fn reject_early_expired_supply_and_impossible_quota_before_any_credit() {
    let mut d = fixture();
    let rejected = |d: &Data, c: Change| assert!(council::decide(d, &Command::Reward(c)).is_err());
    rejected(&d, open(&d, GENESIS + DAY - 1, SUPPLY));
    rejected(&d, open(&d, END, SUPPLY + 1));
    d.windows.insert([END, 99], 10);
    rejected(&d, open(&d, END, SUPPLY));
    d.windows.remove(&[END, 99]);
    let stale = open(&d, END, SUPPLY);
    enroll(&mut d, 1, END, &[(1, 123, 1, false)]);
    rejected(&d, stale);
    let begin = open(&d, END, SUPPLY);
    dispatch(&mut d, begin);
    rejected(
        &d,
        Change::Page {
            revision: 1,
            at: END,
            release: slots(HIGH) - 1,
        },
    );
    rejected(&d, page(&d, END - 1));
    assert_eq!(status(&d).total_distributed, 0);
    assert!(d.reward_shares.is_empty());
}

#[test]
fn launch_reserves_room_until_the_first_possible_rewarded_motion() {
    let mut p = parameters(&fixture());
    let limit = u64::MAX / 3;
    let supply = limit - limit / 3000;
    assert!(rate_math::budget(&p, 0, 1, supply, 0).unwrap().available() <= limit - supply);
    assert!(validate_launch(&p, supply).is_err());
    assert!(validate_launch(&p, SUPPLY).is_ok());
    p.round_duration_seconds = YEAR;
    assert!(validate_launch(&p, limit).is_err());
    assert!(validate_launch(&RewardParameters::default(), limit).is_ok());
}

#[test]
fn disabled_legacy_and_lifetime_limit_cannot_create_rewards() {
    let mut d = fixture();
    let mut s = read(&d);
    s.initial_supply = u64::MAX / 3;
    d.reward_state = pack(&s);
    assert!(council::decide(&d, &Command::Reward(open(&d, END, s.initial_supply))).is_err());
    d.launch_rewards.clear();
    d.reward_state.clear();
    assert_eq!(status(&d).phase, "Disabled");
    assert!(council::decide(&d, &Command::Reward(open(&d, END, SUPPLY))).is_err());
    assert!(d.reward_state.is_empty());
}

#[test]
fn participation_on_multiple_motions_is_weighted_per_poll() {
    // One seat owns 10% of the power. All vote once, then only that seat
    // participates in three other decisions. This characterizes the SNS
    // incentive even if several proposals have different proposers.
    let mut d = fixture();
    enroll(&mut d, 1, END, &[(1, 100, 1, false), (2, 900, 1, false)]);
    for id in 2..=4 {
        enroll(&mut d, id, END, &[(1, 100, 1, false), (2, 900, 0, false)]);
    }
    let start = open(&d, END, SUPPLY);
    dispatch(&mut d, start);
    for _ in 0..15 {
        let c = page(&d, END + 1);
        dispatch(&mut d, c);
    }
    let result = status(&d);
    assert_eq!(result.phase, "Idle");
    assert_eq!(result.last_proposals, 4);
    for (id, weight) in [(1, 400), (2, 900)] {
        assert_eq!(
            maturity::staked(&d, &neuron_of(&d, id).unwrap(), END + 1),
            SUPPLY * 3 * 4 * weight / (20 * 1461 * 1300)
        );
    }
}

use super::*;
use crate::council::permissions;
use crate::{
    council::{self, Proposal, membership, standings},
    types::{Action, RewardParameters, Stats, UNIT, YEAR},
};

fn p(id: u8) -> Principal {
    Principal::from_slice(&[id, 1])
}

const FEE: u64 = 10_000;
const NOW: u64 = 1_000;
const GROSS: u64 = 20 * UNIT;

fn setup() -> Data {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut d = Data::default();
    d.stats = pack(&Stats {
        live: true,
        neurons: 2,
        proposals: 1,
        ..Stats::default()
    });
    // A follow cycle gives a parent both a followee and an inbound edge.
    for id in 1..=2 {
        let n = Neuron {
            id,
            owner: p(id as u8),
            stake: 100 * UNIT,
            fees: UNIT,
            held: 0,
            since: 37,
            delay: YEAR,
            unlock: 0,
            follow: 3 - id,
            followers: vec![3 - id],
            withdrawing: false,
        };
        d.owners.insert(n.owner, id);
        d.neurons.insert(id, n.into());
    }
    let key = motion_key::MotionKey {
        revision: 7,
        principal: Some(p(3)),
        last_old_proposal: 0,
    };
    d.motion_keys.insert(1, pack(&key));
    d
}
fn request(d: &Data, parent: u64, memo: u64) -> Request {
    Request {
        owner: p(1),
        parent,
        gross: GROSS,
        memo,
        token: p(4),
        governance: p(5),
        fee: FEE,
        operation: memo + 1,
        created_ns: NOW * 1_000_000_000 + 234,
        epoch: d.epoch.get(&p(1)).copied().unwrap_or_default(),
        reserve_key: grant(d, parent).is_some(),
    }
}
fn record(d: &mut Data, c: Command) -> i32 {
    let plan = council::decide(d, &c).unwrap();
    council::apply(d, plan);
    council::audit(&c).2
}
fn held(d: &mut Data, parent: u64, memo: u64) -> Entry {
    held_amount(d, parent, memo, GROSS)
}
fn held_amount(d: &mut Data, parent: u64, memo: u64, gross: u64) -> Entry {
    let mut r = request(d, parent, memo);
    r.gross = gross;
    let reserved = 1 + i32::from(r.reserve_key);
    let delta = permissions::slots(d, parent);
    assert_eq!(
        record(
            d,
            permissions::checked(Command::Split(Change::Reserve(r)), None, delta)
        ),
        reserved + delta
    );
    let key = Route::Split(p(1), memo);
    let s = lookup(d, key).unwrap();
    let pay = Payment {
        id: s.operation,
        ledger: s.intent.ledger,
        sender: s.intent.to,
        from: s.intent.from.clone(),
        to: s.intent.to,
        sub: s.intent.sub.clone(),
        gross: s.intent.gross,
        fee: s.intent.fee,
        memo: funds::memo(s.operation),
        created_at_time: s.created_ns,
        attempts: 1,
        last_attempt: s.created_ns,
        block: None,
        failed: false,
    };
    let e = Entry {
        key,
        flow: Flow::Payment(7),
        payment: pay,
        bytes: vec![],
        deadline: u64::MAX,
    };
    assert!(authorized(d, &e));
    e
}
fn terminal(e: &Entry, release_key: bool) -> Command {
    Command::Split(Change::Settle {
        key: e.key,
        payment: e.payment.clone(),
        at: NOW + 1,
        release_key,
    })
}

#[test]
fn split_preserves_identity_age_debt_and_auto_policy_but_never_duplicates_maturity() {
    let mut d = setup();
    d.launch_rewards = pack(&RewardParameters {
        initial_reward_rate_basis_points: 500,
        final_reward_rate_basis_points: 500,
        ..RewardParameters::default()
    });
    record(
        &mut d,
        Command::Maturity(maturity::Change::Edit {
            id: 1,
            owner: p(1),
            revision: 0,
            edit: maturity::Edit::Auto(true),
            at: NOW,
        }),
    );
    let mut tx = Tx::new(&d);
    maturity::award(&mut tx, 1, UNIT, NOW).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    let mut e = held(&mut d, 1, 11);
    assert_eq!(d.owners[&p(1)], 1);
    assert_eq!(standings(&d).neurons, 3);
    assert_eq!(d.neurons[&3].stake, 0);
    assert_eq!(d.neurons[&2].followers.as_slice(), &[1, 3]);
    assert!(d.neurons[&1].withdrawing);
    assert!(d.neurons[&3].withdrawing);
    assert!(!d.accounts.contains_key(&3));
    assert!(grant(&d, 3).is_none());
    assert_eq!(membership::weight(&d, &neuron_of(&d, 1).unwrap(), NOW), 0);
    assert_eq!(membership::weight(&d, &neuron_of(&d, 3).unwrap(), NOW), 0);
    assert_eq!(e.payment.from, ledger::staking(p(1)));
    assert_eq!(e.payment.sub, ledger::child(p(1), 11));
    e.payment.block = Some(17);
    assert_eq!(record(&mut d, terminal(&e, false)), -1);
    assert!(!authorized(&d, &e));
    let parent = neuron_of(&d, 1).unwrap();
    let child = neuron_of(&d, 3).unwrap();
    assert_eq!(parent.stake, 80 * UNIT);
    assert_eq!(child.stake, GROSS - FEE);
    assert_eq!((parent.fees, child.fees), (UNIT, 0));
    assert_eq!(
        (child.since, child.delay, child.unlock),
        (parent.since, parent.delay, parent.unlock)
    );
    assert_eq!(parent.follow, child.follow);
    assert_eq!(parent.followers, vec![2]);
    assert!(child.followers.is_empty());
    assert_eq!(grant(&d, 3), Some((p(3), 1)));
    assert_eq!(grant(&d, 1), Some((p(3), 7)));
    assert_eq!(motion_key::get(&d, 3).last_old_proposal, 1);
    assert_eq!(maturity::staked(&d, &parent, NOW), UNIT);
    assert_eq!(maturity::staked(&d, &child, NOW), 0);
    let mut tx = Tx::new(&d);
    maturity::award(&mut tx, 3, UNIT, NOW).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    assert_eq!(maturity::staked(&d, &child, NOW), UNIT);
    assert_eq!(account_of(&d, &child), e.payment.sub);
    assert!(council::decide(&d, &terminal(&e, false)).is_err());
    assert!(council::decide(&d, &Command::Split(Change::Reserve(request(&d, 1, 11)))).is_err());
}

#[test]
fn late_confirmation_never_restores_revoked_authority_or_a_departed_followee() {
    let mut d = setup();
    let mut e = held(&mut d, 1, 55);
    record(
        &mut d,
        Command::MotionKey(motion_key::Change {
            owner: p(1),
            expected: 7,
            had_key: true,
            principal: None,
        }),
    );
    let mut tx = Tx::new(&d);
    let mut followee = tx.neuron(2).unwrap();
    tx.detach(&mut followee);
    tx.save(followee);
    let plan = tx.plan;
    council::apply(&mut d, plan);
    assert!(authorized(&d, &e));
    // Interference by a new grant for the same signer cannot approve
    // inheritance under the original revision.
    d.motion_keys.insert(
        1,
        pack(&motion_key::MotionKey {
            revision: 9,
            principal: Some(p(3)),
            last_old_proposal: 0,
        }),
    );
    assert!(authorized(&d, &e));
    e.payment.block = Some(42);
    assert!(council::decide(&d, &terminal(&e, false)).is_err());
    assert_eq!(record(&mut d, terminal(&e, true)), -2);
    assert_eq!(grant(&d, 3), None);
    assert_eq!(grant(&d, 1), Some((p(3), 9)));
    assert_eq!(d.neurons[&1].follow, 0);
    assert_eq!(d.neurons[&3].follow, 0);
}

#[test]
fn partial_or_misbound_receipts_cannot_activate_a_child_or_release_the_hold() {
    let mut d = setup();
    let mut e = held(&mut d, 1, 14);
    assert!(council::decide(&d, &terminal(&e, false)).is_err());
    let mutations: [fn(&mut Payment); 9] = [
        |p| p.id += 1,
        |p| p.from[0] ^= 1,
        |p| p.sub[0] ^= 1,
        |v| v.sender = p(1),
        |v| v.ledger = p(2),
        |p| p.gross += 1,
        |p| p.fee += 1,
        |p| p.memo[0] ^= 1,
        |p| p.created_at_time += 1,
    ];
    for change in mutations {
        let mut bad = e.clone();
        change(&mut bad.payment);
        assert!(!authorized(&d, &bad));
        bad.payment.block = Some(3);
        assert!(council::decide(&d, &terminal(&bad, false)).is_err());
    }
    assert!(d.neurons[&1].withdrawing);
    assert_eq!(d.neurons[&1].stake, 100 * UNIT);
    assert_eq!(d.neurons[&3].stake, 0);
    assert!(authorized(&d, &e));
    e.payment.block = Some(3);
    e.payment.failed = true;
    assert!(council::decide(&d, &terminal(&e, true)).is_err());
}

#[test]
fn only_an_unfunded_decline_can_recycle_a_seat_at_capacity() {
    let mut d = setup();
    let mut stats = standings(&d);
    stats.neurons = MAX_NEURONS - 1;
    d.stats = pack(&stats);
    let mut e = held(&mut d, 1, 1);
    e.payment.failed = true;
    assert_eq!(record(&mut d, terminal(&e, true)), -2);
    assert_eq!(d.neurons[&1].stake, 100 * UNIT);
    assert!(!d.neurons[&1].withdrawing);
    assert_eq!(d.neurons[&2].followers.as_slice(), &[1]);
    assert!(!d.accounts.contains_key(&MAX_NEURONS));
    assert!(d.vacant_children.contains_key(&(p(1), MAX_NEURONS)));
    let mut other = request(&d, 2, 2);
    other.owner = p(2);
    assert!(council::decide(&d, &Command::Split(Change::Reserve(other))).is_err());
    let mut e = held(&mut d, 1, 2);
    assert!(!d.vacant_children.contains_key(&(p(1), MAX_NEURONS)));
    e.payment.block = Some(5);
    assert_eq!(record(&mut d, terminal(&e, false)), -1);
    assert_eq!(standings(&d).neurons, MAX_NEURONS);
    assert_eq!(d.accounts[&MAX_NEURONS].as_slice(), ledger::child(p(1), 2));
    assert!(council::decide(&d, &Command::Split(Change::Reserve(request(&d, 1, 3)))).is_err());
}

#[test]
fn split_admission_enforces_both_minima_owner_epoch_hold_and_follower_bound() {
    let mut d = setup();
    let try_split =
        |d: &Data, r: Request| council::decide(d, &Command::Split(Change::Reserve(r))).is_ok();
    let mut r = request(&d, 1, 7);
    r.owner = p(3);
    assert!(!try_split(&d, r));
    let mut r = request(&d, 1, 7);
    r.gross = MIN_STAKE + FEE - 1;
    assert!(!try_split(&d, r));
    let mut r = request(&d, 1, 7);
    r.gross = MIN_STAKE + FEE;
    assert!(try_split(&d, r));
    let mut r = request(&d, 1, 7);
    r.gross = 89 * UNIT + 1;
    assert!(!try_split(&d, r));
    let mut r = request(&d, 1, 7);
    r.gross = 89 * UNIT;
    assert!(try_split(&d, r));
    d.reads.insert(p(1), [1, 1]);
    assert!(!try_split(&d, request(&d, 1, 7)));
    d.reads.remove(&p(1));
    d.neurons.get_mut(&1).unwrap().held = UNIT;
    assert!(!try_split(&d, request(&d, 1, 7)));
    d.neurons.get_mut(&1).unwrap().held = 0;
    d.neurons.get_mut(&2).unwrap().followers.resize(64, 1);
    let mut entry = held(&mut d, 1, 7);
    assert_eq!(d.neurons[&1].follow, 2);
    assert_eq!(d.neurons[&3].follow, 0);
    assert_eq!(d.neurons[&2].followers.len(), 64);
    entry.payment.block = Some(42);
    record(&mut d, terminal(&entry, false));
    assert_eq!(d.neurons[&3].stake, GROSS - FEE);
    assert_eq!(d.neurons[&3].follow, 0);
    assert_eq!(d.neurons[&1].follow, 2);
    assert_eq!(d.neurons[&2].followers.len(), 64);
    assert!(!d.neurons[&1].withdrawing);
}

#[test]
fn earlier_roll_keeps_the_unsplit_power_and_later_split_spends_only_the_child() {
    let mut d = setup();
    let mut stats = standings(&d);
    stats.builder = 1;
    d.stats = pack(&stats);
    d.proposals.insert(
        1,
        pack(&Proposal {
            id: 1,
            proposer: 2,
            title: "frozen".into(),
            action: Action::Motion,
            fee: UNIT,
            created: NOW,
            high: 2,
            cursor: 0,
            total: 0,
            yes: 0,
            no: 0,
            supporters: 0,
            opened: 0,
            deadline: 0,
            decided: 0,
            status: "Building".into(),
        }),
    );
    let n = d.neurons.get_mut(&1).unwrap();
    n.unlock = NOW + YEAR;
    n.since = 0;
    n.delay = 0;
    n.stake = 120 * UNIT;
    let original = membership::weight(&d, &neuron_of(&d, 1).unwrap(), NOW);
    let mut e = held_amount(&mut d, 1, 90, 70 * UNIT);
    assert_eq!(council::slot_of(&d, 1, 1).unwrap().power, original);
    e.payment.block = Some(71);
    record(&mut d, terminal(&e, false));
    assert_eq!(d.neurons[&3].unlock, NOW + YEAR);
    assert_eq!(council::slot_of(&d, 1, 1).unwrap().power, original);
    assert!(council::slot_of(&d, 1, 3).is_none());
    // A read against the primary cannot encumber a different vault.
    d.reads.insert(p(1), [15, NOW]);
    let mut e = held(&mut d, 3, 91);
    assert_eq!(e.payment.from, ledger::child(p(1), 90));
    assert_eq!(e.payment.sub, ledger::child(p(1), 91));
    e.payment.block = Some(72);
    record(&mut d, terminal(&e, false));
    assert_eq!(d.reads[&p(1)], [15, NOW]);
    assert_eq!(d.neurons[&1].stake, 50 * UNIT);
    assert_eq!(d.neurons[&3].stake, 50 * UNIT - FEE);
    assert_eq!(d.neurons[&4].stake, GROSS - FEE);
    assert_eq!(d.neurons[&4].unlock, NOW + YEAR);
}

#[test]
fn pending_split_inherits_only_uninterrupted_permissions_and_releases_unused_history() {
    use council::permissions::{self, Edit};
    for failed in [false, true] {
        let mut d = setup();
        let change = |revision, edit, mask, delta| {
            Command::Permissions(permissions::Change {
                id: 1,
                actor: p(1),
                target: p(8),
                edit,
                revision,
                mask,
                delta,
            })
        };
        assert_eq!(record(&mut d, change(0, Edit::Add, 9, 2)), 2);
        let mut e = held(&mut d, 1, 91);
        assert_eq!(record(&mut d, change(1, Edit::Remove, 8, -1)), -1);
        assert!(council::decide(&d, &change(2, Edit::Add, 8, 1)).is_err());
        if failed {
            e.payment.failed = true;
        } else {
            e.payment.block = Some(97);
        }
        let delta = permissions::release_delta(&d, 1, failed);
        assert_eq!(delta, if failed { -2 } else { -1 });
        assert!(council::decide(&d, &terminal(&e, failed)).is_err());
        let action = permissions::checked(terminal(&e, failed), None, delta);
        assert_eq!(record(&mut d, action), delta - if failed { 2 } else { 1 });
        assert_eq!(permissions::slots(&d, 3), i32::from(!failed));
        assert_eq!(d.delegates.contains_key(&(p(8), 3)), !failed);
        assert!(d.split_rights.is_empty());
        record(&mut d, change(2, Edit::Remove, 1, -1));
        assert_eq!(permissions::slots(&d, 3), i32::from(!failed));
    }
}

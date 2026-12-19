use super::*;
use crate::{
    council,
    types::{Action, RewardParameters, Stats, UNIT, YEAR},
};

fn principal(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn owner(id: u64) -> Principal {
    principal(50 + id as u8)
}
fn config() -> Network {
    Network::from(crate::types::Config {
        governance: principal(1),
        root: principal(2),
        swap: principal(3),
        token: principal(4),
        icp: principal(5),
        apps: vec![],
        opens: 1,
        closes: 10,
        pool: 1_000 * UNIT,
        reserve: 100 * UNIT,
        min_raise: 2 * UNIT,
        min_buyers: 2,
        min_bid: UNIT,
        max_bid: UNIT,
        cap: 2 * UNIT,
        icp_fee: 10_000,
        token_fee: 10_000,
    })
}

fn fixture(count: u64, free: u64) -> Data {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut d = Data::default();
    d.launch_rewards = pack(&RewardParameters {
        initial_reward_rate_basis_points: 500,
        final_reward_rate_basis_points: 500,
        ..Default::default()
    });
    d.stats = pack(&Stats {
        live: true,
        neurons: count,
        ..Default::default()
    });
    let mut tx = Tx::new(&d);
    for id in 1..=count {
        tx.save(Neuron {
            id,
            owner: owner(id),
            stake: 10 * UNIT,
            fees: 0,
            held: 0,
            delay: YEAR,
            unlock: 0,
            since: 1,
            follow: 0,
            followers: vec![],
            withdrawing: false,
        });
        award(&mut tx, id, free, 1).unwrap();
    }
    let plan = tx.plan;
    council::apply(&mut d, plan);
    d
}

// Apply the same checked command as the private Store service. An error
// means no writes, even when the rejected command computed an unlock.
fn send(d: &mut Data, c: Change) -> Result<i32, String> {
    let cmd = Command::Maturity(c);
    let p = council::decide(d, &cmd)?;
    council::apply(d, p);
    Ok(cmd.metadata().2)
}

fn change(id: u64, revision: u64, edit: Edit, at: u64) -> Change {
    Change::Edit {
        id,
        owner: owner(id),
        revision,
        edit,
        at,
    }
}
fn payout(percent: u8, to: Option<Principal>) -> Edit {
    Edit::Disburse {
        percent,
        config: config(),
        recipient: to.map(|owner| Recipient {
            owner,
            subaccount: Some(vec![9; 32]),
        }),
    }
}

fn begin(d: &mut Data, id: u64, op: u64, at: u64) -> Result<Entry, String> {
    let b = balance(d, id);
    let claim = &b.queue[0];
    let intent = claim.intent.clone();
    let retry = b.declined.is_some();
    let delta = send(
        d,
        Change::Begin {
            id,
            operation: op,
            intent: intent.clone(),
            retry,
            at,
        },
    )?;
    assert_eq!(delta, if retry { 1 } else { -1 });
    let now = at * 1_000_000_000;
    let payment = Payment {
        id: op,
        ledger: intent.ledger,
        sender: claim.governance,
        from: intent.from,
        to: intent.to,
        sub: intent.sub,
        gross: intent.gross,
        fee: 0,
        memo: funds::memo(op),
        created_at_time: now,
        attempts: 1,
        last_attempt: now,
        block: None,
        failed: false,
    };
    let entry = Entry {
        key: intent.key,
        flow: Flow::Payment(op + 100),
        bytes: ledger::encode(&payment).unwrap(),
        payment,
        deadline: u64::MAX,
    };
    assert!(authorized(d, &entry));
    Ok(entry)
}
fn finish(d: &mut Data, id: u64, entry: &Entry, at: u64) -> Result<i32, String> {
    send(
        d,
        Change::Settle {
            id,
            key: entry.key,
            payment: entry.payment.clone(),
            at,
        },
    )
}

#[test]
fn same_day_sns_queue_uses_remaining_free_and_oldest_recipient() {
    // Same amounts and percentages as the pinned SNS governance fixture.
    let mut d = fixture(1, 1_000_000);
    let receiver = principal(99);
    for (index, (percentage, to)) in [(50, Some(receiver)), (50, None), (100, Some(receiver))]
        .into_iter()
        .enumerate()
    {
        let c = change(1, index as u64 + 1, payout(percentage, to), 0);
        assert_eq!(send(&mut d, c).unwrap(), 2);
        let b = balance(&d, 1);
        assert_eq!(b.free, [500_000, 250_000, 0][index]);
        assert_eq!(
            b.queue[index].intent.gross,
            [500_000, 250_000, 250_000][index]
        );
        assert_eq!(b.queue[index].intent.to, to.unwrap_or(owner(1)));
        assert_eq!(b.queue[index].due, WAIT);
        assert!(
            send(
                &mut d,
                change(1, index as u64 + 1, payout(percentage, to), 0)
            )
            .is_err()
        );
    }
    assert!(due_heads(&d, WAIT - 1).is_empty());
    assert!(begin(&mut d, 1, 1, WAIT - 1).is_err());
    let mut paid = BTreeMap::new();
    for op in 1..=3 {
        assert_eq!(due_heads(&d, WAIT), [1]);
        let mut e = begin(&mut d, 1, op, WAIT).unwrap();
        assert_eq!(e.key, Route::Maturity(1, op + 1));
        assert_eq!(e.payment.from, ledger::mint());
        assert_eq!(e.payment.fee, 0);
        assert!(due_heads(&d, WAIT).is_empty());
        assert!(begin(&mut d, 1, op + 1, WAIT).is_err());
        assert!(finish(&mut d, 1, &e, WAIT).is_err());
        e.payment.block = Some(op + 20);
        for f in [
            |p: &mut Payment| p.sub = vec![7; 32],
            |p: &mut Payment| p.to = principal(32),
            |p: &mut Payment| p.from.clear(),
            |p: &mut Payment| p.gross += 1,
            |p: &mut Payment| p.memo.clear(),
            |p: &mut Payment| p.fee = 1,
            |p: &mut Payment| p.sender = principal(100),
            |p: &mut Payment| p.created_at_time -= 1,
        ] {
            let mut bad = e.clone();
            f(&mut bad.payment);
            assert!(!authorized(&d, &bad));
            assert!(finish(&mut d, 1, &bad, WAIT).is_err());
        }
        assert_eq!(finish(&mut d, 1, &e, WAIT).unwrap(), -1);
        *paid.entry(e.payment.to).or_insert(0u64) += e.payment.gross;
        assert!(finish(&mut d, 1, &e, WAIT).is_err());
        assert!(!authorized(&d, &e));
    }
    assert_eq!(paid[&receiver], 750_000);
    assert_eq!(paid[&owner(1)], 250_000);
    assert!(d.mint_queue.is_empty());
    let b = balance(&d, 1);
    assert!(b.queue.is_empty());
    assert_eq!(b.latest.unwrap().block, 23);
    assert_eq!(b.free, 0);
}

#[test]
fn lost_reply_blocks_only_its_neuron_and_cannot_turn_into_a_decline() {
    let mut d = fixture(2, 1_000_000);
    send(&mut d, change(1, 1, payout(50, Some(principal(77))), 0)).unwrap();
    send(&mut d, change(1, 2, payout(50, None), 2 * DAY)).unwrap();
    send(&mut d, change(2, 1, payout(100, None), DAY)).unwrap();
    assert_eq!(due_heads(&d, WAIT), [1]);
    let mut lost = begin(&mut d, 1, 1, WAIT).unwrap();
    lost.payment.attempts = 2;
    lost.payment.failed = true;
    assert!(finish(&mut d, 1, &lost, WAIT + DAY).is_err());
    assert_eq!(due_heads(&d, WAIT + DAY), [2]);
    let mut other = begin(&mut d, 2, 2, WAIT + DAY).unwrap();
    other.payment.block = Some(100);
    finish(&mut d, 2, &other, WAIT + DAY).unwrap();
    assert!(balance(&d, 2).queue.is_empty());
    assert!(due_heads(&d, WAIT + 3 * DAY).is_empty());
    let mut tx = Tx::new(&d);
    award(&mut tx, 1, 12_000, WAIT + DAY).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    lost.payment.failed = false;
    lost.payment.block = Some(99);
    assert!(authorized(&d, &lost));
    finish(&mut d, 1, &lost, WAIT + 3 * DAY).unwrap();
    assert_eq!(due_heads(&d, WAIT + 3 * DAY), [1]);
    assert!(begin(&mut d, 1, 3, WAIT + 2 * DAY - 1).is_err());
    let mut latest = begin(&mut d, 1, 3, WAIT + 3 * DAY).unwrap();
    assert!(finish(&mut d, 1, &lost, WAIT + 3 * DAY).is_err());
    latest.payment.block = Some(101);
    finish(&mut d, 1, &latest, WAIT + 3 * DAY).unwrap();
    assert_eq!(balance(&d, 1).free, 262_000);
}

#[test]
fn definitive_first_refusal_keeps_one_reservation_and_retry_does_not_starve_new_payouts() {
    let mut d = fixture(14, 1_000_000);
    for i in 1..=14 {
        send(&mut d, change(i, 1, payout(100, None), 0)).unwrap();
    }
    assert_eq!(due_heads(&d, WAIT), (1..=8).collect::<Vec<_>>());
    let mut stale = begin(&mut d, 1, 1, WAIT).unwrap();
    stale.payment.failed = true;
    assert_eq!(finish(&mut d, 1, &stale, WAIT).unwrap(), -1);
    assert_eq!(due_heads(&d, WAIT + DAY - 1), (2..=9).collect::<Vec<_>>());
    assert_eq!(due_heads(&d, WAIT + DAY), [2, 1, 3, 4, 5, 6, 7, 8]);
    let mut new = begin(&mut d, 1, 2, WAIT + 100).unwrap();
    assert_eq!(new.key, stale.key);
    assert_eq!(new.payment.to, stale.payment.to);
    assert_eq!(new.payment.gross, stale.payment.gross);
    assert_ne!(new.payment.memo, stale.payment.memo);
    assert!(finish(&mut d, 1, &stale, WAIT + 100).is_err());
    new.payment.block = Some(50);
    finish(&mut d, 1, &new, WAIT + 100).unwrap();
    assert!(balance(&d, 1).queue.is_empty());
    assert_eq!(balance(&d, 1).free, 0);
}

#[test]
fn no_unauthorized_tiny_or_reconfigured_claim_and_queue_size_is_bounded() {
    let mut d = fixture(3, 10_526);
    for percent in [0, 100, 101] {
        assert!(send(&mut d, change(1, 1, payout(percent, None), 0)).is_err());
    }
    let mut tx = Tx::new(&d);
    award(&mut tx, 1, 1, 0).unwrap();
    award(&mut tx, 2, 100 * UNIT, 0).unwrap();
    assert!(award(&mut tx, 3, u64::MAX, 0).is_err());
    let plan = tx.plan;
    council::apply(&mut d, plan);
    assert!(
        send(
            &mut d,
            Change::Edit {
                id: 1,
                owner: owner(2),
                revision: 2,
                edit: payout(100, None),
                at: 0
            }
        )
        .is_err()
    );
    assert!(
        send(
            &mut d,
            change(1, 2, payout(100, Some(config().governance)), 0)
        )
        .is_err()
    );
    assert!(
        send(
            &mut d,
            change(1, 2, payout(100, Some(Principal::anonymous())), 0)
        )
        .is_err()
    );
    send(&mut d, change(1, 2, payout(100, None), 0)).unwrap();
    assert_eq!(balance(&d, 1).queue[0].intent.gross, 10_527);
    for i in 0..MAX_PENDING {
        send(&mut d, change(2, 2 + i as u64, payout(1, None), 0)).unwrap();
    }
    assert!(
        send(
            &mut d,
            change(2, 2 + MAX_PENDING as u64, payout(1, None), 0)
        )
        .is_err()
    );
    assert_eq!(balance(&d, 2).queue.len(), MAX_PENDING);
    d.launch_rewards.clear();
    assert!(send(&mut d, change(3, 1, Edit::Stake(50), 0)).is_err());
    assert!(send(&mut d, change(3, 1, Edit::Auto(true), 0)).is_err());
    assert!(send(&mut d, change(3, 1, payout(100, None), 0)).is_err());
}

#[test]
fn first_preimage_keeps_old_weight_and_auto_compounding_ends_on_dissolution() {
    let mut d = fixture(2, 2 * UNIT);
    let before = neuron_of(&d, 1).unwrap();
    let power = council::membership::weight(&d, &before, 100);
    let mut stats = council::standings(&d);
    stats.builder = 1;
    d.stats = pack(&stats);
    d.proposals.insert(
        1,
        pack(&council::Proposal {
            id: 1,
            proposer: 2,
            title: "In progress".into(),
            action: Action::Motion,
            fee: UNIT,
            created: 100,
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
    send(&mut d, change(1, 1, Edit::Stake(50), 101)).unwrap();
    send(&mut d, change(1, 2, Edit::Auto(true), 102)).unwrap();
    let mut tx = Tx::new(&d);
    award(&mut tx, 1, UNIT, 103).unwrap();
    award(&mut tx, 2, UNIT, 103).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    assert_eq!(council::slot_of(&d, 1, 1).unwrap().power, power);
    assert!(council::membership::weight(&d, &before, 104) > power);
    assert_eq!(balance(&d, 1).staked, 2 * UNIT);
    assert_eq!(balance(&d, 2).free, 3 * UNIT);
    let mut n = before;
    n.unlock = YEAR;
    n.delay = 0;
    d.neurons.insert(1, n.clone().into());
    assert_eq!(staked(&d, &n, YEAR - 1), 2 * UNIT);
    assert_eq!(staked(&d, &n, YEAR), 0);
    // Expiration updates the quoted free balance and invalidates a request
    // signed against the pre-expiry amount.
    assert!(send(&mut d, change(1, 4, payout(100, None), YEAR)).is_err());
    let mut tx = Tx::new(&d);
    release(&mut tx, &n, YEAR);
    n.stake = 0;
    n.unlock = 0;
    tx.save(n);
    let plan = tx.plan;
    council::apply(&mut d, plan);
    let mut tx = Tx::new(&d);
    award(&mut tx, 1, UNIT, YEAR + 1).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    let b = balance(&d, 1);
    assert_eq!((b.free, b.staked), (4 * UNIT, 0));
    send(&mut d, change(1, b.revision, payout(100, None), YEAR + 2)).unwrap();
    assert_eq!(balance(&d, 1).queue[0].intent.gross, 4 * UNIT);
    assert_eq!(council::slot_of(&d, 1, 1).unwrap().power, power);
}

fn request_merge(revision: u64, percent: u8) -> Change {
    Change::Merge(merge::Action::Reserve {
        owner: owner(1),
        id: 1,
        percent,
        revision,
        expected_stake: 10 * UNIT,
        config: config(),
        operation: 8,
        at: 252_460_802,
    })
}
fn merge_entry(d: &Data) -> Entry {
    let key = Route::merge(1, balance(d, 1).revision);
    let at = 252_460_802_000_000_000;
    let payment = Payment {
        id: 8,
        ledger: config().token,
        sender: config().governance,
        from: ledger::mint(),
        to: config().governance,
        sub: ledger::staking(owner(1)),
        gross: merge::held(d, 1),
        fee: 0,
        memo: funds::memo(8),
        created_at_time: at,
        attempts: 1,
        last_attempt: at,
        block: None,
        failed: false,
    };
    let entry = Entry {
        key,
        flow: Flow::Payment(9),
        bytes: ledger::encode(&payment).unwrap(),
        payment,
        deadline: u64::MAX,
    };
    assert!(authorized(d, &entry));
    entry
}
fn finish_merge(d: &mut Data, e: &Entry) -> Result<i32, String> {
    send(
        d,
        Change::Merge(merge::Action::Settle {
            absence: None,
            key: e.key,
            payment: e.payment.clone(),
            at: 252_460_805,
        }),
    )
}

#[test]
fn merge_matches_sns_rounding_and_uncapped_age_fixture() {
    let mut d = fixture(1, 1_000_099);
    assert!(send(&mut d, request_merge(1, 1)).is_err());
    let mut tx = Tx::new(&d);
    award(&mut tx, 1, 1, 2).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    assert_eq!(send(&mut d, request_merge(2, 1)), Ok(1));
    assert_eq!(merge::held(&d, 1), 10_001);
    let mut d = fixture(1, 300_013);
    send(&mut d, request_merge(1, 33)).unwrap();
    assert_eq!(merge::held(&d, 1), 99_004);
    let mut d = fixture(1, 10 * UNIT);
    send(&mut d, request_merge(1, 100)).unwrap();
    let mut e = merge_entry(&d);
    e.payment.block = Some(99);
    assert_eq!(finish_merge(&mut d, &e), Ok(-1));
    assert!(!authorized(&d, &e));
    assert!(finish_merge(&mut d, &e).is_err());
    let n = neuron_of(&d, 1).unwrap();
    assert_eq!(n.stake, 20 * UNIT);
    assert_eq!(252_460_802 - n.since, 126_230_400);
    assert_eq!(balance(&d, 1).free, 0);
    assert_eq!(merge::held(&d, 1), 0);
}

#[test]
fn only_exact_first_refusal_restores_held_maturity_on_top_of_current_balance() {
    let mut d = fixture(1, UNIT);
    send(&mut d, request_merge(1, 50)).unwrap();
    let mut e = merge_entry(&d);
    let mut tx = Tx::new(&d);
    assert!(award(&mut tx, 1, u64::MAX / 3 - UNIT + 1, 3).is_err());
    let mut tx = Tx::new(&d);
    award(&mut tx, 1, 37, 252_460_803).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    send(&mut d, change(1, 3, Edit::Stake(50), 252_460_804)).unwrap();
    assert!(finish_merge(&mut d, &e).is_err());
    for i in 0..11 {
        let mut bad = e.clone();
        bad.payment.block = Some(9);
        match i {
            0 => bad.payment.sub = ledger::staking(owner(2)),
            1 => bad.payment.to = owner(1),
            2 => bad.payment.sender = owner(1),
            3 => bad.payment.ledger = config().icp,
            4 => bad.payment.gross += 1,
            5 => bad.payment.fee = 1,
            6 => bad.payment.id += 1,
            7 => bad.payment.created_at_time += 1_000_000_000,
            8 => bad.payment.memo = funds::memo(9),
            9 => bad.key = Route::merge(1, 3),
            _ => bad.key = Route::Maturity(1, 2),
        }
        assert!(!authorized(&d, &bad));
        assert!(finish_merge(&mut d, &bad).is_err());
    }
    e.payment.failed = true;
    e.payment.attempts = 2;
    assert!(finish_merge(&mut d, &e).is_err());
    e.payment.attempts = 1;
    assert_eq!(finish_merge(&mut d, &e), Ok(-1));
    assert!(finish_merge(&mut d, &e).is_err());
    let b = balance(&d, 1);
    assert_eq!(b.revision, 5);
    assert_eq!(b.staked, (UNIT / 2 + 37) / 2);
    assert_eq!(b.free + b.staked, UNIT + 37);
    assert_eq!(neuron_of(&d, 1).unwrap().stake, 10 * UNIT);
    assert!(send(&mut d, request_merge(1, 50)).is_err());
}

#[test]
fn merge_keeps_countdown_and_refuses_competing_primary_balance_read() {
    for unlock in [20, 300_000_000] {
        let mut d = fixture(1, UNIT);
        let mut tx = Tx::new(&d);
        let mut n = tx.neuron(1).unwrap();
        n.unlock = unlock;
        n.delay = 0;
        n.since = 0;
        tx.save(n);
        let plan = tx.plan;
        council::apply(&mut d, plan);
        d.reads.insert(owner(1), [3, 4]);
        assert!(send(&mut d, request_merge(1, 100)).is_err());
        d.reads.remove(&owner(1));
        send(&mut d, request_merge(1, 100)).unwrap();
        let mut e = merge_entry(&d);
        e.payment.block = Some(50);
        finish_merge(&mut d, &e).unwrap();
        let n = neuron_of(&d, 1).unwrap();
        assert_eq!(
            (n.stake, n.since, n.unlock, n.delay),
            (11 * UNIT, 0, unlock, 0)
        );
    }
}

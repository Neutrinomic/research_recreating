use super::*;
use crate::council;

const START: u64 = 10;
const NOW: u64 = 1_000;
const LIMIT: u64 = 8 * YEAR;

fn owner() -> Principal {
    Principal::from_slice(&[42])
}

fn fixture() -> Data {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let mut d = Data::default();
    d.launch_rewards = pack(&RewardParameters {
        initial_reward_rate_basis_points: 500,
        final_reward_rate_basis_points: 500,
        ..Default::default()
    });
    let mut tx = Tx::new(&d);
    tx.plan.stats.live = true;
    tx.issue(owner(), 100 * UNIT, YEAR, START).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    d
}

fn edit_as(actor: Principal, edit: Edit, at: u64) -> Command {
    Command::Member(Change::EditNeuron {
        id: 1,
        owner: actor,
        edit,
        at,
    })
}

fn send(d: &mut Data, command: Command) -> Result<(), String> {
    let plan = council::decide(d, &command)?;
    council::apply(d, plan);
    Ok(())
}

fn set(d: &mut Data, at: u64, target: u64) -> Result<(), String> {
    send(d, edit_as(owner(), Edit::SetDissolveTimestamp(target), at))
}

#[test]
fn timestamp_preserves_old_edit_bytes_and_assigns_distinct_history_kind() {
    for (edit, bytes, kind) in [
        (Edit::Start, vec![0], 6),
        (Edit::Stop, vec![1], 7),
        (Edit::Extend(42), vec![2, 42], 8),
        (Edit::Follow(42), vec![3, 42], 9),
        (Edit::SetDissolveTimestamp(42), vec![4, 42], 13),
    ] {
        assert_eq!(postcard::to_allocvec(&edit).unwrap(), bytes);
        assert_eq!(council::audit(&edit_as(owner(), edit, NOW)), (kind, 1, 0));
    }
}

#[test]
fn timestamp_checks_increase_before_capping_and_rejects_nonowners_and_busy_seats() {
    let mut d = fixture();
    let before = neuron_of(&d, 1).unwrap();
    let equal = NOW + YEAR;
    for target in [
        NOW - 1,
        NOW,
        equal - 1,
        equal,
        equal + u64::from(u32::MAX) + 1,
        u64::MAX,
    ] {
        assert!(set(&mut d, NOW, target).is_err());
    }
    for actor in [Principal::anonymous(), Principal::from_slice(&[41])] {
        assert!(
            send(
                &mut d,
                edit_as(actor, Edit::SetDissolveTimestamp(equal + 1), NOW)
            )
            .is_err()
        );
    }
    assert_eq!(neuron_of(&d, 1).unwrap(), before);
    set(&mut d, NOW, equal + u64::from(u32::MAX)).unwrap();
    let capped = Neuron {
        delay: LIMIT,
        ..before
    };
    assert_eq!(neuron_of(&d, 1).unwrap(), capped);
    set(&mut d, NOW, NOW + LIMIT + 1).unwrap();
    assert_eq!(neuron_of(&d, 1).unwrap(), capped);
    for unavailable in [
        Neuron {
            withdrawing: true,
            ..capped.clone()
        },
        Neuron {
            stake: 0,
            ..capped.clone()
        },
    ] {
        d.neurons.insert(1, unavailable.clone().into());
        assert!(set(&mut d, NOW, NOW + LIMIT + 1).is_err());
        assert_eq!(neuron_of(&d, 1).unwrap(), unavailable);
    }
}

#[test]
fn timestamp_at_unlock_releases_staked_maturity_and_relocks_instead_of_counting_down() {
    let mut d = fixture();
    let mut tx = Tx::new(&d);
    maturity::award(&mut tx, 1, UNIT, NOW).unwrap();
    let plan = tx.plan;
    council::apply(&mut d, plan);
    let stake = |revision, at| {
        Command::Maturity(maturity::Change::Edit {
            id: 1,
            owner: owner(),
            revision,
            edit: maturity::Edit::Stake(100),
            at,
        })
    };
    send(&mut d, stake(1, NOW)).unwrap();
    send(&mut d, edit_as(owner(), Edit::Start, NOW)).unwrap();
    let end = NOW + YEAR;
    assert_eq!(
        maturity::staked(&d, &neuron_of(&d, 1).unwrap(), end - 1),
        UNIT
    );
    assert!(set(&mut d, end - 1, end).is_err());
    set(&mut d, end - 1, end + 1).unwrap();
    let running = neuron_of(&d, 1).unwrap();
    assert_eq!(
        (running.unlock, running.delay, running.since),
        (end + 1, 0, 0)
    );
    assert_eq!(maturity::staked(&d, &running, end), UNIT);
    let at = end + 1;
    assert!(set(&mut d, at, at).is_err());
    set(&mut d, at, at + 1).unwrap();
    let locked = neuron_of(&d, 1).unwrap();
    assert_eq!((locked.unlock, locked.delay, locked.since), (0, 1, at));
    assert_eq!(weight(&d, &locked, at), 0);
    assert_eq!(maturity::staked(&d, &locked, at), 0);
    assert!(send(&mut d, stake(2, at)).is_err());
    send(&mut d, stake(3, at)).unwrap();
    assert_eq!(maturity::staked(&d, &locked, at), UNIT);
}

#[test]
fn timestamp_preserves_running_mode_through_clamp_and_legacy_extend_behavior_after_expiry() {
    let mut d = fixture();
    send(&mut d, edit_as(owner(), Edit::Start, NOW)).unwrap();
    set(&mut d, NOW, NOW + LIMIT + 1).unwrap();
    let running = neuron_of(&d, 1).unwrap();
    assert_eq!(
        (running.unlock, running.delay, running.since),
        (NOW + LIMIT, 0, 0)
    );
    let at = running.unlock + 1;
    send(&mut d, edit_as(owner(), Edit::Extend(YEAR), at)).unwrap();
    let previous = neuron_of(&d, 1).unwrap();
    assert_eq!(
        (previous.unlock, previous.delay, previous.since),
        (at + YEAR, 0, 0)
    );
    let relock = previous.unlock + 1;
    set(&mut d, relock, relock + YEAR).unwrap();
    let locked = neuron_of(&d, 1).unwrap();
    assert_eq!(
        (locked.unlock, locked.delay, locked.since),
        (0, YEAR, relock)
    );
}

fn increase(n: &Neuron, additional: u32, relock: bool) -> Edit {
    Edit::Increase {
        additional,
        delay: n.delay,
        unlock: n.unlock,
        since: n.since,
        relock,
    }
}

#[test]
fn relative_delay_checks_raw_terms_and_never_implicitly_relocks() {
    let mut d = fixture();
    let n = member_of(&d, owner()).unwrap();
    let change = |v| edit_as(owner(), increase(&n, v, false), NOW);
    assert_eq!(council::audit(&change(1)), (14, 1, 0));
    assert!(send(&mut d, change(0)).is_err());
    assert!(
        send(
            &mut d,
            edit_as(Principal::anonymous(), increase(&n, 1, false), NOW)
        )
        .is_err()
    );
    assert!(send(&mut d, edit_as(owner(), increase(&n, 1, true), NOW)).is_err());
    send(&mut d, change(1)).unwrap();
    assert!(send(&mut d, change(1)).is_err());
    let after = member_of(&d, owner()).unwrap();
    assert_eq!(
        (after.delay, after.since, after.unlock),
        (YEAR + 1, START, 0)
    );
    send(&mut d, edit_as(owner(), Edit::Start, NOW)).unwrap();
    let active = member_of(&d, owner()).unwrap();
    let grow = |t, yes| edit_as(owner(), increase(&active, 10, yes), t);
    assert!(send(&mut d, grow(active.unlock - 1, true)).is_err());
    assert!(send(&mut d, grow(active.unlock, false)).is_err());
    assert!(send(&mut d, grow(active.unlock + 1, false)).is_err());
    send(&mut d, grow(active.unlock + 1, true)).unwrap();
    assert!(send(&mut d, grow(active.unlock + 1, true)).is_err());
    let row = member_of(&d, owner()).unwrap();
    assert_eq!(
        (row.delay, row.since, row.unlock),
        (10, active.unlock + 1, 0)
    );
}
#[test]
fn relative_delay_caps_running_and_fixed_locks_in_seconds() {
    for running in [false, true] {
        let mut d = fixture();
        if running {
            send(&mut d, edit_as(owner(), Edit::Start, NOW)).unwrap();
        }
        let n = member_of(&d, owner()).unwrap();
        let at = NOW + 11;
        for (extra, delay) in [(12, YEAR + 12), (u32::MAX, LIMIT)] {
            let prior = member_of(&d, owner()).unwrap();
            send(&mut d, edit_as(owner(), increase(&prior, extra, false), at)).unwrap();
            let after = member_of(&d, owner()).unwrap();
            if running {
                assert_eq!(
                    (after.unlock, after.delay, after.since),
                    (
                        if extra == 12 {
                            n.unlock + 12
                        } else {
                            at + LIMIT
                        },
                        0,
                        0
                    )
                );
            } else {
                assert_eq!(
                    (after.unlock, after.delay, after.since),
                    (0, delay, n.since)
                );
            }
        }
        let maxed = member_of(&d, owner()).unwrap();
        send(&mut d, edit_as(owner(), increase(&maxed, 1, false), at)).unwrap();
        let after = member_of(&d, owner()).unwrap();
        assert_eq!(
            (maxed.delay, maxed.unlock, maxed.since),
            (after.delay, after.unlock, after.since)
        );
    }
}

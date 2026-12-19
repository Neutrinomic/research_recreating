//! An owner may lock part of the uncredited CIV in their staking account.
//! Every debit of active stake bumps the account epoch before dispatch.
//! A failed read therefore needs no reservation, expiry or cleanup.
use super::*;

#[derive(Clone, Copy, serde::Serialize)]
pub(crate) struct Credit {
    owner: Principal,
    pub(super) id: u64,
    epoch: u64,
    expected_stake: u64,
    delay: u64,
    since: u64,
    increment: u64,
    supply: u64,
    balance: u64,
    at: u64,
}

fn active(data: &Data, owner: Principal, id: u64, expected: u64) -> Result<Neuron, String> {
    let n = neuron_of(data, id).ok_or("unknown neuron")?;
    if !valid_id(owner) || n.owner != owner {
        return Err("not the neuron owner".into());
    }
    if maturity::merge::pending(data, id) {
        return Err("maturity merge in progress".into());
    }
    if n.stake == 0 || n.stake != expected {
        return Err("stake changed or inactive".into());
    }
    let primary = data.owners.get(&owner) == Some(&id);
    if n.unlock != 0 || n.delay == 0 || n.withdrawing || (primary && exits::pending(data, owner)) {
        return Err("top-up requires a locked neuron".into());
    }
    if n.held != 0 {
        return Err("proposal fee held".into());
    }
    Ok(n)
}

fn total(stake: u64, increment: u64, supply: u64) -> Result<u64, String> {
    stake
        .checked_add(increment)
        .filter(|&amount| increment > 0 && amount <= supply)
        .ok_or_else(|| "invalid top-up amount".into())
}

pub(super) enum Age {
    Legacy,
    Elapsed,
}

pub(super) fn decide(tx: &mut Tx<'_>, c: &Credit, rule: Age) -> Result<(), String> {
    let mut n = active(tx.data, c.owner, c.id, c.expected_stake)?;
    if (n.delay, n.since) != (c.delay, c.since) {
        return Err("stake lock changed".into());
    }
    let amount = total(n.stake, c.increment, c.supply)?;
    if !(amount..=c.supply).contains(&c.balance) {
        return Err("insufficient or invalid staking balance".into());
    }

    // Current SNS update_stake dilutes the entire elapsed age. The four
    // year cap is on the bonus in adjusted_power, not the age stored here.
    // Keep the earlier capped rule for replay of the original action.
    let elapsed = c.at.checked_sub(n.since).ok_or("invalid stake age")?;
    let age = match rule {
        Age::Legacy => elapsed.min(4 * YEAR),
        Age::Elapsed => elapsed,
    };
    let diluted = u128::from(age) * u128::from(n.stake) / u128::from(amount);
    n.since = c.at - diluted as u64;
    n.stake = amount;
    tx.bump_for(c.owner, n.id, c.epoch)?;
    tx.save(n);
    Ok(())
}

/// Returns the new gross stake. After a lost reply read member(caller)
/// before requesting any further increase.
#[cdk_rsx::update]
async fn top_up(expected_stake: u64, increment: u64) -> Result<u64, String> {
    credit(None, expected_stake, increment).await
}

#[cdk_rsx::update]
async fn top_up_neuron(id: u64, expected_stake: u64, increment: u64) -> Result<u64, String> {
    credit(Some(id), expected_stake, increment).await
}

async fn credit(selected: Option<u64>, expected_stake: u64, increment: u64) -> Result<u64, String> {
    let config = live()?;
    let owner = caller();
    let (n, epoch, account, supply, amount) = select(|data| -> Result<_, String> {
        let supply = rewards::max_supply(data, &config);
        let amount = total(expected_stake, increment, supply)?;
        let id = selected
            .or_else(|| data.owners.get(&owner).copied())
            .ok_or("unknown neuron")?;
        let n = active(data, owner, id, expected_stake)?;
        let account = account_of(data, &n);
        let epoch = data.epoch.get(&owner).copied().unwrap_or_default();
        Ok((n, epoch, account, supply, amount))
    })?;
    let balance = ledger::balance(config.token, config.governance, account).await?;
    commit(Command::Member(Change::Refresh(Credit {
        owner,
        id: n.id,
        epoch,
        expected_stake,
        delay: n.delay,
        since: n.since,
        increment,
        supply,
        balance,
        at: now(),
    })))?;
    Ok(amount)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::council;

    fn fixture() -> (Data, Credit) {
        cdk_rsx_engine_nyxus::initialize().unwrap();
        let owner = Principal::from_slice(&[42]);
        let mut data = Data::default();
        data.stats = pack(&Stats {
            live: true,
            neurons: 0,
            ..Stats::default()
        });
        let mut tx = Tx::new(&data);
        tx.issue(owner, MIN_STAKE, YEAR, 100).unwrap();
        let plan = tx.plan;
        council::apply(&mut data, plan);
        data.epoch.insert(owner, 5);
        let c = Credit {
            owner,
            id: 1,
            epoch: 5,
            expected_stake: MIN_STAKE,
            increment: MIN_STAKE,
            since: 100,
            delay: YEAR,
            at: 100 + 7 * YEAR,
            supply: 10 * MIN_STAKE,
            balance: 3 * MIN_STAKE,
        };
        (data, c)
    }

    fn apply(data: &mut Data, c: Credit) -> Result<(), String> {
        let plan = council::decide(data, &Command::Member(Change::TopUp(c)))?;
        council::apply(data, plan);
        Ok(())
    }

    #[test]
    fn exact_increment_only_preserves_capped_age_weight_and_consumes_epoch() {
        let (mut data, c) = fixture();
        apply(&mut data, c).unwrap();
        let n = member_of(&data, c.owner).unwrap();
        assert_eq!(
            (n.stake, n.delay, c.at - n.since),
            (2 * MIN_STAKE, YEAR, 2 * YEAR)
        );
        assert_eq!(data.epoch[&c.owner], c.epoch + 1);
        assert!(apply(&mut data, c).is_err());
        let next = Credit {
            expected_stake: n.stake,
            increment: 1,
            since: n.since,
            ..c
        };
        assert!(apply(&mut data, next).is_err());
        apply(
            &mut data,
            Credit {
                epoch: c.epoch + 1,
                ..next
            },
        )
        .unwrap();
        let current = member_of(&data, c.owner).unwrap();
        assert_eq!(current.stake, n.stake + 1);
        assert_eq!(current.since, n.since + 1);
    }

    #[test]
    fn a_child_credit_checks_ownership_and_the_epoch_after_an_intervening_split() {
        let (mut data, c) = fixture();
        let primary = member_of(&data, c.owner).unwrap();
        let mut child = primary.clone();
        child.id = 2;
        let mut tx = Tx::new(&data);
        tx.plan.stats.neurons += 1;
        tx.save(child.clone());
        let plan = tx.plan;
        council::apply(&mut data, plan);
        let sub = ledger::child(c.owner, 123);
        data.accounts.insert(
            2,
            cdk_rsx_collections::nyxus::Vec::from_transient(sub.clone()),
        );
        assert_eq!(account_of(&data, &primary), ledger::staking(c.owner));
        assert_eq!(account_of(&data, &child), sub);

        let selected = Credit { id: 2, ..c };
        let intruder = Principal::from_slice(&[99]);
        assert!(
            apply(
                &mut data,
                Credit {
                    owner: intruder,
                    epoch: 0,
                    ..selected
                }
            )
            .is_err()
        );
        // A child being split cannot absorb a pending credit. Even after
        // an unsuccessful transfer, a pre-split observation is stale.
        child.withdrawing = true;
        data.neurons.insert(2, child.clone().into());
        assert!(apply(&mut data, selected).is_err());
        child.withdrawing = false;
        data.neurons.insert(2, child.into());
        data.epoch.insert(c.owner, c.epoch + 1);
        data.reads.insert(c.owner, [10, c.at]);
        assert!(apply(&mut data, selected).is_err());
        assert!(Tx::new(&data).bump_for(c.owner, 1, c.epoch + 1).is_err());
        apply(
            &mut data,
            Credit {
                epoch: c.epoch + 1,
                ..selected
            },
        )
        .unwrap();
        assert_eq!(member_of(&data, c.owner), Some(primary));
        assert_eq!(neuron_of(&data, 2).unwrap().stake, 2 * MIN_STAKE);
        assert_eq!(data.epoch[&c.owner], c.epoch + 2);
        assert_eq!(data.reads[&c.owner], [10, c.at]);
    }

    #[test]
    fn refreshed_account_and_lock_terms_are_checked_again_after_the_await() {
        let (mut data, c) = fixture();
        let original = member_of(&data, c.owner).unwrap();
        for bad in [
            Credit { id: 2, ..c },
            Credit { epoch: 4, ..c },
            Credit {
                balance: c.expected_stake + c.increment - 1,
                ..c
            },
            Credit {
                balance: c.supply + 1,
                ..c
            },
            Credit { at: 99, ..c },
            Credit { increment: 0, ..c },
            Credit {
                increment: u64::MAX,
                ..c
            },
            Credit {
                owner: Principal::anonymous(),
                ..c
            },
        ] {
            assert!(apply(&mut data, bad).is_err());
        }
        assert_eq!(member_of(&data, c.owner), Some(original.clone()));
        for changed in [
            Neuron {
                delay: 2 * YEAR,
                ..original.clone()
            },
            Neuron {
                since: 101,
                ..original.clone()
            },
            Neuron {
                held: UNIT,
                ..original.clone()
            },
            Neuron {
                unlock: c.at,
                delay: 0,
                ..original.clone()
            },
            Neuron {
                withdrawing: true,
                ..original.clone()
            },
        ] {
            data.neurons.insert(1, changed.clone().into());
            assert!(apply(&mut data, c).is_err());
            assert_eq!(member_of(&data, c.owner), Some(changed));
        }
        data.neurons.insert(1, original.into());
        data.reads.insert(c.owner, [10, c.at]);
        assert!(apply(&mut data, c).is_err());
        assert_eq!(data.reads[&c.owner], [10, c.at]);
        assert_eq!(data.epoch[&c.owner], c.epoch);
    }

    #[test]
    fn refresh_dilutes_before_the_bonus_cap_and_keeps_old_actions_replayable() {
        for years in [0, 4, 7, 8, 10] {
            let (mut data, mut c) = fixture();
            c.at = c.since + years * YEAR;
            let old = Command::Member(Change::TopUp(c));
            let new = Command::Member(Change::Refresh(c));
            assert_ne!(
                postcard::to_allocvec(&new).unwrap(),
                postcard::to_allocvec(&old).unwrap()
            );
            assert_eq!(council::audit(&new), (15, 1, 0));
            assert_eq!(council::audit(&old), (11, 1, 0));
            let plan = council::decide(&data, &new).unwrap();
            council::apply(&mut data, plan);
            let fresh = member_of(&data, c.owner).unwrap();
            assert_eq!(fresh.stake, 2 * MIN_STAKE);
            assert_eq!(c.at - fresh.since, years * YEAR / 2);
            assert!(council::decide(&data, &new).is_err());
            if years >= 8 {
                assert_eq!(power(&fresh, c.at), 2_812_500_000);
            }
            let (mut history, _) = fixture();
            apply(&mut history, c).unwrap();
            let legacy = member_of(&history, c.owner).unwrap();
            assert_eq!(c.at - legacy.since, years.min(4) * YEAR / 2);
        }
    }
}

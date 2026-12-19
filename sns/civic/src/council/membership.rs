//! Sale, staking and lock policy. All accepted balance observations are
//! bound to the caller and either a read nonce or a checked stake epoch.
use super::*;
use crate::{caller, governance, ledger, live, now, valid_id};

#[path = "topup.rs"]
mod topup;

#[derive(serde::Serialize)]
pub(crate) enum Edit {
    Start,
    Stop,
    Extend(u64),
    Follow(u64),
    // Append only. Existing Rechain actions retain their edit ordinals.
    SetDissolveTimestamp(u64),
    Increase {
        additional: u32,
        delay: u64,
        unlock: u64,
        since: u64,
        relock: bool,
    },
}

#[derive(serde::Serialize)]
pub(crate) enum Change {
    Register {
        config: Network,
        actor: Principal,
        owner: Principal,
        amount: u64,
        balance: u64,
        at: u64,
    },
    Activate {
        config: Network,
        actor: Principal,
        count: u64,
        net: u64,
        icp: u64,
        civ: u64,
        at: u64,
    },
    Read {
        owner: Principal,
        sequence: u64,
        at: u64,
    },
    Release {
        owner: Principal,
        sequence: u64,
    },
    Claim {
        owner: Principal,
        sequence: u64,
        balance: u64,
        supply: u64,
        delay: u64,
        at: u64,
    },
    Edit {
        owner: Principal,
        edit: Edit,
        at: u64,
    },
    #[cfg(feature = "load-test")]
    Seed {
        owners: Vec<Principal>,
        at: u64,
    },
    // Historical records through V7 capped age before applying the credit.
    #[allow(dead_code)]
    TopUp(topup::Credit),
    // Keep the original selectors and their encoded action ordinals for
    // historical replay. These selectors bind one of several owned seats.
    EditNeuron {
        id: u64,
        owner: Principal,
        edit: Edit,
        at: u64,
    },
    SetKey {
        id: u64,
        change: motion_key::Change,
    },
    #[cfg(feature = "load-test")]
    SeedRewards {
        owners: Vec<Principal>,
        at: u64,
        config: Network,
    },
    Refresh(topup::Credit),
}

fn edit_kind(edit: &Edit) -> u8 {
    match edit {
        Edit::Start => 6,
        Edit::Stop => 7,
        Edit::Extend(_) => 8,
        Edit::Follow(_) => 9,
        Edit::SetDissolveTimestamp(_) => 13,
        Edit::Increase { .. } => 14,
    }
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    match change {
        Change::Register { .. } => (1, 0, 0),
        Change::Activate { count, .. } => (2, *count, 0),
        Change::Read { sequence, .. } => (3, *sequence, 1),
        Change::Release { sequence, .. } => (4, *sequence, -1),
        Change::Claim { sequence, .. } => (5, *sequence, -1),
        Change::Edit { edit, .. } => (edit_kind(edit), 0, 0),
        Change::EditNeuron { id, edit, .. } => (edit_kind(edit), *id, 0),
        Change::SetKey { id, change } => {
            let (kind, _, delta) = motion_key::audit(change);
            (kind, *id, delta)
        }
        #[cfg(feature = "load-test")]
        Change::Seed { .. } | Change::SeedRewards { .. } => (10, 0, 0),
        Change::TopUp(credit) => (11, credit.id, 0),
        Change::Refresh(credit) => (15, credit.id, 0),
    }
}

fn duration(delay: u64) -> Result<(), String> {
    if !(YEAR / 2..=8 * YEAR).contains(&delay) {
        return Err("delay out of range".into());
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn power(n: &Neuron, at: u64) -> u64 {
    adjusted_power(n, at, 0, false)
}

pub(super) fn weight(data: &Data, n: &Neuron, at: u64) -> u64 {
    adjusted_power(n, at, maturity::staked(data, n, at), false)
}

// A positive remainder counts on new motions. Keep the existing threshold
// for critical decisions, new follow relationships and legacy rolls.
pub(super) fn motion_weight(data: &Data, n: &Neuron, at: u64) -> u64 {
    adjusted_power(n, at, maturity::staked(data, n, at), true)
}

pub(super) const MAX_FOLLOWERS: usize = 64;

fn adjusted_power(n: &Neuron, at: u64, staked_maturity: u64, remainder: bool) -> u64 {
    let delay = if n.unlock == 0 {
        n.delay
    } else {
        n.unlock.saturating_sub(at)
    };
    // SNS adds staked maturity before applying either bonus. Neither it
    // nor an award arriving after exit can fund a withdrawal or a fee.
    let stake = n.stake.saturating_sub(n.fees).saturating_sub(n.held);
    let units = u128::from(stake) + u128::from(staked_maturity);
    // A held or owed proposal fee reduces weight, without disqualifying
    // an otherwise eligible minimum-sized position on every other poll.
    if n.withdrawing
        || n.stake == 0
        || (!remainder && n.stake.saturating_add(staked_maturity) < MIN_STAKE)
        || delay < YEAR / 2
    {
        return 0;
    }
    let age = if n.unlock == 0 {
        at.saturating_sub(n.since).min(4 * YEAR)
    } else {
        0
    };
    let base = units + units * u128::from(delay.min(8 * YEAR)) / u128::from(8 * YEAR);
    (base + base * u128::from(age) / u128::from(16 * YEAR))
        .try_into()
        .expect("bounded CIV supply")
}

impl Tx<'_> {
    fn available(&self, owner: Principal) -> Result<(), String> {
        if exits::pending(self.data, owner)
            || self.member(owner).is_some_and(|n| {
                n.stake != 0
                    || n.fees != 0
                    || n.held != 0
                    || n.withdrawing
                    || maturity::merge::pending(self.data, n.id)
            })
        {
            return Err("stake or withdrawal in progress".into());
        }
        Ok(())
    }

    pub(super) fn consume_read(&mut self, owner: Principal, expected: u64) -> Result<(), String> {
        if self.data.reads.get(&owner).map(|row| row[0]) != Some(expected) {
            return Err("stale balance read".into());
        }
        self.plan.read = Some((owner, None));
        Ok(())
    }

    pub(super) fn bump(&mut self, owner: Principal, expected: u64) -> Result<(), String> {
        if self.data.reads.contains_key(&owner) {
            return Err("stake changed or read in progress".into());
        }
        self.bump_epoch(owner, expected)
    }

    // The long-lived balance read reserves only the primary subaccount.
    // Confirmed child vaults can move independently of that read. Every
    // mutation still invalidates stale top-up observations for the owner.
    pub(super) fn bump_for(
        &mut self,
        owner: Principal,
        id: u64,
        expected: u64,
    ) -> Result<(), String> {
        if self.data.accounts.contains_key(&id)
            && self.data.owners.get(&owner) != Some(&id)
            && self.data.neurons.get(&id).is_some_and(|n| n.owner == owner)
        {
            return self.bump_epoch(owner, expected);
        }
        self.bump(owner, expected)
    }

    fn bump_epoch(&mut self, owner: Principal, expected: u64) -> Result<(), String> {
        if self.data.epoch.get(&owner).copied().unwrap_or_default() != expected {
            return Err("stake changed or read in progress".into());
        }
        self.plan.epoch = Some((owner, expected.checked_add(1).ok_or("epoch exhausted")?));
        Ok(())
    }

    fn issue(&mut self, owner: Principal, amount: u64, delay: u64, at: u64) -> Result<(), String> {
        if !valid_id(owner) || amount < MIN_STAKE {
            return Err("stake out of range".into());
        }
        duration(delay)?;
        self.available(owner)?;
        let id = if let Some(n) = self.member(owner) {
            maturity::release(self, &n, at);
            n.id
        } else {
            if self.plan.stats.neurons >= MAX_NEURONS {
                return Err("neuron capacity reached".into());
            }
            self.plan.stats.neurons += 1;
            self.plan.stats.neurons
        };
        self.save(Neuron {
            id,
            owner,
            stake: amount,
            delay,
            since: at,
            unlock: 0,
            fees: 0,
            held: 0,
            follow: 0,
            followers: Vec::new(),
            withdrawing: false,
        });
        Ok(())
    }
    fn unlink(&mut self, n: &mut Neuron) {
        if n.follow != 0 {
            let mut target = self.neuron(n.follow).expect("existing followee");
            target.followers.retain(|id| *id != n.id);
            self.save(target);
            n.follow = 0;
        }
    }

    pub(super) fn detach(&mut self, n: &mut Neuron) {
        self.unlink(n);
        for id in n.followers.drain(..) {
            let mut peer = self.neuron(id).expect("existing follower");
            peer.follow = 0;
            self.save(peer);
        }
    }

    fn edit(&mut self, owner: Principal, id: u64, edit: &Edit, at: u64) -> Result<(), String> {
        let mut n = self.owned(owner, id)?;
        if n.stake == 0 || n.withdrawing {
            return Err("stake unavailable".into());
        }
        if !matches!(edit, Edit::Follow(_)) && maturity::merge::pending(self.data, id) {
            return Err("maturity merge in progress".into());
        }
        match *edit {
            Edit::Start => {
                if n.unlock != 0 {
                    return Err("already dissolving".into());
                }
                n.unlock = at.checked_add(n.delay).ok_or("invalid unlock")?;
                n.since = 0;
                n.delay = 0;
            }
            Edit::Stop => {
                if n.unlock <= at {
                    return Err("not dissolving or already unlocked".into());
                }
                n.delay = n.unlock - at;
                n.since = at;
                n.unlock = 0;
            }
            Edit::Extend(delay) => {
                duration(delay)?;
                let current = if n.unlock == 0 {
                    n.delay
                } else {
                    n.unlock.saturating_sub(at)
                };
                if delay <= current {
                    return Err("delay must increase".into());
                }
                if n.unlock == 0 {
                    n.delay = delay;
                } else {
                    if n.unlock <= at {
                        maturity::release(self, &n, at);
                    }
                    n.unlock = at.checked_add(delay).ok_or("invalid unlock")?;
                }
            }
            Edit::SetDissolveTimestamp(_) | Edit::Increase { .. } => {
                let current = if n.unlock == 0 {
                    n.delay
                } else {
                    n.unlock.saturating_sub(at)
                };
                let extra = match *edit {
                    Edit::SetDissolveTimestamp(timestamp) => {
                        let desired = timestamp
                            .checked_sub(at)
                            .ok_or("timestamp is in the past")?;
                        let delta = desired
                            .checked_sub(current)
                            .filter(|v| *v > 0)
                            .ok_or("delay must increase")?;
                        u32::try_from(delta).map_err(|_| "delay increase exceeds 32 bits")?
                    }
                    Edit::Increase {
                        additional,
                        delay,
                        unlock,
                        since,
                        relock,
                    } => {
                        if additional == 0 {
                            return Err("delay must increase".into());
                        }
                        if (n.delay, n.unlock, n.since) != (delay, unlock, since) {
                            return Err("lock changed, review again".into());
                        }
                        // A countdown may have expired since the caller saw it.
                        // A fixed relock always requires an explicit instruction.
                        if relock != (current == 0) {
                            return Err("lock state changed, review the relock choice".into());
                        }
                        additional
                    }
                    _ => unreachable!(),
                };
                let delay = current.saturating_add(u64::from(extra)).min(8 * YEAR);
                if n.unlock > at {
                    n.unlock = at.checked_add(delay).ok_or("invalid unlock")?;
                    n.since = 0;
                } else {
                    if current == 0 {
                        // Set the age origin now, after releasing any maturity
                        // unlocked by the old countdown. A relock is fixed.
                        maturity::release(self, &n, at);
                        n.since = at;
                    }
                    n.delay = delay;
                    n.unlock = 0;
                }
            }
            Edit::Follow(id) => {
                if id == n.id || id == n.follow {
                    return Err("invalid or unchanged followee".into());
                }
                self.unlink(&mut n);
                if id != 0 {
                    let mut target = self.neuron(id).ok_or("unknown followee")?;
                    if weight(self.data, &n, at) == 0 {
                        return Err("following requires positive voting power".into());
                    }
                    if weight(self.data, &target, at) == 0 {
                        return Err("inactive followee".into());
                    }
                    if target.followers.len() >= MAX_FOLLOWERS {
                        return Err("follower capacity reached, choose a different delegate or vote directly".into());
                    }
                    n.follow = id;
                    target.followers.push(n.id);
                    self.save(target);
                }
            }
        }
        self.save(n);
        Ok(())
    }

    pub(super) fn owned(&self, owner: Principal, id: u64) -> Result<Neuron, String> {
        self.neuron(id)
            .filter(|n| valid_id(owner) && n.owner == owner)
            .ok_or_else(|| "not the neuron owner or unknown neuron".into())
    }
}

pub(super) fn decide(tx: &mut Tx<'_>, change: &Change) -> Result<(), String> {
    match change {
        Change::Register {
            config: c,
            actor,
            owner,
            amount,
            balance,
            at,
        } => {
            if *actor != c.swap
                || tx.plan.stats.live
                || *at < c.opens
                || tx.data.owners.contains_key(owner)
            {
                return Err("swap registration closed or duplicate".into());
            }
            let total = tx
                .data
                .allocated
                .checked_add(*amount)
                .and_then(|v| v.checked_add(c.token_fee))
                .ok_or("allocation overflow")?;
            if balance < amount || total > c.pool {
                return Err("insufficient stake or allocation exceeds pool".into());
            }
            tx.issue(*owner, *amount, YEAR, *at)?;
            tx.plan.registration = Some((*owner, *amount, total));
        }
        Change::Activate {
            config: c,
            actor,
            count,
            net,
            icp,
            civ,
            at,
        } => {
            let gross = u128::from(*net) + u128::from(*count) * u128::from(c.icp_fee);
            if *actor != c.swap
                || tx.plan.stats.live
                || *count != tx.data.participants
                || *count != tx.plan.stats.neurons
                || *count < c.min_buyers
                || c.pool
                    .checked_sub(tx.data.allocated)
                    .is_none_or(|left| left >= *count)
                || gross < u128::from(c.min_raise)
                || gross > u128::from(c.cap)
                || (*at < c.closes && gross != u128::from(c.cap))
                || icp < net
                || *civ < c.reserve
            {
                return Err("invalid swap completion or treasury".into());
            }
            tx.plan.stats.live = true;
            tx.plan.stats.icp_treasury = *net;
            rewards::activate(tx, *at, c);
        }
        #[cfg(feature = "load-test")]
        Change::Seed { owners, at } | Change::SeedRewards { owners, at, .. } => {
            let unique: std::collections::BTreeSet<_> = owners.iter().collect();
            if owners.is_empty()
                || owners.len() > 256
                || unique.len() != owners.len()
                || tx.plan.stats.proposals != 0
                || tx.data.participants != 0
            {
                return Err("invalid seed batch".into());
            }
            for owner in owners {
                tx.issue(*owner, 1000 * UNIT, YEAR, *at)?;
            }
            if !tx.plan.stats.live
                && let Change::SeedRewards { config, .. } = change
            {
                rewards::activate(tx, *at, config);
            }
            tx.plan.stats.live = true;
        }
        _ if !tx.plan.stats.live => return Err("governance inactive".into()),
        Change::Read {
            owner,
            sequence,
            at,
        } => {
            tx.available(*owner)?;
            if tx.data.reads.contains_key(owner)
                || tx.data.sequence.checked_add(1) != Some(*sequence)
            {
                return Err("balance read in progress".into());
            }
            tx.plan.read = Some((*owner, Some([*sequence, *at])));
        }
        Change::Release { owner, sequence } => tx.consume_read(*owner, *sequence)?,
        Change::Claim {
            owner,
            sequence,
            balance,
            supply,
            delay,
            at,
        } => {
            tx.consume_read(*owner, *sequence)?;
            if balance > supply {
                return Err("stake out of range".into());
            }
            tx.issue(*owner, *balance, *delay, *at)?;
        }
        Change::Edit { owner, edit, at } => {
            let id = *tx.data.owners.get(owner).ok_or("unknown neuron")?;
            tx.edit(*owner, id, edit, *at)?;
        }
        Change::EditNeuron {
            owner,
            id,
            edit,
            at,
        } => tx.edit(*owner, *id, edit, *at)?,
        Change::SetKey { id, change } => motion_key::decide_selected(tx, *id, change)?,
        Change::TopUp(credit) => topup::decide(tx, credit, topup::Age::Legacy)?,
        Change::Refresh(credit) => topup::decide(tx, credit, topup::Age::Elapsed)?,
    }
    Ok(())
}

fn registration(owner: Principal, amount: u64) -> Result<Option<u64>, String> {
    select(|d| match d.registrations.get(&owner) {
        Some(stake) if *stake == amount => Ok(Some(d.owners[&owner])),
        Some(_) => Err("conflicting swap registration".into()),
        None if standings(d).live => Err("swap completed".into()),
        None => Ok(None),
    })
}

#[cdk_rsx::update]
async fn register_sale(owner: Principal, amount: u64) -> Result<u64, String> {
    let config = governance()?;
    let actor = caller();
    if actor != config.swap {
        return Err("only swap".into());
    }
    if let Some(id) = registration(owner, amount)? {
        return Ok(id);
    }
    let balance = ledger::balance(config.token, config.governance, ledger::staking(owner)).await?;
    if let Some(id) = registration(owner, amount)? {
        return Ok(id);
    }
    commit(Command::Member(Change::Register {
        config,
        actor,
        owner,
        amount,
        balance,
        at: now(),
    }))?;
    Ok(select(|d| d.owners[&owner]))
}

fn launched(count: u64, net: u64) -> Result<bool, String> {
    select(|d| {
        let s = standings(d);
        if s.live && (s.icp_treasury != net || d.participants != count) {
            return Err("conflicting activation".into());
        }
        Ok(s.live)
    })
}

#[cdk_rsx::update]
async fn activate(count: u64, icp_treasury: u64) -> Result<u64, String> {
    let config = governance()?;
    let actor = caller();
    if actor != config.swap {
        return Err("only swap".into());
    }
    if launched(count, icp_treasury)? {
        return Ok(icp_treasury);
    }
    let icp = ledger::balance(config.icp, config.governance, Vec::new()).await?;
    let civ = ledger::balance(config.token, config.governance, Vec::new()).await?;
    if !launched(count, icp_treasury)? {
        commit(Command::Member(Change::Activate {
            config,
            actor,
            count,
            net: icp_treasury,
            icp,
            civ,
            at: now(),
        }))?;
    }
    Ok(icp_treasury)
}

pub(super) fn begin_read(owner: Principal) -> Result<u64, String> {
    let at = now();
    let (current, prior) = select(|d| (d.sequence, d.reads.get(&owner).copied()));
    let sequence = current.checked_add(1).ok_or("balance read IDs exhausted")?;
    if let Some([nonce, started]) = prior {
        // Only a read can be replaced. The old callback cannot consume a
        // new nonce and this never expires an unresolved ledger payment.
        if at.saturating_sub(started) < 300 {
            return Err("balance read in progress".into());
        }
        release_read(owner, nonce);
    }
    commit(Command::Member(Change::Read {
        owner,
        sequence,
        at,
    }))?;
    Ok(sequence)
}

pub(super) fn release_read(owner: Principal, sequence: u64) {
    if select(|d| d.reads.get(&owner).map(|row| row[0]) == Some(sequence)) {
        commit(Command::Member(Change::Release { owner, sequence }))
            .expect("reserved read release");
    }
}

// A rejected quote must not consume two permanent Council records. This
// preliminary balance can be stale by the time its callback arrives. It
// never authorizes a credit. The reducer still requires a fresh locked read.
fn claim_available(data: &Data, owner: Principal) -> Result<(), String> {
    let tx = Tx::new(data);
    tx.available(owner)?;
    if tx.plan.stats.neurons >= MAX_NEURONS && !data.owners.contains_key(&owner) {
        return Err("neuron capacity reached".into());
    }
    Ok(())
}

#[cdk_rsx::update]
async fn claim(delay: u64) -> Result<u64, String> {
    let c = live()?;
    let owner = caller();
    duration(delay)?;
    select(|d| claim_available(d, owner))?;
    let quote = ledger::balance(c.token, c.governance, ledger::staking(owner)).await?;
    if !(MIN_STAKE..=select(|d| rewards::max_supply(d, &c))).contains(&quote) {
        return Err("stake out of range".into());
    }
    select(|d| claim_available(d, owner))?;
    let sequence = begin_read(owner)?;
    let accepted = ledger::balance(c.token, c.governance, ledger::staking(owner))
        .await
        .and_then(|balance| {
            commit(Command::Member(Change::Claim {
                owner,
                sequence,
                balance,
                supply: select(|d| rewards::max_supply(d, &c)),
                delay,
                at: now(),
            }))
        });
    if let Err(reason) = accepted {
        release_read(owner, sequence);
        return Err(reason);
    }
    Ok(select(|d| d.owners[&owner]))
}

#[cdk_rsx::query]
fn staking_account(owner: Principal) -> Vec<u8> {
    crate::require_role(|c| c.governance);
    ledger::staking(owner)
}

/// Current power for the next motion. Open polls use their own ballots.
#[cdk_rsx::query]
fn motion_voting_power(id: u64) -> u64 {
    let at = now();
    select(|d| neuron_of(d, id).map_or(0, |n| motion_weight(d, &n, at)))
}

#[cdk_rsx::query]
fn voting_power(id: u64) -> u64 {
    let at = now();
    select(|d| neuron_of(d, id).map_or(0, |n| weight(d, &n, at)))
}

fn edit(edit: Edit) -> Result<(), String> {
    live()?;
    commit(Command::Member(Change::Edit {
        owner: caller(),
        edit,
        at: now(),
    }))
    .map(|_| ())
}

#[cdk_rsx::update]
fn start_dissolving() -> Result<(), String> {
    edit(Edit::Start)
}
#[cdk_rsx::update]
fn stop_dissolving() -> Result<(), String> {
    edit(Edit::Stop)
}
#[cdk_rsx::update]
fn extend_delay(delay: u64) -> Result<(), String> {
    edit(Edit::Extend(delay))
}
#[cdk_rsx::update]
fn follow(id: u64) -> Result<(), String> {
    edit(Edit::Follow(id))
}

fn edit_neuron(id: u64, edit: Edit) -> Result<(), String> {
    live()?;
    commit(Command::Member(Change::EditNeuron {
        id,
        owner: caller(),
        edit,
        at: now(),
    }))
    .map(|_| ())
}

#[cdk_rsx::update]
fn start_dissolving_neuron(id: u64) -> Result<(), String> {
    edit_neuron(id, Edit::Start)
}

#[cdk_rsx::update]
fn stop_dissolving_neuron(id: u64) -> Result<(), String> {
    edit_neuron(id, Edit::Stop)
}

#[cdk_rsx::update]
fn extend_neuron_delay(id: u64, delay: u64) -> Result<(), String> {
    edit_neuron(id, Edit::Extend(delay))
}

/// Add seconds to the reviewed lock. Pass the original raw fields from
/// get_neuron. A dissolved neuron needs explicit consent for a fixed lock.
#[cdk_rsx::update]
fn increase_dissolve_delay(
    id: u64,
    additional: u32,
    delay: u64,
    unlock: u64,
    since: u64,
    relock: bool,
) -> Result<(), String> {
    edit_neuron(
        id,
        Edit::Increase {
            additional,
            delay,
            unlock,
            since,
            relock,
        },
    )
}

/// Increase the lock to match an absolute Unix timestamp in seconds.
/// Only an active countdown keeps running. After expiry the lock is fixed.
#[cdk_rsx::update]
fn set_dissolve_timestamp(id: u64, timestamp: u64) -> Result<(), String> {
    edit_neuron(id, Edit::SetDissolveTimestamp(timestamp))
}

#[cdk_rsx::update]
fn follow_neuron(id: u64, followee: u64) -> Result<(), String> {
    edit_neuron(id, Edit::Follow(followee))
}

#[cfg(feature = "load-test")]
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn seed_neurons(owners: Vec<Principal>) -> Result<u64, String> {
    let config = governance()?;
    let at = now();
    let action = if crate::reward_parameters().enabled() {
        Change::SeedRewards { owners, at, config }
    } else {
        Change::Seed { owners, at }
    };
    commit(Command::Member(action))?;
    Ok(stats().neurons)
}

#[cfg(test)]
#[path = "timestamp_tests.rs"]
mod timestamp_tests;

#[cdk_rsx::dto]
pub enum DelegateEdit {
    Start,
    Stop,
    Extend {
        delay: u64,
    },
    Increase {
        additional: u32,
        delay: u64,
        unlock: u64,
        since: u64,
        relock: bool,
    },
    Timestamp {
        timestamp: u64,
    },
    Follow {
        followee: u64,
    },
}
#[cdk_rsx::update]
fn configure_as_delegate(id: u64, revision: u64, change: DelegateEdit) -> Result<(), String> {
    let edit = match change {
        DelegateEdit::Start => Edit::Start,
        DelegateEdit::Stop => Edit::Stop,
        DelegateEdit::Extend { delay } => Edit::Extend(delay),
        DelegateEdit::Increase {
            additional,
            delay,
            unlock,
            since,
            relock,
        } => Edit::Increase {
            additional,
            delay,
            unlock,
            since,
            relock,
        },
        DelegateEdit::Timestamp { timestamp } => Edit::SetDissolveTimestamp(timestamp),
        DelegateEdit::Follow { followee } => Edit::Follow(followee),
    };
    let required = if matches!(edit, Edit::Follow(_)) {
        permissions::VOTE
    } else {
        permissions::CONFIGURE
    };
    let a = permissions::authority(id, revision, required)?;
    commit(permissions::checked(
        Command::Member(Change::EditNeuron {
            id,
            owner: a.owner,
            edit,
            at: now(),
        }),
        Some(a),
        0,
    ))
    .map(|_| ())
}

//! Governance Store owner. A reducer prepares only affected records. Every
//! neuron edit, including a withdrawal, crosses the same snapshot boundary.
use crate::{
    root,
    rows::{pack, unpack},
    types::*,
};
use cdk_rsx::Principal;
use cdk_rsx_store::Scope;
use std::collections::BTreeMap;

mod ballot;
mod exits;
pub(crate) mod maturity;
mod membership;
mod metadata;
mod motion_key;
mod permissions;
mod policy;
mod rate_math;
pub(crate) mod rewards;
mod split;
#[cfg(test)]
mod tests;

crate::owner!(council, Council, 1);
use memory::current::{Active, Data, RollPage, Slot, Stake};

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proposal<A = Action> {
    pub id: u64,
    pub proposer: u64,
    pub title: String,
    pub action: A,
    pub fee: u64,
    pub created: u64,
    pub high: u64,
    pub cursor: u64,
    pub total: u64,
    pub yes: u64,
    pub no: u64,
    pub supporters: u64,
    pub opened: u64,
    pub deadline: u64,
    pub decided: u64,
    pub status: String,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ballot {
    pub id: u64,
    pub owner: Principal,
    pub power: u64,
    pub follow: u64,
    pub followers: Vec<u64>,
    pub vote: u8,
    pub copied: bool,
}

#[derive(serde::Serialize)]
pub(crate) enum Command {
    Member(membership::Change),
    Poll(ballot::Change, i32),
    Policy(policy::Change),
    Exit(exits::Change),
    MotionKey(motion_key::Change),
    Split(split::Change),
    Reward(rewards::Change),
    Maturity(maturity::Change),
    // Append only. Existing owner requests retain their serialized form.
    Permissions(permissions::Change),
    Checked {
        signer: Option<permissions::Authority>,
        rights_delta: i32,
        action: Box<Command>,
    },
}

#[derive(Default)]
struct Plan {
    stats: Stats,
    submitted_seats: Option<u64>,
    active: Vec<Active>,
    neurons: BTreeMap<u64, Neuron>,
    proposals: BTreeMap<u64, Proposal>,
    ballots: BTreeMap<[u64; 2], Ballot>,
    registration: Option<(Principal, u64, u64)>,
    read: Option<(Principal, Option<[u64; 2]>)>,
    epoch: Option<(Principal, u64)>,
    execution: Option<(u64, bool)>,
    mandate: Option<([u64; 2], Option<u8>)>,
    metadata: metadata::Plan,
    exit: exits::Plan,
    split: split::Plan,
    reward: rewards::Plan,
    maturity: maturity::Plan,
    rights: permissions::Plan,
    signer: Option<Principal>,
    window: Option<([u64; 2], Option<i32>)>,
    motion_key: Option<(u64, motion_key::MotionKey)>,
}

struct Tx<'a> {
    data: &'a Data,
    plan: Plan,
}

impl<'a> Tx<'a> {
    fn new(data: &'a Data) -> Self {
        Self {
            data,
            plan: Plan {
                stats: standings(data),
                active: data.active.to_vec(),
                ..Plan::default()
            },
        }
    }
    fn member(&self, owner: Principal) -> Option<Neuron> {
        self.neuron(*self.data.owners.get(&owner)?)
    }
    fn neuron(&self, id: u64) -> Option<Neuron> {
        self.plan
            .neurons
            .get(&id)
            .cloned()
            .or_else(|| neuron_of(self.data, id))
    }
    fn proposal(&self, id: u64) -> Result<Proposal, String> {
        self.plan
            .proposals
            .get(&id)
            .cloned()
            .or_else(|| proposal_of(self.data, id))
            .ok_or_else(|| "unknown proposal".into())
    }
    fn ballot(&self, p: u64, id: u64) -> Option<Ballot> {
        self.plan
            .ballots
            .get(&[p, id])
            .cloned()
            .or_else(|| slot_of(self.data, p, id))
    }

    // Only the first preimage matters, even when both ends of a follow
    // cycle change in a single transaction. Include zero-power tombstones.
    fn save(&mut self, n: Neuron) {
        let building = self.plan.stats.builder;
        if building != 0 {
            let p = self.proposal(building).expect("active builder");
            if p.cursor < n.id && n.id <= p.high && self.ballot(building, n.id).is_none() {
                let old = neuron_of(self.data, n.id).expect("existing slot");
                self.plan
                    .ballots
                    .insert([building, n.id], ballot::freeze(self.data, &p, old));
            }
        }
        self.plan.neurons.insert(n.id, n);
    }
}
fn decide(data: &Data, action: &Command) -> Result<Plan, String> {
    let mut tx = Tx::new(data);
    let (action, expected) = match action {
        Command::Checked {
            signer,
            rights_delta,
            action,
        } => {
            if let Some(auth) = signer {
                auth.check(data, action)?;
                tx.plan.signer = Some(auth.actor);
            }
            if matches!(
                action.as_ref(),
                Command::Checked { .. } | Command::Permissions(_)
            ) {
                return Err("invalid nested authorization".into());
            }
            (action.as_ref(), *rights_delta)
        }
        Command::Permissions(change) => (action, change.delta),
        _ => (action, 0),
    };
    match action {
        Command::Member(c) => membership::decide(&mut tx, c)?,
        Command::Poll(c, reserve) => {
            if ballot::decide(&mut tx, c)? != *reserve {
                return Err("stale voting reservation".into());
            }
        }
        Command::Policy(c) => policy::decide(&mut tx, c)?,
        Command::Exit(c) => exits::decide(&mut tx, c)?,
        Command::MotionKey(c) => motion_key::decide(&mut tx, c)?,
        Command::Split(c) => split::decide(&mut tx, c)?,
        Command::Reward(c) => rewards::decide(&mut tx, c)?,
        Command::Maturity(c) => maturity::decide(&mut tx, c)?,
        Command::Permissions(c) => permissions::decide(&mut tx, c)?,
        Command::Checked { .. } => return Err("invalid nested authorization".into()),
    }
    if expected != tx.plan.rights.delta {
        return Err("stale permission reservation".into());
    }
    Ok(tx.plan)
}

fn apply(data: &mut Data, plan: Plan) {
    if let Some(submitted) = plan.submitted_seats {
        data.submitted_seats = submitted;
    }
    if plan.stats != standings(data) {
        data.stats = pack(&plan.stats);
    }
    if plan.active.as_slice() != data.active.as_slice() {
        data.active.clear();
        data.active.extend(plan.active);
    }
    for (id, n) in plan.neurons {
        // Historical rolls rely on the same principal for the lifetime of
        // this ID, including across disbursement and a later restake.
        let owner = n.owner;
        if let Some(old) = data.neurons.insert(id, n.into()) {
            assert_eq!(owner, old.owner, "neuron identity changed");
        } else {
            if data.owners.contains_key(&owner) {
                assert!(data.children.insert((owner, id), 1).is_none());
            } else {
                data.owners.insert(owner, id);
            }
        }
    }
    for (id, p) in plan.proposals {
        data.proposals.insert(id, pack(&p));
    }
    for ([proposal, id], ballot) in plan.ballots {
        let (page, offset) = position(id);
        let rows = data.pages.entry([proposal, page]).or_insert_with(|| {
            let mut rows = RollPage::default();
            // A new member can arrive during the roll. Allocate only the
            // seats charged to this proposal when it was submitted.
            let high = unpack::<Proposal>(&data.proposals[&proposal]).high;
            let len = (high - page * PAGE).min(PAGE);
            rows.cells.resize(len as usize, Slot::default());
            rows
        });
        rows.write(offset, ballot);
    }
    if let Some((owner, amount, total)) = plan.registration {
        data.registrations.insert(owner, amount);
        data.allocated = total;
        data.participants += 1;
    }
    if let Some((owner, update)) = plan.read {
        if let Some(read) = update {
            data.sequence = read[0];
            data.reads.insert(owner, read);
        } else {
            data.reads.remove(&owner);
        }
    }
    if let Some((owner, epoch)) = plan.epoch {
        data.epoch.insert(owner, epoch);
    }
    if let Some((id, pending)) = plan.execution {
        if pending {
            data.executions.insert(id);
        } else {
            data.executions.remove(&id);
        }
    }
    if let Some((key, slots)) = plan.mandate {
        if let Some(count) = slots {
            assert!(data.mandates.insert(key, count).is_none());
        } else {
            assert!(data.mandates.remove(&key).is_some());
        }
    }
    permissions::apply(data, plan.rights);
    if let Some((key, value)) = plan.window {
        if let Some(reserved) = value {
            data.windows.insert(key, reserved);
        } else {
            assert!(data.windows.remove(&key).is_some());
        }
    }
    metadata::apply(data, plan.metadata);
    exits::apply(data, plan.exit);
    split::apply(data, plan.split);
    rewards::apply(data, plan.reward);
    maturity::apply(data, plan.maturity);
    if let Some((id, key)) = plan.motion_key {
        data.motion_keys.insert(id, pack(&key));
    }
}

fn audit(action: &Command) -> (u8, u64, i32) {
    match action {
        Command::Member(c) => membership::audit(c),
        Command::Poll(c, reserve) => ballot::audit(c, *reserve),
        Command::Policy(c) => policy::audit(c),
        Command::Exit(c) => exits::audit(c),
        Command::MotionKey(c) => motion_key::audit(c),
        Command::Split(c) => split::audit(c),
        Command::Reward(c) => rewards::audit(c),
        Command::Maturity(c) => maturity::audit(c),
        Command::Permissions(c) => permissions::audit(c),
        Command::Checked {
            action,
            rights_delta,
            ..
        } => {
            let (kind, id, delta) = audit(action);
            (
                kind,
                id,
                delta
                    .checked_add(*rights_delta)
                    .expect("bounded permission slots"),
            )
        }
    }
}

fn commit(action: Command) -> Result<u64, String> {
    root::with(|app| app.council().dispatch(app.audit(), &action))
}
fn select<T>(f: impl FnOnce(&Data) -> T) -> T {
    root::read(|app| app.council().select(f))
}
pub(crate) fn parameters(d: &Data) -> RewardParameters {
    if d.launch_rewards.is_empty() {
        RewardParameters::default()
    } else {
        unpack(&d.launch_rewards)
    }
}

pub(crate) fn initial<'s>(
    scope: &Scope<'s>,
    reward: RewardParameters,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    if reward == RewardParameters::default() {
        return create(scope);
    }
    scope.create(
        &OwnerMemory::KEY,
        Data {
            launch_rewards: pack(&reward),
            ..Data::default()
        },
    )
}

pub(crate) fn convert<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v1::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    up.convert(
        old,
        &memory::v1::KEY,
        &OwnerMemory::KEY,
        |_, prior| Ok(prior.into()),
        |_, (), ()| Ok(()),
    )
}

pub(crate) fn convert_v2<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v2::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    up.convert(
        old,
        &memory::v2::KEY,
        &OwnerMemory::KEY,
        |_, prior| Ok(prior.into()),
        |_, (), ()| Ok(()),
    )
}

pub(crate) fn convert_v3<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v3::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    up.convert(
        old,
        &memory::v3::KEY,
        &OwnerMemory::KEY,
        |_, prior| Ok(prior.into()),
        |_, (), ()| Ok(()),
    )
}

pub(crate) fn convert_v4<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v4::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    up.convert(
        old,
        &memory::v4::KEY,
        &OwnerMemory::KEY,
        |_, prior| Ok(prior.into()),
        |_, (), ()| Ok(()),
    )
}

fn account_of(d: &Data, n: &Neuron) -> Vec<u8> {
    if d.owners.get(&n.owner) == Some(&n.id) {
        return crate::ledger::staking(n.owner);
    }
    // A pending child has no public deposit address yet. Never fall back
    // to the primary account or the treasury if its row is missing.
    d.accounts
        .get(&n.id)
        .expect("child has no confirmed subaccount")
        .to_vec()
}

#[cdk_rsx::query]
fn neuron_account(id: u64) -> Option<Vec<u8>> {
    select(|d| {
        let n = neuron_of(d, id)?;
        (d.owners.get(&n.owner) == Some(&id) || d.accounts.contains_key(&id))
            .then(|| account_of(d, &n))
    })
}

#[cdk_rsx::query]
fn my_neurons(after: u64, limit: u64) -> Vec<Neuron> {
    let owner = crate::caller();
    let Some(low) = after.checked_add(1) else {
        return Vec::new();
    };
    select(|d| {
        let first = d.owners.get(&owner).copied().filter(|id| *id >= low);
        let children = d
            .children
            .range((owner, low)..=(owner, u64::MAX))
            .map(|(&(_, id), _)| id);
        first
            .into_iter()
            .chain(children)
            .take(limit.min(PAGE) as usize)
            .filter_map(|id| neuron_of(d, id))
            .collect()
    })
}

fn standings(d: &Data) -> Stats {
    if d.stats.is_empty() {
        Stats {
            fee: UNIT,
            ..Stats::default()
        }
    } else {
        unpack(&d.stats)
    }
}
fn member_of(d: &Data, owner: Principal) -> Option<Neuron> {
    neuron_of(d, *d.owners.get(&owner)?)
}
impl From<Neuron> for Stake {
    fn from(n: Neuron) -> Self {
        Self {
            owner: n.owner,
            stake: n.stake,
            delay: n.delay,
            unlock: n.unlock,
            since: n.since,
            held: n.held,
            fees: n.fees,
            follow: n.follow,
            withdrawing: n.withdrawing,
            followers: n.followers.into_iter().collect(),
        }
    }
}

impl Stake {
    fn snapshot(&self, id: u64) -> Neuron {
        Neuron {
            id,
            owner: self.owner,
            stake: self.stake,
            delay: self.delay,
            unlock: self.unlock,
            since: self.since,
            held: self.held,
            fees: self.fees,
            follow: self.follow,
            followers: self.followers.to_vec(),
            withdrawing: self.withdrawing,
        }
    }
}

fn neuron_of(d: &Data, id: u64) -> Option<Neuron> {
    d.neurons.get(&id).map(|row| row.snapshot(id))
}
fn proposal_of(d: &Data, id: u64) -> Option<Proposal> {
    d.proposals.get(&id).map(|row| unpack(row))
}
const PAGE: u64 = 128;
const _: () = assert!(MAX_NEURONS <= u16::MAX as u64 && PAGE * 64 <= u16::MAX as u64);

fn position(id: u64) -> (u64, usize) {
    ((id - 1) / PAGE, ((id - 1) % PAGE) as usize)
}

impl RollPage {
    fn saved(&self, offset: usize) -> Option<&Slot> {
        self.cells.get(offset).filter(|s| s.saved)
    }

    fn ballot(&self, slot: &Slot, id: u64, owner: Principal) -> Ballot {
        let start = usize::from(slot.start);
        let end = start + usize::from(slot.count);
        Ballot {
            id,
            owner,
            power: slot.power,
            follow: u64::from(slot.follow),
            followers: self.followers[start..end]
                .iter()
                .copied()
                .map(u64::from)
                .collect(),
            vote: slot.vote,
            copied: slot.copied,
        }
    }

    fn write(&mut self, offset: usize, ballot: Ballot) {
        let slot = &mut self.cells[offset];
        if slot.saved {
            // A later vote changes only its own flags. Never replace the
            // first image or append a duplicate list of reverse edges.
            assert!(slot.vote == 0 && ballot.vote != 0 && slot.power > 0);
            slot.vote = ballot.vote;
            slot.copied = ballot.copied;
            return;
        }
        *slot = Slot {
            power: ballot.power,
            follow: ballot.follow.try_into().expect("bounded followee ID"),
            start: self.followers.len().try_into().expect("bounded page"),
            count: ballot
                .followers
                .len()
                .try_into()
                .expect("bounded followers"),
            vote: ballot.vote,
            copied: ballot.copied,
            saved: true,
        };
        self.followers.extend(
            ballot
                .followers
                .into_iter()
                .map(|id| u16::try_from(id).expect("bounded follower ID")),
        );
    }
}

fn slot_of(d: &Data, p: u64, id: u64) -> Option<Ballot> {
    if id == 0 {
        return None;
    }
    let (page, offset) = position(id);
    let rows = d.pages.get(&[p, page])?;
    let slot = rows.saved(offset)?;
    Some(rows.ballot(slot, id, d.neurons[&id].owner))
}

fn page(after: u64, limit: u32, high: u64) -> std::ops::Range<u64> {
    let start = after.saturating_add(1);
    start
        ..start
            .saturating_add(u64::from(limit).min(PAGE))
            .min(high.saturating_add(1))
}

pub(crate) fn stats() -> Stats {
    select(standings)
}

#[cdk_rsx::query]
fn member(owner: Principal) -> Option<Neuron> {
    crate::require_role(|c| c.governance);
    select(|data| member_of(data, owner))
}

#[cdk_rsx::query]
fn get_neuron(id: u64) -> Option<Neuron> {
    crate::require_role(|c| c.governance);
    select(|data| neuron_of(data, id))
}

#[cdk_rsx::query]
fn neurons(after: u64, limit: u32) -> Vec<Neuron> {
    crate::require_role(|c| c.governance);
    select(|d| {
        page(after, limit, standings(d).neurons)
            .filter_map(|id| neuron_of(d, id))
            .collect()
    })
}

pub(crate) fn proposal(id: u64) -> Option<Proposal> {
    select(|d| proposal_of(d, id).map(ballot::public))
}

#[cdk_rsx::query]
fn proposals(after: u64, limit: u32) -> Vec<Proposal<metadata::ClassicAction>> {
    select(|d| metadata::classic_page(d, after, limit))
}

#[cdk_rsx::query]
fn decisions(after: u64, limit: u32) -> Vec<Proposal<Action>> {
    crate::require_role(|c| c.governance);

    select(|d| {
        page(after, limit, standings(d).proposals)
            .filter_map(|id| proposal_of(d, id).map(ballot::public))
            .collect()
    })
}

fn ballot_page(d: &Data, id: u64, after: u64, limit: u32) -> Vec<Ballot> {
    let Some(p) = proposal_of(d, id) else {
        return Vec::new();
    };
    let range = page(after, limit, p.high);
    if p.cursor != p.high || p.status == "Cancelled" || range.is_empty() {
        return Vec::new();
    }
    // At most PAGE consecutive IDs can straddle two stored pages. Read
    // owners in one ordered pass, independent of current voting power.
    let first = position(range.start).0;
    let pages = [d.pages.get(&[id, first]), d.pages.get(&[id, first + 1])];
    d.neurons
        .range(range)
        .filter_map(|(&seat, n)| {
            let (index, offset) = position(seat);
            let rows = pages[(index - first) as usize]?;
            let slot = rows.saved(offset).filter(|s| s.power != 0)?;
            Some(rows.ballot(slot, seat, n.owner))
        })
        .collect()
}

#[cdk_rsx::query]
fn ballots(id: u64, after: u64, limit: u32) -> Vec<Ballot> {
    select(|d| ballot_page(d, id, after, limit))
}

pub(crate) use ballot::advance;
use membership::{begin_read, release_read};
pub(crate) use policy::mandate;

mod queries {
    use super::{Proposal, Stats};
    #[cdk_rsx::query]
    fn stats() -> Stats {
        crate::require_role(|c| c.governance);
        super::stats()
    }
    #[cdk_rsx::query]
    fn proposal(id: u64) -> Option<Proposal<super::metadata::ClassicAction>> {
        super::proposal(id).and_then(super::metadata::classic)
    }
    #[cdk_rsx::query]
    fn decision(id: u64) -> Option<Proposal<super::Action>> {
        crate::require_role(|c| c.governance);
        super::proposal(id)
    }
}

#[cfg(all(test, civic_graph))]
mod comparison {
    include!(concat!(env!("CARGO_MANIFEST_DIR"), "/proof/council.rs"));
}

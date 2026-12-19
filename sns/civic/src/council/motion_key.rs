//! A motion key is a principal, never an alternative neuron owner. Read
//! authority at the vote, sharing one frozen slot with the permanent owner.
use super::{Action, Command, Data, Proposal, Tx, ballot, commit, membership, select, unpack};
use cdk_rsx::Principal;

#[cdk_rsx::dto]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MotionKey {
    pub revision: u64,
    pub principal: Option<Principal>,
    pub last_old_proposal: u64,
}

impl MotionKey {
    fn next(&self) -> Result<u64, String> {
        self.revision
            .checked_add(1)
            .ok_or("motion key revision exhausted".into())
    }
}

#[derive(serde::Serialize)]
pub(crate) struct Change {
    pub(super) owner: Principal,
    pub(super) expected: u64,
    pub(super) principal: Option<Principal>,
    // The reducer checks this against its own row before recording the delta.
    pub(super) had_key: bool,
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    // A grant reserves unconditional room to revoke. Replacement retains
    // the same reservation, even when the previous key also had a neuron.
    (
        12,
        0,
        i32::from(change.principal.is_some()) - i32::from(change.had_key),
    )
}

pub(super) fn get(data: &Data, id: u64) -> MotionKey {
    data.motion_keys
        .get(&id)
        .map_or_else(MotionKey::default, |row| unpack(row))
}

pub(super) fn assigned(data: &Data, owner: Principal) -> bool {
    data.owners
        .get(&owner)
        .is_some_and(|id| assigned_neuron(data, *id))
}

pub(super) fn assigned_neuron(data: &Data, id: u64) -> bool {
    get(data, id).principal.is_some()
}

pub(super) fn decide(tx: &mut Tx<'_>, change: &Change) -> Result<(), String> {
    let id = *tx.data.owners.get(&change.owner).ok_or("unknown neuron")?;
    decide_selected(tx, id, change)
}

pub(super) fn decide_selected(tx: &mut Tx<'_>, id: u64, change: &Change) -> Result<(), String> {
    if !tx.plan.stats.live || !crate::valid_id(change.owner) {
        return Err("active governance member required".into());
    }
    let member = tx.owned(change.owner, id)?;
    let old = get(tx.data, member.id);
    if change.expected != old.revision || change.had_key != old.principal.is_some() {
        return Err("stale motion key revision".into());
    }
    if change.principal == old.principal {
        return Err("motion key unchanged".into());
    }
    if let Some(key) = change.principal {
        if key == change.owner || !crate::valid_id(key) {
            return Err("invalid motion key".into());
        }
        if member.stake == 0 || member.withdrawing {
            return Err("stake unavailable".into());
        }
    }
    // A pending withdrawal bars new authority but can never bar revocation.
    tx.plan.motion_key = Some((
        member.id,
        MotionKey {
            revision: old.next()?,
            principal: change.principal,
            last_old_proposal: old.last_old_proposal,
        },
    ));
    Ok(())
}

pub(super) fn authorize(
    data: &Data,
    proposal: &Proposal,
    id: u64,
    signer: Principal,
    revision: u64,
) -> Result<(), String> {
    if !matches!(proposal.action, Action::Motion) {
        return Err("motion keys cannot vote on critical proposals".into());
    }
    let current = get(data, id);
    if !crate::valid_id(signer)
        || current.principal != Some(signer)
        || current.revision != revision
        || proposal.id <= current.last_old_proposal
        || !data
            .neurons
            .get(&id)
            .is_some_and(|n| n.stake > 0 && !n.withdrawing)
    {
        return Err("motion key not authorized".into());
    }
    Ok(())
}

// The final payout ends the key's lifetime even when no key was assigned.
// Invalidate old owner instructions and protect votes on pre-exit rolls.
pub(super) fn clear_on_exit(tx: &mut Tx<'_>, id: u64) -> Result<bool, String> {
    let old = get(tx.data, id);
    tx.plan.motion_key = Some((
        id,
        MotionKey {
            principal: None,
            revision: old.next()?,
            last_old_proposal: tx.plan.stats.proposals,
        },
    ));
    Ok(old.principal.is_some())
}

#[cdk_rsx::query]
fn motion_key(neuron_id: u64) -> Option<MotionKey> {
    select(|data| {
        data.neurons
            .contains_key(&neuron_id)
            .then(|| get(data, neuron_id))
    })
}

#[cdk_rsx::update]
fn set_motion_key(expected_revision: u64, principal: Option<Principal>) -> Result<u64, String> {
    set(None, expected_revision, principal)
}

#[cdk_rsx::update]
fn set_neuron_motion_key(
    id: u64,
    expected_revision: u64,
    principal: Option<Principal>,
) -> Result<u64, String> {
    set(Some(id), expected_revision, principal)
}

fn set(
    selected: Option<u64>,
    expected_revision: u64,
    principal: Option<Principal>,
) -> Result<u64, String> {
    crate::live()?;
    let owner = crate::caller();
    let had_key = select(|data| match selected {
        Some(id) => assigned_neuron(data, id),
        None => assigned(data, owner),
    });
    let change = Change {
        owner,
        expected: expected_revision,
        principal,
        had_key,
    };
    commit(match selected {
        Some(id) => Command::Member(membership::Change::SetKey { id, change }),
        None => Command::MotionKey(change),
    })?;
    Ok(expected_revision + 1)
}

#[cdk_rsx::update]
fn vote_motion(
    proposal_id: u64,
    neuron_id: u64,
    expected_revision: u64,
    yes: bool,
) -> Result<(), String> {
    crate::live()?;
    ballot::dispatch(ballot::Change::KeyVote {
        id: proposal_id,
        neuron_id,
        signer: crate::caller(),
        revision: expected_revision,
        yes,
        at: crate::now(),
    })
}

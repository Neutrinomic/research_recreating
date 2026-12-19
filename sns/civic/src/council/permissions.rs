//! Permission numbers follow SNS governance.proto. An actor can sign for
//! an existing seat, never substitute a different owner or staking source.
use super::{
    Command, Data, Tx, ballot, commit, exits, maturity, membership, motion_key, neuron_of, pack,
    select, unpack,
};
use cdk_rsx::Principal;
use serde::{Deserialize, Serialize};

pub(super) const CONFIGURE: i32 = 1;
const MANAGE: i32 = 2;
pub(super) const SUBMIT: i32 = 3;
pub(super) const VOTE: i32 = 4;
pub(super) const DISBURSE: i32 = 5;
pub(super) const SPLIT: i32 = 6;
pub(super) const MERGE: i32 = 7;
pub(super) const PAY_MATURITY: i32 = 8;
pub(super) const STAKE: i32 = 9;
const VOTING_MANAGER: i32 = 10;
const MAX_DELEGATES: usize = 4;
const VOTING: u16 = bit(VOTE) | bit(SUBMIT) | bit(VOTING_MANAGER);
const fn bit(id: i32) -> u16 {
    1 << (id - 1)
}
fn numbers(mask: u16) -> Vec<i32> {
    (1..=10).filter(|id| mask & bit(*id) != 0).collect()
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Row {
    revision: u64,
    grants: Vec<(Principal, u16)>,
}
impl Row {
    fn mask(&self, actor: Principal) -> u16 {
        self.grants
            .iter()
            .find(|(p, _)| *p == actor)
            .map_or(0, |(_, m)| *m)
    }
    fn slots(&self) -> i32 {
        self.grants.iter().map(|(_, m)| m.count_ones() as i32).sum()
    }
    fn advance(&mut self) {
        // Bounded by the Council journal and completed withdrawals.
        self.revision = self
            .revision
            .checked_add(1)
            .expect("bounded permission revision");
    }
}
fn row(data: &Data, id: u64) -> Row {
    data.rights
        .get(&id)
        .map_or_else(Row::default, |r| unpack(r))
}
pub(super) fn slots(data: &Data, id: u64) -> i32 {
    row(data, id).slots()
}

#[derive(Serialize, Clone, Copy)]
pub(crate) struct Authority {
    pub(super) actor: Principal,
    pub(super) owner: Principal,
    pub(super) id: u64,
    pub(super) revision: u64,
}
impl Authority {
    fn verify(&self, data: &Data, required: i32) -> Result<(), String> {
        if !crate::valid_id(self.actor) || self.actor == self.owner {
            return Err("delegate required".into());
        }
        let n = neuron_of(data, self.id).ok_or("unknown neuron")?;
        if n.owner != self.owner || n.stake == 0 || (n.withdrawing && required != DISBURSE) {
            return Err("stake unavailable for delegation".into());
        }
        let current = row(data, self.id);
        if current.revision != self.revision {
            return Err("stale permission revision".into());
        }
        if current.mask(self.actor) & bit(required) == 0 {
            return Err("missing neuron permission".into());
        }
        Ok(())
    }
    pub(super) fn check(&self, data: &Data, action: &Command) -> Result<(), String> {
        use ballot::Change as Poll;
        use maturity::{Change as Balance, Edit};
        // This is the complete allowlist. Settlement, receipt recovery,
        // grants and all owner-only actions must stay outside it.
        let (id, owner, required, proposal) = match action {
            Command::Member(membership::Change::EditNeuron {
                id, owner, edit, ..
            }) => (
                *id,
                *owner,
                match edit {
                    membership::Edit::Follow(_) => VOTE,
                    membership::Edit::Start
                    | membership::Edit::Stop
                    | membership::Edit::Extend(_)
                    | membership::Edit::SetDissolveTimestamp(_)
                    | membership::Edit::Increase { .. } => CONFIGURE,
                },
                None,
            ),
            Command::Poll(
                Poll::Motion {
                    neuron_id: Some(id),
                    owner,
                    ..
                }
                | Poll::SubmitNeuron {
                    neuron_id: id,
                    owner,
                    ..
                }
                | Poll::Metadata {
                    neuron_id: id,
                    owner,
                    ..
                },
                _,
            ) => (*id, *owner, SUBMIT, None),
            Command::Poll(
                Poll::VoteNeuron {
                    neuron_id,
                    owner,
                    id,
                    ..
                }
                | Poll::MetadataVote {
                    neuron_id,
                    owner,
                    id,
                    ..
                },
                _,
            ) => (*neuron_id, *owner, VOTE, Some(*id)),
            Command::Exit(exits::Change::Selected { selection, .. }) => {
                let (id, owner) = selection.delegated_payout()?;
                (id, owner, DISBURSE, None)
            }
            Command::Split(super::split::Change::Reserve(r)) => (r.parent, r.owner, SPLIT, None),
            Command::Maturity(Balance::Edit {
                id, owner, edit, ..
            }) => (
                *id,
                *owner,
                match edit {
                    Edit::Stake(_) => STAKE,
                    Edit::Auto(_) => CONFIGURE,
                    Edit::Disburse { .. } => PAY_MATURITY,
                },
                None,
            ),
            Command::Maturity(Balance::Merge(maturity::merge::Action::Reserve {
                id,
                owner,
                ..
            })) => (*id, *owner, MERGE, None),
            _ => return Err("operation cannot be delegated".into()),
        };
        if (id, owner) != (self.id, self.owner) {
            return Err("wrong delegated neuron or owner".into());
        }
        self.verify(data, required)?;
        if let Some(p) = proposal
            && p <= motion_key::get(data, id).last_old_proposal
        {
            return Err("ballot predates the current stake".into());
        }
        Ok(())
    }
}
pub(super) fn authority(id: u64, revision: u64, required: i32) -> Result<Authority, String> {
    crate::live()?;
    let actor = crate::caller();
    select(|d| {
        let owner = d.neurons.get(&id).ok_or("unknown neuron")?.owner;
        let auth = Authority {
            actor,
            id,
            owner,
            revision,
        };
        auth.verify(d, required)?;
        Ok(auth)
    })
}
pub(super) fn acting_owner(auth: Option<Authority>) -> Principal {
    auth.map_or_else(crate::caller, |a| a.owner)
}
pub(super) fn checked(action: Command, signer: Option<Authority>, rights_delta: i32) -> Command {
    if signer.is_none() && rights_delta == 0 {
        return action;
    }
    Command::Checked {
        signer,
        rights_delta,
        action: Box::new(action),
    }
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Edit {
    Add,
    Remove,
    Clear,
}
#[derive(Serialize)]
pub(crate) struct Change {
    pub(super) id: u64,
    pub(super) actor: Principal,
    pub(super) revision: u64,
    pub(super) target: Principal,
    pub(super) edit: Edit,
    pub(super) mask: u16,
    pub(super) delta: i32,
}
pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    let kind = match change.edit {
        Edit::Add => 16,
        Edit::Remove => 17,
        Edit::Clear => 18,
    };
    (kind, change.id, change.delta)
}
fn project(data: &Data, c: &Change) -> Result<(Row, i32), String> {
    let n = neuron_of(data, c.id).ok_or("unknown neuron")?;
    let mut r = row(data, c.id);
    if !crate::valid_id(c.actor) || !crate::valid_id(c.target) {
        return Err("invalid permission principal".into());
    }
    if c.revision != r.revision {
        return Err("stale permission revision".into());
    }
    let old = r.slots();
    if c.edit == Edit::Clear {
        if c.actor != n.owner || c.target != n.owner || c.mask != 0 {
            return Err("owner required to clear delegates".into());
        }
        r.grants.clear();
    } else {
        if c.target == n.owner {
            return Err("permanent owner permissions cannot be changed".into());
        }
        if c.mask == 0 || c.mask >= bit(11) {
            return Err("invalid permissions".into());
        }
        let user = r.mask(c.actor);
        if c.actor != n.owner
            && user & bit(MANAGE) == 0
            && !(user & bit(VOTING_MANAGER) != 0 && c.mask & !VOTING == 0)
        {
            return Err("missing permission manager right".into());
        }
        let prior = r.mask(c.target);
        if c.edit == Edit::Add {
            if n.stake == 0 || n.withdrawing {
                return Err("stake unavailable for new permissions".into());
            }
            if prior == 0 && r.grants.len() >= MAX_DELEGATES {
                return Err("five principals including owner".into());
            }
        } else if c.mask & !prior != 0 {
            return Err("permission not held".into());
        }
        let next = if c.edit == Edit::Add {
            prior | c.mask
        } else {
            prior & !c.mask
        };
        r.grants.retain(|(p, _)| *p != c.target);
        if next != 0 {
            r.grants.push((c.target, next));
        }
        r.grants.sort_by_key(|(p, _)| *p);
    }
    let delta = r.slots() - old;
    if delta != 0 {
        r.advance();
    }
    Ok((r, delta))
}

#[derive(Default)]
pub(super) struct Plan {
    change: Option<(u64, Row)>,
    split: Option<(u64, u8)>,
    pub(super) delta: i32,
    pub(super) submitter: Option<(u64, Principal)>,
    pub(super) support: Option<(u64, [u64; 2])>,
    pub(super) yes: Vec<((u64, Principal), u8)>,
}
pub(super) fn decide(tx: &mut Tx<'_>, c: &Change) -> Result<(), String> {
    if !tx.plan.stats.live {
        return Err("governance inactive".into());
    }
    let (next, delta) = project(tx.data, c)?;
    if delta == 0 {
        return Err("permissions unchanged".into());
    }
    tx.plan.rights.delta = delta;
    tx.plan.rights.change = Some((c.id, next));
    Ok(())
}
pub(super) fn apply(d: &mut Data, plan: Plan) {
    if let Some((id, r)) = plan.change {
        for (p, _) in row(d, id).grants {
            if r.mask(p) == 0 {
                assert!(d.delegates.remove(&(p, id)).is_some());
            }
        }
        for (p, _) in &r.grants {
            d.delegates.insert((*p, id), 1);
        }
        d.rights.insert(id, pack(&r));
    }
    if let Some((id, n)) = plan.split {
        if n == 0 {
            d.split_rights.remove(&id);
        } else {
            d.split_rights.insert(id, n);
        }
    }
    if let Some((id, p)) = plan.submitter {
        d.submitters.insert(id, p);
    }
    if let Some((id, totals)) = plan.support {
        d.support.insert(id, totals);
    }
    for (key, value) in plan.yes {
        d.yes_owners.insert(key, value);
    }
}
pub(super) fn exit(tx: &mut Tx<'_>, id: u64) {
    let mut prior = row(tx.data, id);
    tx.plan.rights.delta = -prior.slots();
    prior.grants.clear();
    prior.advance();
    tx.plan.rights.change = Some((id, prior));
}
pub(super) fn reserve(tx: &mut Tx<'_>, id: u64) {
    let count = slots(tx.data, id);
    if count != 0 {
        tx.plan.rights.delta = count;
        tx.plan.rights.split = Some((id, count as u8));
    }
}
pub(super) fn release_delta(d: &Data, parent: u64, failed: bool) -> i32 {
    let Some(&held) = d.split_rights.get(&parent) else {
        return 0;
    };
    let remaining = if failed { 0 } else { slots(d, parent) };
    remaining - i32::from(held)
}
pub(super) fn settle(tx: &mut Tx<'_>, parent: u64, child: u64, failed: bool) {
    // No additions during a pending split. A removed bit cannot be re-granted
    // until the child has settled, even if the transfer reply arrives late.
    if !tx.data.split_rights.contains_key(&parent) {
        return;
    }
    tx.plan.rights.delta = release_delta(tx.data, parent, failed);
    assert!(tx.plan.rights.delta <= 0);
    tx.plan.rights.split = Some((parent, 0));
    if !failed {
        let mut inherited = row(tx.data, parent);
        assert!(row(tx.data, child).grants.is_empty());
        if !inherited.grants.is_empty() {
            inherited.revision = 1;
            tx.plan.rights.change = Some((child, inherited));
        }
    }
}

fn request_mask(ids: &[i32], edit: Edit) -> Result<u16, String> {
    if ids.is_empty() || ids.len() > 10 {
        return Err("supply one to ten permissions".into());
    }
    let mut mask = 0;
    for &id in ids {
        if !(1..=10).contains(&id) {
            return Err("unknown neuron permission".into());
        }
        if edit == Edit::Remove && mask & bit(id) != 0 {
            return Err("duplicate permission removal".into());
        }
        mask |= bit(id);
    }
    Ok(mask)
}
fn update(id: u64, revision: u64, target: Principal, edit: Edit, mask: u16) -> Result<u64, String> {
    crate::live()?;
    let mut change = Change {
        id,
        revision,
        actor: crate::caller(),
        target,
        edit,
        mask,
        delta: 0,
    };
    let (next, delta) = select(|d| project(d, &change))?;
    if delta != 0 {
        change.delta = delta;
        commit(Command::Permissions(change))?;
    }
    Ok(next.revision)
}
const REQUEST: cdk_rsx::wire::Limits = cdk_rsx::wire::Limits {
    bytes: 1024,
    ..cdk_rsx::wire::DEFAULT_LIMITS
};
#[cdk_rsx::update(request_limits=REQUEST)]
fn add_neuron_permissions(
    id: u64,
    expected_revision: u64,
    principal: Principal,
    permissions: Vec<i32>,
) -> Result<u64, String> {
    update(
        id,
        expected_revision,
        principal,
        Edit::Add,
        request_mask(&permissions, Edit::Add)?,
    )
}
#[cdk_rsx::update(request_limits=REQUEST)]
fn remove_neuron_permissions(
    id: u64,
    expected_revision: u64,
    principal: Principal,
    permissions: Vec<i32>,
) -> Result<u64, String> {
    update(
        id,
        expected_revision,
        principal,
        Edit::Remove,
        request_mask(&permissions, Edit::Remove)?,
    )
}
#[cdk_rsx::update]
fn revoke_all_neuron_permissions(id: u64, expected_revision: u64) -> Result<u64, String> {
    update(id, expected_revision, crate::caller(), Edit::Clear, 0)
}

#[cdk_rsx::dto]
pub struct Grant {
    pub principal: Principal,
    pub permissions: Vec<i32>,
}
#[cdk_rsx::dto]
pub struct NeuronPermissions {
    pub revision: u64,
    pub owner: Principal,
    pub principal_count: u8,
    pub complete: bool,
    pub grants: Vec<Grant>,
}
fn inspect(d: &Data, id: u64, actor: Principal) -> Option<NeuronPermissions> {
    let owner = d.neurons.get(&id)?.owner;
    let r = row(d, id);
    let access = r.mask(actor);
    if actor != owner && access == 0 {
        return None;
    }
    let complete = actor == owner || access & bit(MANAGE) != 0;
    let principal_count = 1 + r.grants.len() as u8;
    let grants = r
        .grants
        .into_iter()
        .filter_map(|(p, mask)| {
            let visible = if complete || p == actor {
                mask
            } else if access & bit(VOTING_MANAGER) != 0 {
                mask & VOTING
            } else {
                0
            };
            (visible != 0).then(|| Grant {
                principal: p,
                permissions: numbers(visible),
            })
        })
        .collect();
    Some(NeuronPermissions {
        revision: r.revision,
        owner,
        principal_count,
        complete,
        grants,
    })
}
#[cdk_rsx::query]
fn neuron_permissions(id: u64) -> Option<NeuronPermissions> {
    crate::require_role(|c| c.governance);
    let actor = crate::caller();
    select(|d| inspect(d, id, actor))
}
#[cdk_rsx::query]
fn delegated_neurons(after: u64, limit: u32) -> Vec<u64> {
    crate::require_role(|c| c.governance);
    let actor = crate::caller();
    let Some(low) = after.checked_add(1) else {
        return Vec::new();
    };
    select(|d| {
        d.delegates
            .range((actor, low)..=(actor, u64::MAX))
            .take(limit.min(128) as usize)
            .map(|(&(_, id), _)| id)
            .collect()
    })
}
pub(super) fn may_read_balance(d: &Data, id: u64, actor: Principal) -> bool {
    row(d, id).mask(actor) & (bit(STAKE) | bit(PAY_MATURITY) | bit(MERGE) | bit(CONFIGURE)) != 0
}

// Before V11 every critical signer was the permanent owner. Value 1 means
// both roles. Values 2 and 3 record an owner-only or signer-only appearance.
pub(super) fn support(tx: &mut Tx<'_>, p: &mut super::Proposal, owner: Principal) {
    let actor = tx.plan.signer.unwrap_or(owner);
    let key = |who| (p.id, who);
    let state = |who| {
        tx.data
            .yes_owners
            .get(&key(who))
            .copied()
            .unwrap_or_default()
    };
    let (a, b) = (state(owner), state(actor));
    let [mut owners, mut actors] = tx
        .data
        .support
        .get(&p.id)
        .copied()
        .unwrap_or([p.supporters; 2]);
    if a != 1 && a != 2 {
        owners += 1;
    }
    if b != 1 && b != 3 {
        actors += 1;
    }
    if actor == owner {
        if a != 1 {
            tx.plan.rights.yes.push((key(owner), 1));
        }
    } else {
        if a == 0 || a == 3 {
            tx.plan
                .rights
                .yes
                .push((key(owner), if a == 0 { 2 } else { 1 }));
        }
        if b == 0 || b == 2 {
            tx.plan
                .rights
                .yes
                .push((key(actor), if b == 0 { 3 } else { 1 }));
        }
    }
    p.supporters = owners.min(actors);
    // Keep distinct counts when they diverge. Otherwise a single signer on
    // two owners could satisfy the critical threshold. The two sets are
    // independent of stake, which still counts once per frozen ballot.
    if owners != actors || tx.data.support.contains_key(&p.id) {
        tx.plan.rights.support = Some((p.id, [owners, actors]));
    }
}

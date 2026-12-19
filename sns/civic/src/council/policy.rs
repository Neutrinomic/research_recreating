//! An approval is an authority for one specific effect. Retain the reserved
//! completion even if an external call settles after its dispatch window.
use super::*;
use crate::audit::Log;
type Outcome = cdk_rsx_reactor::Result<Result<u64, String>>;

#[derive(Clone, Copy, serde::Serialize)]
pub(crate) enum Effect {
    Grant,
    Upgrade,
}

#[derive(serde::Serialize)]
pub(crate) enum Change {
    Fee { id: u64, at: u64, transfer_fee: u64 },
    Start { id: u64, kind: Effect, at: u64 },
    Failed { id: u64, kind: Effect },
    Executed { id: u64 },
    Expire { id: u64, at: u64, unused: u8 },
    RetryGrant { id: u64, at: u64 },
    Metadata { id: u64, at: u64, digest: Vec<u8> },
}

pub(super) fn slots(action: &Action) -> u8 {
    match action {
        Action::Motion => 0,
        Action::ChangeFee { .. } | Action::ManageSnsMetadata { .. } => 1,
        Action::Grant { .. } | Action::Upgrade(_) => 2,
    }
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    match *change {
        Change::Fee { id, .. } => (30, id, -1),
        Change::Metadata { id, .. } => (37, id, -1),
        Change::Start { id, kind, .. } => (
            match kind {
                Effect::Grant => 31,
                Effect::Upgrade => 32,
            },
            id,
            -1,
        ),
        Change::Failed { id, kind } => (
            match kind {
                Effect::Grant => 33,
                Effect::Upgrade => 34,
            },
            id,
            -1,
        ),
        Change::Executed { id } => (35, id, -1),
        Change::Expire { id, unused, .. } => (36, id, -i32::from(unused)),
        // A conclusive prior decline spent both first-attempt records.
        Change::RetryGrant { id, .. } => (31, id, 1),
    }
}

fn fee_change(s: &Stats, revision: u64, fee: u64, transfer_fee: u64) -> Result<(), String> {
    if revision != s.revision {
        return Err("stale policy revision".into());
    }
    if fee <= transfer_fee || fee > MIN_STAKE / 2 || fee == s.fee {
        return Err("invalid or unchanged rejection fee".into());
    }
    Ok(())
}

pub(super) fn validate(c: &Network, s: &Stats, action: &Action) -> Result<(), String> {
    match action {
        Action::Motion => Ok(()),
        Action::ManageSnsMetadata { .. } => Err("profile requires a reviewed patch".into()),
        Action::Grant {
            icp,
            recipient,
            gross,
        } => crate::grants::validate(c, s, *icp, *recipient, *gross),
        Action::ChangeFee { revision, fee } => fee_change(s, *revision, *fee, c.token_fee),
        Action::Upgrade(u) => {
            if !c.apps.contains(&u.app) {
                return Err("unregistered app".into());
            }
            if u.old_hash.len() != 32
                || u.new_hash.len() != 32
                || u.args_hash.len() != 32
                || u.old_hash == u.new_hash
            {
                return Err("invalid upgrade hashes".into());
            }
            Ok(())
        }
    }
}

pub(super) const EXECUTION_END: u64 = 8 * DAY;

fn expired(decided: u64, at: u64) -> bool {
    at >= decided.saturating_add(EXECUTION_END)
}

fn authorized(p: &Proposal, at: u64) -> Result<(), String> {
    if p.status == "Executed" {
        return Err("already executed".into());
    }
    if p.status != "Adopted" || matches!(p.action, Action::Motion) {
        return Err("proposal has no execution authority".into());
    }
    if at < p.decided.saturating_add(DAY) {
        return Err("execution timelock".into());
    }
    if expired(p.decided, at) {
        return Err("execution window expired".into());
    }
    Ok(())
}

pub(crate) fn mandate(id: u64) -> Result<(Action, u64), String> {
    let p = proposal(id).ok_or("unknown proposal")?;
    authorized(&p, crate::now())?;
    Ok((p.action, p.decided))
}

fn matches_effect(p: &Proposal, kind: Effect) -> Result<(), String> {
    if matches!(
        (&p.action, kind),
        (Action::Grant { .. }, Effect::Grant) | (Action::Upgrade(_), Effect::Upgrade)
    ) {
        Ok(())
    } else {
        Err("wrong execution type".into())
    }
}

// A negative history delta must be backed by this exact proposal. A
// pending external attempt owns its own completion after this key is gone.
fn consume(tx: &mut Tx<'_>, p: &Proposal) -> Result<(), String> {
    let key = [p.decided, p.id];
    if tx.data.mandates.get(&key).copied() != Some(slots(&p.action)) {
        return Err("missing execution reservation".into());
    }
    tx.plan.mandate = Some((key, None));
    Ok(())
}

pub(super) fn expire_one(at: u64) {
    let first = select(|d| {
        d.mandates
            .first_key_value()
            .map(|(key, slots)| (*key, *slots))
    });
    if let Some(([decided, id], unused)) = first
        && expired(decided, at)
    {
        commit(Command::Policy(Change::Expire { id, at, unused }))
            .expect("reserved mandate expiry");
    }
}

pub(super) fn decide(tx: &mut Tx<'_>, change: &Change) -> Result<(), String> {
    match *change {
        Change::Fee {
            id,
            at,
            transfer_fee,
        } => {
            let mut p = tx.proposal(id)?;
            authorized(&p, at)?;
            let Action::ChangeFee { revision, fee } = p.action else {
                return Err("not a fee proposal".into());
            };
            fee_change(&tx.plan.stats, revision, fee, transfer_fee)?;
            consume(tx, &p)?;
            tx.plan.stats.fee = fee;
            tx.plan.stats.revision = revision.checked_add(1).ok_or("policy revision exhausted")?;
            p.status = "Executed".into();
            tx.plan.proposals.insert(id, p);
        }
        Change::Metadata { id, at, ref digest } => {
            let mut p = tx.proposal(id)?;
            authorized(&p, at)?;
            metadata::publish(tx, &p, digest)?;
            consume(tx, &p)?;
            p.status = "Executed".into();
            tx.plan.proposals.insert(id, p);
        }
        Change::Start { id, kind, at } => {
            let p = tx.proposal(id)?;
            authorized(&p, at)?;
            matches_effect(&p, kind)?;
            if tx.data.executions.contains(&id) {
                return Err("execution in progress".into());
            }
            consume(tx, &p)?;
            tx.plan.execution = Some((id, true));
        }
        Change::RetryGrant { id, at } => {
            let p = tx.proposal(id)?;
            authorized(&p, at)?;
            matches_effect(&p, Effect::Grant)?;
            if tx.data.executions.contains(&id) || tx.data.mandates.contains_key(&[p.decided, id]) {
                return Err("not a declined grant".into());
            }
            tx.plan.execution = Some((id, true));
        }
        Change::Expire { id, at, unused } => {
            let p = tx.proposal(id)?;
            if p.status != "Adopted"
                || !expired(p.decided, at)
                || unused == 0
                || unused != slots(&p.action)
                || tx.data.executions.contains(&id)
            {
                return Err("no unused expired mandate".into());
            }
            consume(tx, &p)?;
        }
        Change::Failed { id, kind } => {
            matches_effect(&tx.proposal(id)?, kind)?;
            if matches!(kind, Effect::Upgrade) {
                let mut p = tx.proposal(id)?;
                p.status = "Failed".into();
                tx.plan.proposals.insert(id, p);
            }
            if !tx.data.executions.contains(&id) {
                return Err("missing execution".into());
            }
            tx.plan.execution = Some((id, false));
        }
        Change::Executed { id } => {
            let mut p = tx.proposal(id)?;
            if p.status != "Adopted" || !tx.data.executions.contains(&id) {
                return Err("missing approval or execution".into());
            }
            tx.plan.execution = Some((id, false));
            p.status = "Executed".into();
            tx.plan.proposals.insert(id, p);
        }
    }
    Ok(())
}

#[cdk_rsx::update]
fn execute_fee(id: u64) -> Result<(), String> {
    let c = crate::live()?;
    commit(Command::Policy(Change::Fee {
        id,
        at: crate::now(),
        transfer_fee: c.token_fee,
    }))
    .map(|_| ())
}

// Every earlier key is past its timelock when this request is eligible.
// The index excludes dispatched jobs. Expired mandates can remain until
// the timer catches up. Do not scan that backlog or lend it priority.
pub(super) fn priority(
    d: &Data,
    c: &Network,
    mut room: crate::grants::GrantRoom,
) -> Result<(), String> {
    let first = room.now.saturating_sub(EXECUTION_END - 1);
    if first > room.key[0] {
        return Err("grant expired".into());
    }
    let mut oldest = None;
    for (i, (&[_, id], &slots)) in d.mandates.range([first, 0]..room.key).enumerate() {
        // At most 16 polls initially open, then one replacement per slot
        // in eight days since critical votes require five days.
        if i >= 2 * ballot::MAX_OPEN as usize {
            return Err("too many unused mandates in the execution window".into());
        }
        if slots != 2 {
            continue;
        }
        let p = proposal_of(d, id).ok_or("missing earlier mandate")?;
        let Action::Grant {
            icp,
            gross,
            recipient,
        } = p.action
        else {
            continue;
        };
        if room.icp != icp || gross > room.balance || c.is_civic_service(recipient) {
            continue;
        }
        let first = oldest.get_or_insert(id);
        if room.gross_left < gross || room.receipts_left == 0 {
            return Err(format!("execute earlier grant {first} first"));
        }
        room.gross_left -= gross;
        room.receipts_left -= 1;
    }
    Ok(())
}

impl View<'_, Scope<'_>> {
    pub(crate) fn grant_priority(
        &self,
        c: &Network,
        room: crate::grants::GrantRoom,
    ) -> cdk_rsx_reactor::Result<Result<(), String>> {
        self.select(|d| priority(d, c, room))
    }

    pub(crate) fn grant_reserved(&self, id: u64, decided: u64) -> cdk_rsx_reactor::Result<bool> {
        self.select(|d| d.mandates.get(&[decided, id]) == Some(&2))
    }
    pub(crate) fn grant_started(
        &self,
        log: Log<'_, '_>,
        id: u64,
        decided: u64,
        at: u64,
    ) -> Outcome {
        let change = if self.grant_reserved(id, decided)? {
            Change::Start {
                id,
                kind: Effect::Grant,
                at,
            }
        } else {
            Change::RetryGrant { id, at }
        };
        self.dispatch(log, &Command::Policy(change))
    }
    pub(crate) fn grant_failed(&self, log: Log<'_, '_>, id: u64) -> Outcome {
        self.dispatch(
            log,
            &Command::Policy(Change::Failed {
                id,
                kind: Effect::Grant,
            }),
        )
    }
    pub(crate) fn upgrade_started(&self, log: Log<'_, '_>, id: u64, at: u64) -> Outcome {
        if self.select(|d| d.executions.contains(&id))? {
            return Ok(Ok(0));
        }
        self.dispatch(
            log,
            &Command::Policy(Change::Start {
                id,
                kind: Effect::Upgrade,
                at,
            }),
        )
    }
    pub(crate) fn upgrade_failed(&self, log: Log<'_, '_>, id: u64) -> Outcome {
        if !self.select(|d| d.executions.contains(&id))? {
            return Ok(Ok(0));
        }
        self.dispatch(
            log,
            &Command::Policy(Change::Failed {
                id,
                kind: Effect::Upgrade,
            }),
        )
    }
    pub(crate) fn executed(&self, log: Log<'_, '_>, id: u64) -> Outcome {
        if self.select(|d| proposal_of(d, id).is_some_and(|p| p.status == "Executed"))? {
            return Ok(Ok(0));
        }
        self.dispatch(log, &Command::Policy(Change::Executed { id }))
    }
}

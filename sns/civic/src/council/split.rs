//! An unfunded child reserves its seat and any available follow edge before Takt
//! can send. Only the matching Funds receipt can make the stake usable.
use super::permissions::{self, Authority};
use super::{
    Command, Data, Tx, View, account_of, maturity, membership, motion_key, neuron_of, select,
};
use crate::{
    audit::{FUNDS_EXIT_SLOTS, Log, Record},
    funds::{self, Entry, Flow, Intent, Route},
    ledger::{self, Payment},
    root,
    rows::{pack, unpack},
    types::{MAX_NEURONS, MIN_STAKE, Neuron},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_store::Scope;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, PartialEq, Eq)]
enum Outcome {
    Reserved,
    Confirmed(u64),
    Declined,
}

#[derive(Serialize, Deserialize)]
struct Split {
    parent: u64,
    child: u64,
    operation: u64,
    created_ns: u64,
    stake: u64,
    intent: Intent,
    // A replacement with the same principal is a different grant.
    grant: Option<(Principal, u64)>,
    outcome: Outcome,
}

fn lookup(data: &Data, key: Route) -> Option<Split> {
    let Route::Split(owner, memo) = key else {
        return None;
    };
    data.splits.get(&(owner, memo)).map(|row| unpack(row))
}

fn grant(data: &Data, id: u64) -> Option<(Principal, u64)> {
    let key = motion_key::get(data, id);
    key.principal.map(|p| (p, key.revision))
}

impl Split {
    fn releasing_key(&self, data: &Data, failed: bool) -> bool {
        self.grant.is_some() && (failed || self.grant != grant(data, self.parent))
    }

    fn matches(&self, key: Route, p: &Payment) -> bool {
        self.operation == p.id
            && self.created_ns == p.created_at_time
            && self.intent.to == p.sender
            && self.intent.key == key
            && funds::matches_payment(&self.intent, p)
    }

    fn receipt(&self, key: Route, p: &Payment) -> Result<Outcome, String> {
        if !self.matches(key, p) || p.block.is_some() == p.failed {
            return Err("unconfirmed or mismatched split payment".into());
        }
        Ok(p.block.map_or(Outcome::Declined, Outcome::Confirmed))
    }

    // Followee departure may clear both edges. It must not be possible
    // to change the source stake or use the reserved child in the meantime.
    fn held(&self, data: &Data) -> bool {
        let Route::Split(owner, _) = self.intent.key else {
            return false;
        };
        let Some(n) = neuron_of(data, self.parent) else {
            return false;
        };
        self.outcome == Outcome::Reserved
            && n.owner == owner
            && n.withdrawing
            && n.held == 0
            && n.stake == self.stake
            && self.intent.from == account_of(data, &n)
            && !data.accounts.contains_key(&self.child)
            && data.neurons.get(&self.child).is_some_and(|c| {
                c.owner == owner
                    && c.stake == 0
                    && c.withdrawing
                    && (c.follow == n.follow || c.follow == 0)
            })
    }
}

#[derive(Serialize)]
pub(crate) struct Request {
    pub(super) owner: Principal,
    pub(super) parent: u64,
    gross: u64,
    memo: u64,
    token: Principal,
    governance: Principal,
    fee: u64,
    operation: u64,
    created_ns: u64,
    epoch: u64,
    reserve_key: bool,
}

#[derive(Serialize)]
pub(crate) enum Change {
    Reserve(Request),
    Settle {
        key: Route,
        payment: Payment,
        at: u64,
        release_key: bool,
    },
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    match change {
        Change::Reserve(r) => (40, r.operation, 1 + i32::from(r.reserve_key)),
        Change::Settle {
            payment,
            release_key,
            ..
        } => (41, payment.id, -1 - i32::from(*release_key)),
    }
}

#[derive(Default)]
pub(super) struct Plan(Option<Split>);

pub(super) fn apply(data: &mut Data, plan: Plan) {
    let Some(s) = plan.0 else { return };
    let Route::Split(owner, memo) = s.intent.key else {
        unreachable!()
    };
    match s.outcome {
        Outcome::Reserved => {
            data.vacant_children.remove(&(owner, s.child));
        }
        Outcome::Declined => {
            data.vacant_children.insert((owner, s.child), 1);
        }
        Outcome::Confirmed(_) => {
            assert!(
                data.accounts
                    .insert(s.child, s.intent.sub.iter().copied().collect())
                    .is_none()
            );
        }
    }
    data.splits.insert((owner, memo), pack(&s));
}

const MAX_CHILDREN: usize = 16;

// A conclusive ledger refusal leaves a zero-weight seat. Only a later
// split by its original owner can reuse it. Never recycle a funded seat,
// including an exited one, or an account with outstanding obligations.
fn seat(tx: &mut Tx<'_>, owner: Principal) -> Result<u64, String> {
    if let Some((&(_, id), _)) = tx
        .data
        .vacant_children
        .range((owner, 0)..=(owner, u64::MAX))
        .next()
    {
        let n = tx.neuron(id).ok_or("missing vacant child")?;
        if n.owner != owner
            || n.stake != 0
            || n.fees != 0
            || n.held != 0
            || n.withdrawing
            || n.follow != 0
            || !n.followers.is_empty()
            || tx.data.accounts.contains_key(&id)
            || tx.data.child_exits.contains_key(&id)
            || tx.data.motion_keys.contains_key(&id)
            || tx.data.maturities.contains_key(&id)
        {
            return Err("child not vacant".into());
        }
        return Ok(id);
    }
    // Count permanent allocations, not memos or active balances. Reusing an
    // unfunded child above never consumes another seat.
    if tx
        .data
        .children
        .range((owner, 0)..=(owner, u64::MAX))
        .nth(MAX_CHILDREN - 1)
        .is_some()
    {
        return Err("owner already has 16 child neuron seats".into());
    }
    if tx.plan.stats.neurons >= MAX_NEURONS {
        return Err("neuron capacity reached".into());
    }
    tx.plan.stats.neurons += 1;
    Ok(tx.plan.stats.neurons)
}

fn reserve(tx: &mut Tx<'_>, r: &Request) -> Result<Split, String> {
    let owner = r.owner;
    if !tx.plan.stats.live || !crate::valid_id(owner) {
        return Err("active governance member required".into());
    }
    if tx.data.splits.contains_key(&(owner, r.memo)) {
        return Err("split memo already used".into());
    }
    let mut n = tx.neuron(r.parent).ok_or("unknown neuron")?;
    if n.owner != owner {
        return Err("not neuron owner".into());
    }
    if maturity::merge::pending(tx.data, n.id) {
        return Err("maturity merge in progress".into());
    }
    if n.held != 0 || n.withdrawing || n.stake == 0 {
        return Err("stake or proposal fee held".into());
    }
    if r.fee == 0 || r.gross.saturating_sub(r.fee) < MIN_STAKE {
        return Err("child below minimum".into());
    }
    if n.stake.saturating_sub(n.fees).saturating_sub(r.gross) < MIN_STAKE {
        return Err("parent below minimum".into());
    }
    let grant = grant(tx.data, n.id);
    if grant.is_some() != r.reserve_key {
        return Err("stale motion key reservation".into());
    }
    if tx.data.owners.get(&owner) != Some(&n.id) && !tx.data.accounts.contains_key(&n.id) {
        return Err("missing child staking account".into());
    }
    let from = account_of(tx.data, &n);
    let sub = ledger::child(owner, r.memo);
    if from == sub
        || from == ledger::mint()
        || sub == ledger::mint()
        || sub == ledger::staking(owner)
    {
        return Err("invalid split account".into());
    }
    tx.bump_for(owner, n.id, r.epoch)?;
    let child = seat(tx, owner)?;
    permissions::reserve(tx, n.id);
    // Reserve the actual reverse edge. Existing detach logic then handles
    // an exiting target even if the transfer reply arrives much later.
    let mut follow = n.follow;
    if follow != 0 {
        let mut target = tx.neuron(follow).ok_or("missing followee")?;
        if target.followers.len() >= membership::MAX_FOLLOWERS {
            // No displacement. The original follow stays intact and the
            // child can vote directly or choose a different delegate.
            follow = 0;
        } else {
            target.followers.push(child);
            tx.save(target);
        }
    }
    tx.save(Neuron {
        id: child,
        owner,
        stake: 0,
        delay: 0,
        unlock: 0,
        since: 0,
        fees: 0,
        held: 0,
        follow,
        followers: Vec::new(),
        withdrawing: true,
    });
    let stake = n.stake;
    n.withdrawing = true;
    tx.save(n);
    Ok(Split {
        parent: r.parent,
        child,
        operation: r.operation,
        created_ns: r.created_ns,
        stake,
        grant,
        intent: Intent {
            key: Route::Split(owner, r.memo),
            ledger: r.token,
            from,
            to: r.governance,
            sub,
            gross: r.gross,
            fee: r.fee,
            deadline: u64::MAX,
        },
        outcome: Outcome::Reserved,
    })
}

pub(super) fn decide(tx: &mut Tx<'_>, c: &Change) -> Result<(), String> {
    let split = match c {
        Change::Reserve(r) => reserve(tx, r)?,
        Change::Settle {
            key,
            payment,
            at,
            release_key,
        } => {
            let mut s = lookup(tx.data, *key).ok_or("missing split")?;
            let result = s.receipt(*key, payment)?;
            if *at < s.created_ns / 1_000_000_000 || !s.held(tx.data) {
                return Err("missing split hold".into());
            }
            if *release_key != s.releasing_key(tx.data, payment.failed) {
                return Err("stale motion key reservation".into());
            }
            let mut parent = tx.neuron(s.parent).ok_or("missing parent")?;
            let mut child = tx.neuron(s.child).ok_or("missing child")?;
            parent.withdrawing = false;
            child.withdrawing = false;
            if payment.failed {
                tx.detach(&mut child);
            } else {
                parent.stake = parent
                    .stake
                    .checked_sub(s.intent.gross)
                    .ok_or("split exceeds stake")?;
                child.stake = s
                    .intent
                    .gross
                    .checked_sub(s.intent.fee)
                    .ok_or("split fee exceeds amount")?;
                child.since = parent.since;
                child.unlock = parent.unlock;
                child.delay = parent.delay;
                if let Some((signer, _)) = s.grant
                    && !*release_key
                {
                    tx.plan.motion_key = Some((
                        s.child,
                        motion_key::MotionKey {
                            principal: Some(signer),
                            revision: 1,
                            last_old_proposal: tx.plan.stats.proposals,
                        },
                    ));
                }
                maturity::inherit(tx, s.parent, s.child);
            }
            permissions::settle(tx, s.parent, s.child, payment.failed);
            tx.save(parent);
            tx.save(child);
            s.outcome = result;
            s
        }
    };
    tx.plan.split.0 = Some(split);
    Ok(())
}

fn authorized(data: &Data, entry: &Entry) -> bool {
    matches!(entry.flow, Flow::Payment(_))
        && lookup(data, entry.key).is_some_and(|s| {
            s.matches(entry.key, &entry.payment) && entry.matches(&s.intent) && s.held(data)
        })
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    pub(crate) fn authorizes_split(&self, entry: &Entry) -> cdk_rsx_reactor::Result<bool> {
        self.select(|d| authorized(d, entry))
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn settle_split(
        &self,
        log: Log<'_, '_>,
        key: &Route,
        payment: &Payment,
        at: u64,
    ) -> cdk_rsx_reactor::Result<Result<(), String>> {
        let Some(s) = self.select(|d| lookup(d, *key))? else {
            return Ok(Err("missing split".into()));
        };
        // A replay of an already committed Takt Local step must be read-only.
        if s.outcome != Outcome::Reserved {
            return Ok(s.receipt(*key, payment).and_then(|current| {
                if current == s.outcome {
                    Ok(())
                } else {
                    Err("conflicting split receipt".into())
                }
            }));
        }
        let release_key = self.select(|d| s.releasing_key(d, payment.failed))?;
        let change = Change::Settle {
            key: *key,
            payment: payment.clone(),
            at,
            release_key,
        };
        let delta = self.select(|d| permissions::release_delta(d, s.parent, payment.failed))?;
        Ok(self
            .dispatch(
                log,
                &permissions::checked(Command::Split(change), None, delta),
            )?
            .map(|_| ()))
    }
}

fn execution(s: &Split) -> Option<u64> {
    let e = root::read(|app| app.funds().lookup(s.intent.key))?;
    if let Flow::Payment(id) = e.flow
        && e.payment.id == s.operation
    {
        Some(id)
    } else {
        None
    }
}

#[cdk_rsx::dto]
pub struct SplitStatus {
    pub parent: u64,
    pub child: u64,
    pub gross: u64,
    pub fee: u64,
    pub execution: u64,
    pub operation_id: u64,
    pub block: Option<u64>,
    pub failed: bool,
    pub status: String,
}

#[cdk_rsx::query]
fn split_status(owner: Principal, memo: u64) -> Option<SplitStatus> {
    let s = select(|d| lookup(d, Route::Split(owner, memo)))?;
    let (status, block, failed) = match s.outcome {
        Outcome::Reserved => ("Pending", None, false),
        Outcome::Confirmed(b) => ("Confirmed", Some(b), false),
        Outcome::Declined => ("Declined", None, true),
    };
    Some(SplitStatus {
        parent: s.parent,
        child: if failed { 0 } else { s.child },
        gross: s.intent.gross,
        fee: s.intent.fee,
        execution: execution(&s)?,
        operation_id: s.operation,
        block,
        failed,
        status: status.into(),
    })
}

#[cdk_rsx::update]
fn split_neuron(id: u64, gross: u64, memo: u64) -> Result<u64, String> {
    split_as(id, gross, memo, None)
}
#[cdk_rsx::update]
fn split_as_delegate(id: u64, revision: u64, gross: u64, memo: u64) -> Result<u64, String> {
    let a = permissions::authority(id, revision, permissions::SPLIT)?;
    split_as(id, gross, memo, Some(a))
}
fn split_as(id: u64, gross: u64, memo: u64, auth: Option<Authority>) -> Result<u64, String> {
    let c = crate::live()?;
    let owner = permissions::acting_owner(auth);
    let key = Route::Split(owner, memo);
    if let Some(s) = select(|d| lookup(d, key)) {
        if s.parent != id || s.intent.gross != gross {
            return Err("split memo already used".into());
        }
        return execution(&s).ok_or_else(|| "missing split execution".into());
    }
    let (epoch, reserve_key) = select(|d| {
        (
            d.epoch.get(&owner).copied().unwrap_or_default(),
            grant(d, id).is_some(),
        )
    });
    let action = Change::Reserve(Request {
        owner,
        parent: id,
        gross,
        memo,
        token: c.token,
        governance: c.governance,
        fee: c.token_fee,
        operation: root::read(|app| app.funds().next_id()),
        created_ns: api::time(),
        epoch,
        reserve_key,
    });
    root::with(|app| {
        if app.payment_queue_full()? {
            return Ok(Err("payment queue full".into()));
        }
        let room = app.funds().required_slots(key)? + FUNDS_EXIT_SLOTS;
        if !app.audit().available(funds::Command::ID, room)? {
            return Ok(Err("insufficient payment history capacity".into()));
        }
        let delta = app.council().select(|d| permissions::slots(d, id))?;
        app.council().dispatch(
            app.audit(),
            &permissions::checked(Command::Split(action), auth, delta),
        )
    })?;
    // The Council reservation, Funds hold and Takt start share an IC
    // message. A downstream refusal must roll back the entire reservation.
    let intent = select(|d| lookup(d, key)).expect("committed split").intent;
    Ok(crate::workflows::payment::start(intent).expect("split admission failed"))
}

#[cfg(test)]
#[path = "split_tests.rs"]
mod tests;

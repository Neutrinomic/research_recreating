//! Unminted voting rewards belong to the permanent neuron ID. Each request
//! consumes a percentage of *remaining* free maturity, preserving the exact
//! destination across the delay, ledger retries and later owner actions.
use super::permissions::{self, Authority};
use super::{Command, Data, Tx, View, commit, neuron_of, parameters, select};
use crate::{
    audit::{FUNDS_EXIT_SLOTS, Log, Record},
    funds::{self, Entry, Flow, Intent, Route},
    ledger::{self, Payment},
    root,
    rows::{pack, unpack},
    types::{DAY, Network, Neuron, Recipient, destination},
};
use cdk_rsx::Principal;
use cdk_rsx_store::Scope;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[path = "merge.rs"]
pub(crate) mod merge;

const WAIT: u64 = 7 * DAY;
const MAX_PENDING: usize = 16;
const HEADS_PER_WAKE: usize = 8;
// IC time is nanoseconds in u64, so this bit is never part of a second
// timestamp. Give first attempts their own range even if all retry slots
// have been consumed. An in-flight item leaves both ranges.
const RETRY_RANGE: u64 = 1 << 63;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Claim {
    request: u64,
    due: u64,
    governance: Principal,
    intent: Intent,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Flight {
    operation: u64,
    started: u64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Paid {
    request: u64,
    operation: u64,
    block: u64,
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
struct Balance {
    revision: u64,
    free: u64,
    staked: u64,
    auto_stake: bool,
    queue: Vec<Claim>,
    flight: Option<Flight>,
    latest: Option<Paid>,
    declined: Option<u64>,
    retry_at: u64,
}

fn balance(data: &Data, id: u64) -> Balance {
    data.maturities
        .get(&id)
        .map_or_else(Balance::default, |row| unpack(row))
}

fn unlocked(n: &Neuron, at: u64) -> bool {
    n.stake == 0 || (n.unlock != 0 && n.unlock <= at)
}

impl Balance {
    fn bump(&mut self) {
        // Each increment needs at least one of the finite Council records
        // or a previously submitted ballot seat.
        self.revision = self
            .revision
            .checked_add(1)
            .expect("bounded maturity revision");
    }

    fn unlock(&mut self, n: &Neuron, at: u64) -> bool {
        if self.staked == 0 || !unlocked(n, at) {
            return false;
        }
        // Use the same logical revision for a query and for the subsequent
        // update. A signed request based on the smaller free balance is stale.
        self.free = self
            .free
            .checked_add(self.staked)
            .expect("bounded earned maturity");
        self.staked = 0;
        self.bump();
        true
    }

    fn slot(&self, id: u64) -> Option<[u64; 2]> {
        if self.flight.is_some() {
            return None;
        }
        let head = self.queue.first()?;
        let key = if self.declined.is_some() {
            RETRY_RANGE | self.retry_at
        } else {
            head.due
        };
        Some([key, id])
    }

    fn part(&self, percent: u8) -> Result<u64, String> {
        if !(1..=100).contains(&percent) {
            return Err("maturity percentage must be 1 through 100".into());
        }
        let amount = (u128::from(self.free) * u128::from(percent) / 100) as u64;
        if amount == 0 {
            return Err("insufficient free maturity".into());
        }
        Ok(amount)
    }
}

#[derive(Default)]
pub(super) struct Plan(BTreeMap<u64, Balance>, Option<(u64, merge::Reservation)>);

pub(super) fn apply(data: &mut Data, plan: Plan) {
    if let Some((id, r)) = plan.1 {
        data.merges.insert(id, pack(&r));
    }
    for (id, account) in plan.0 {
        let old = balance(data, id).slot(id);
        let new = account.slot(id);
        if old != new {
            if let Some(key) = old {
                assert!(data.mint_queue.remove(&key).is_some());
            }
            if let Some(key) = new {
                assert!(data.mint_queue.insert(key, 1).is_none());
            }
        }
        data.maturities.insert(id, pack(&account));
    }
}

pub(super) fn staked(data: &Data, n: &Neuron, at: u64) -> u64 {
    if unlocked(n, at) {
        0
    } else {
        balance(data, n.id).staked
    }
}

// Called with the previous lock terms before a relock or full withdrawal.
// Saving a neuron preserves any outstanding roll's first preimage.
pub(super) fn release(tx: &mut Tx<'_>, n: &Neuron, at: u64) {
    let mut b = balance(tx.data, n.id);
    if b.unlock(n, at) {
        tx.save(n.clone());
        tx.plan.maturity.0.insert(n.id, b);
    }
}

pub(super) fn inherit(tx: &mut Tx<'_>, parent: u64, child: u64) {
    if balance(tx.data, parent).auto_stake {
        tx.plan.maturity.0.insert(
            child,
            Balance {
                auto_stake: true,
                ..Balance::default()
            },
        );
    }
}

pub(super) fn award(tx: &mut Tx<'_>, id: u64, amount: u64, at: u64) -> Result<(), String> {
    if amount == 0 {
        return Ok(());
    }
    let n = tx.neuron(id).ok_or("missing reward neuron")?;
    if n.stake == 0 && n.withdrawing {
        return Err("unconfirmed split cannot earn maturity".into());
    }
    let mut b = tx
        .plan
        .maturity
        .0
        .remove(&id)
        .unwrap_or_else(|| balance(tx.data, id));
    let total = b.queue.iter().try_fold(
        b.free.checked_add(b.staked).ok_or("maturity overflow")?,
        |sum, claim| {
            sum.checked_add(claim.intent.gross)
                .ok_or("maturity overflow")
        },
    )?;
    if total
        .checked_add(merge::held(tx.data, id))
        .and_then(|t| t.checked_add(amount))
        .is_none_or(|v| v > u64::MAX / 3)
    {
        return Err("maturity overflow".into());
    }
    let released = b.unlock(&n, at);
    let compound = b.auto_stake && !unlocked(&n, at);
    if released || compound {
        tx.save(n);
    }
    if compound {
        b.staked += amount;
    } else {
        b.free += amount;
    }
    b.bump();
    tx.plan.maturity.0.insert(id, b);
    Ok(())
}

#[derive(Serialize)]
pub(crate) enum Edit {
    Stake(u8),
    Auto(bool),
    Disburse {
        percent: u8,
        config: Network,
        recipient: Option<Recipient>,
    },
}

#[derive(Serialize)]
pub(crate) enum Change {
    Edit {
        id: u64,
        owner: Principal,
        revision: u64,
        edit: Edit,
        at: u64,
    },
    Begin {
        id: u64,
        operation: u64,
        intent: Intent,
        retry: bool,
        at: u64,
    },
    Settle {
        id: u64,
        key: Route,
        payment: Payment,
        at: u64,
    },
    Merge(merge::Action),
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    // Book both first-attempt records now. A confirmed first refusal
    // consumes its reservation. Any retry must admit fresh room.
    match change {
        Change::Merge(action) => merge::audit(action),
        Change::Edit { id, edit, .. } => match edit {
            Edit::Stake(_) => (60, *id, 0),
            Edit::Auto(_) => (61, *id, 0),
            Edit::Disburse { .. } => (62, *id, 2),
        },
        Change::Begin {
            operation, retry, ..
        } => (63, *operation, if *retry { 1 } else { -1 }),
        Change::Settle { payment, .. } => (if payment.failed { 65 } else { 64 }, payment.id, -1),
    }
}

fn edit_balance(
    tx: &mut Tx<'_>,
    n: &Neuron,
    revision: u64,
    edit: &Edit,
    at: u64,
) -> Result<Balance, String> {
    let mut b = balance(tx.data, n.id);
    let released = b.unlock(n, at);
    if b.revision != revision {
        return Err("stale maturity revision".into());
    }
    b.bump();
    match edit {
        Edit::Stake(percent) => {
            if n.withdrawing || unlocked(n, at) {
                return Err("stake maturity requires a locked neuron".into());
            }
            let amount = b.part(*percent)?;
            b.free -= amount;
            b.staked = b.staked.checked_add(amount).ok_or("maturity overflow")?;
        }
        Edit::Auto(enabled) => {
            if n.withdrawing || n.stake == 0 || b.auto_stake == *enabled {
                return Err("stake unavailable or auto-stake unchanged".into());
            }
            b.auto_stake = *enabled;
        }
        Edit::Disburse {
            percent,
            config,
            recipient,
        } => {
            if b.queue.len() >= MAX_PENDING {
                return Err("maturity queue full".into());
            }
            let gross = b.part(*percent)?;
            if u128::from(gross) * 95 / 100 < u128::from(config.token_fee) {
                let minimum = (u128::from(config.token_fee) * 100).div_ceil(95);
                return Err(format!(
                    "maturity below the minimum payout of {minimum} e8s"
                ));
            }
            let (to, sub) = destination(config, n.owner, recipient.clone())?;
            let due = at
                .checked_add(WAIT)
                .filter(|v| *v < RETRY_RANGE)
                .ok_or("maturity deadline overflow")?;
            b.free -= gross;
            b.queue.push(Claim {
                request: b.revision,
                due,
                governance: config.governance,
                intent: Intent {
                    key: Route::Maturity(n.id, b.revision),
                    ledger: config.token,
                    from: ledger::mint(),
                    to,
                    sub,
                    gross,
                    fee: 0,
                    deadline: u64::MAX,
                },
            });
        }
    }
    if released || matches!(edit, Edit::Stake(_)) {
        tx.save(n.clone());
    }
    Ok(b)
}

fn settle(b: &mut Balance, key: Route, p: &Payment, at: u64) -> Result<(), String> {
    let head = b.queue.first().ok_or("missing maturity claim")?;
    let flight = b.flight.ok_or("no active maturity payout")?;
    if head.intent.key != key
        || p.id != flight.operation
        || p.sender != head.governance
        || p.block.is_some() == p.failed
        || p.attempts == 0
        || (p.failed && p.attempts != 1)
        || at < flight.started
        || p.created_at_time / 1_000_000_000 != flight.started
        || !funds::matches_payment(&head.intent, p)
    {
        return Err("maturity payment receipt mismatch".into());
    }
    b.flight = None;
    if let Some(block) = p.block {
        b.latest = Some(Paid {
            request: head.request,
            operation: p.id,
            block,
        });
        b.queue.remove(0);
        b.declined = None;
        b.retry_at = 0;
    } else {
        // Keep the reservation. A helper may try again immediately. Avoid
        // consuming the journal every minute on a persistent ledger refusal.
        b.declined = Some(p.id);
        b.retry_at = at.saturating_add(DAY);
    }
    Ok(())
}

pub(super) fn decide(tx: &mut Tx<'_>, change: &Change) -> Result<(), String> {
    if !tx.plan.stats.live || !parameters(tx.data).enabled() {
        return Err("voting rewards inactive".into());
    }
    let (id, updated) = match change {
        Change::Merge(action) => return merge::decide(tx, action),
        Change::Edit {
            id,
            owner,
            revision,
            edit,
            at,
        } => {
            let n = tx.neuron(*id).ok_or("unknown neuron")?;
            if !crate::valid_id(*owner) || *owner != n.owner {
                return Err("only the neuron owner may change maturity".into());
            }
            (*id, edit_balance(tx, &n, *revision, edit, *at)?)
        }
        Change::Begin {
            id,
            operation,
            intent,
            retry,
            at,
        } => {
            let mut b = balance(tx.data, *id);
            let head = b.queue.first().ok_or("no pending maturity payout")?;
            if b.flight.is_some()
                || head.intent != *intent
                || intent.key != Route::Maturity(*id, head.request)
                || *at < head.due
                || *retry != b.declined.is_some()
                || b.declined.is_some_and(|op| *operation <= op)
            {
                return Err("stale or premature maturity payout".into());
            }
            b.flight = Some(Flight {
                operation: *operation,
                started: *at,
            });
            (*id, b)
        }
        Change::Settle {
            id,
            key,
            payment,
            at,
        } => {
            let mut b = balance(tx.data, *id);
            settle(&mut b, *key, payment, *at)?;
            (*id, b)
        }
    };
    tx.plan.maturity.0.insert(id, updated);
    Ok(())
}

fn authorized(data: &Data, entry: &Entry) -> bool {
    if let Some((id, _)) = entry.key.merge_parts() {
        return merge::authorized(data, id, entry);
    }
    let Route::Maturity(id, _) = entry.key else {
        return false;
    };
    let b = balance(data, id);
    let Some(head) = b.queue.first() else {
        return false;
    };
    let Some(flight) = b.flight else { return false };
    let p = &entry.payment;
    matches!(entry.flow, Flow::Payment(_))
        && flight.operation == p.id
        && flight.started >= head.due
        && p.created_at_time / 1_000_000_000 == flight.started
        && p.sender == head.governance
        && entry.matches(&head.intent)
        && funds::matches_payment(&head.intent, p)
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    pub(crate) fn authorizes_maturity(&self, entry: &Entry) -> cdk_rsx_reactor::Result<bool> {
        self.select(|data| authorized(data, entry))
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn settle_maturity(
        &self,
        log: Log<'_, '_>,
        key: &Route,
        payment: &Payment,
        at: u64,
    ) -> cdk_rsx_reactor::Result<Result<(), String>> {
        if let Some((id, request)) = key.merge_parts() {
            return merge::settle(self, log, id, request, payment, at);
        }
        let Route::Maturity(id, request) = *key else {
            return Ok(Err("wrong maturity route".into()));
        };
        let b = self.select(|d| balance(d, id))?;
        // Funds has authenticated the exact receipt. A Local step replay
        // after this Council write must not remove the next queued request.
        if b.latest
            .is_some_and(|done| done.request >= request && done.operation >= payment.id)
            || b.declined
                .is_some_and(|op| op >= payment.id && payment.failed)
        {
            return Ok(Ok(()));
        }
        let action = Change::Settle {
            id,
            key: *key,
            payment: payment.clone(),
            at,
        };
        Ok(self.dispatch(log, &Command::Maturity(action))?.map(|_| ()))
    }
}

#[cdk_rsx::dto]
pub struct MaturityPayout {
    pub request: u64,
    pub amount: u64,
    pub to: Principal,
    pub sub: Vec<u8>,
    pub due: u64,
    pub operation_id: Option<u64>,
    pub execution: Option<u64>,
}

#[cdk_rsx::dto]
pub struct MaturityReceipt {
    pub request: u64,
    pub operation_id: u64,
    pub execution: u64,
    pub block: u64,
}

#[cdk_rsx::dto]
pub struct Maturity {
    pub revision: u64,
    pub free: u64,
    pub staked: u64,
    pub auto_stake: bool,
    pub pending: Vec<MaturityPayout>,
    pub latest: Option<MaturityReceipt>,
}

fn execution(operation: u64) -> u64 {
    let entry = root::read(|app| app.funds().get(operation)).expect("recorded mint");
    let Flow::Payment(id) = entry.flow else {
        unreachable!("unexpected mint workflow")
    };
    id
}

#[cdk_rsx::dto]
pub struct MaturityRetry {
    pub request: u64,
    pub operation_id: u64,
    pub execution: u64,
    pub automatic_retry_at: u64,
}

// Keep the existing payout DTO stable. Expose a declined head only to
// its owner, and only until a replacement has started.
#[cdk_rsx::query]
fn maturity_retry(id: u64) -> Option<MaturityRetry> {
    let owner = crate::caller();
    let (operation_id, request, automatic_retry_at) = select(|data| {
        if !crate::valid_id(owner) || neuron_of(data, id)?.owner != owner {
            return None;
        }
        let b = balance(data, id);
        if b.flight.is_some() {
            return None;
        }
        Some((b.declined?, b.queue.first()?.request, b.retry_at))
    })?;
    Some(MaturityRetry {
        request,
        operation_id,
        execution: execution(operation_id),
        automatic_retry_at,
    })
}

#[cdk_rsx::query]
fn maturity(id: u64) -> Option<Maturity> {
    let owner = crate::caller();
    let at = crate::now();
    let b = select(|data| {
        let n = neuron_of(data, id)?;
        if n.owner != owner || !crate::valid_id(owner) {
            return None;
        }
        let mut b = balance(data, id);
        b.unlock(&n, at);
        Some(b)
    })?;
    let latest = b.latest.map(|paid| MaturityReceipt {
        request: paid.request,
        operation_id: paid.operation,
        execution: execution(paid.operation),
        block: paid.block,
    });
    let pending = b
        .queue
        .into_iter()
        .enumerate()
        .map(|(index, claim)| {
            let operation_id = b
                .flight
                .filter(|_| index == 0)
                .map(|flight| flight.operation);
            MaturityPayout {
                request: claim.request,
                amount: claim.intent.gross,
                to: claim.intent.to,
                sub: claim.intent.sub,
                due: claim.due,
                operation_id,
                execution: operation_id.map(execution),
            }
        })
        .collect();
    Some(Maturity {
        revision: b.revision,
        free: b.free,
        staked: b.staked,
        auto_stake: b.auto_stake,
        pending,
        latest,
    })
}

fn edit(id: u64, revision: u64, edit: Edit) -> Result<u64, String> {
    edit_as(id, revision, edit, None)
}
fn edit_as(id: u64, revision: u64, edit: Edit, auth: Option<Authority>) -> Result<u64, String> {
    let next = revision.checked_add(1).ok_or("invalid maturity revision")?;
    let cmd = Command::Maturity(Change::Edit {
        id,
        owner: permissions::acting_owner(auth),
        revision,
        edit,
        at: crate::now(),
    });
    let payment_config = match &cmd {
        Command::Maturity(Change::Edit {
            edit: Edit::Disburse { config, .. },
            ..
        }) => Some(config.clone()),
        _ => None,
    };
    let cmd = permissions::checked(cmd, auth, 0);
    if let Some(ref config) = payment_config {
        // Council and Funds each reserve two future records. Recheck the
        // exact accepted intent from Council before binding it in Funds.
        // Neither the queue nor a one-sided booking may commit alone.
        root::with(|app| {
            if !app
                .audit()
                .available(funds::Command::ID, FUNDS_EXIT_SLOTS + 3)?
            {
                return Ok(Err("insufficient mint history capacity".to_string()));
            }
            if let Err(e) = app.council().dispatch(app.audit(), &cmd)? {
                return Ok(Err(e));
            }
            let intent = app.council().select(|d| {
                let last = balance(d, id).queue.pop().expect("enqueued claim");
                assert_eq!(last.request, next);
                last.intent
            })?;
            app.funds()
                .book_maturity(app.audit(), config, intent)?
                .expect("matching maturity booking");
            Ok(Ok(()))
        })?;
    } else {
        commit(cmd)?;
    }
    Ok(next)
}

#[cdk_rsx::update]
fn stake_maturity(id: u64, percent: u8, revision: u64) -> Result<u64, String> {
    crate::live()?;
    edit(id, revision, Edit::Stake(percent))
}

#[cdk_rsx::update]
fn set_auto_stake_maturity(id: u64, enabled: bool, revision: u64) -> Result<u64, String> {
    crate::live()?;
    edit(id, revision, Edit::Auto(enabled))
}

#[cdk_rsx::update]
fn disburse_maturity(
    id: u64,
    percent: u8,
    revision: u64,
    recipient: Option<Recipient>,
) -> Result<u64, String> {
    let config = crate::live()?;
    edit(
        id,
        revision,
        Edit::Disburse {
            percent,
            config,
            recipient,
        },
    )
}

fn submit(id: u64, at: u64) -> Result<u64, String> {
    let b = select(|d| balance(d, id));
    if let Some(flight) = b.flight {
        return Ok(execution(flight.operation));
    }
    let head = b.queue.first().ok_or("no pending maturity payout")?;
    if at < head.due {
        return Err("maturity payout not due".into());
    }
    let intent = head.intent.clone();
    root::with(|app| {
        if app.payment_queue_full()? {
            return Ok(Err("payment queue full".to_string()));
        }
        let slots = app.funds().required_slots(intent.key)?;
        if slots > 0
            && !app
                .audit()
                .available(funds::Command::ID, slots + FUNDS_EXIT_SLOTS)?
        {
            return Ok(Err("insufficient mint history capacity".to_string()));
        }
        let action = Change::Begin {
            id,
            operation: app.funds().next_id()?,
            intent: intent.clone(),
            retry: b.declined.is_some(),
            at,
        };
        app.council()
            .dispatch(app.audit(), &Command::Maturity(action))
    })?;
    // One IC turn. A later admission failure must roll back Begin.
    Ok(crate::workflows::payment::start(intent).expect("reserved maturity admission"))
}

#[cdk_rsx::update]
fn finalize_maturity(id: u64) -> Result<u64, String> {
    crate::live()?;
    submit(id, crate::now())
}

fn due_heads(data: &Data, at: u64) -> Vec<u64> {
    let first = data
        .mint_queue
        .range(..=[at, u64::MAX])
        .map(|(key, _)| key[1]);
    let retries = data
        .mint_queue
        .range([RETRY_RANGE, 0]..=[RETRY_RANGE | at, u64::MAX])
        .map(|(key, _)| key[1]);
    // Service one from each range before filling the remaining batch.
    // Retry saturation must never hide an already booked first attempt.
    let mut first = first;
    let mut retries = retries;
    first
        .next()
        .into_iter()
        .chain(retries.next())
        .chain(first)
        .chain(retries)
        .take(HEADS_PER_WAKE)
        .collect()
}

pub(crate) async fn advance() {
    let at = crate::now();
    for id in select(|d| due_heads(d, at)) {
        // A full Takt queue or no headroom for a fresh retry keeps the
        // claim indexed. Independent first attempts may still be admitted.
        let _ = submit(id, at);
    }
}

#[cfg(test)]
#[path = "maturity_tests.rs"]
mod tests;

#[cdk_rsx::dto]
pub struct DelegateMaturity {
    pub revision: u64,
    pub free: u64,
    pub staked: u64,
    pub auto_stake: bool,
    pub pending: u32,
}
#[cdk_rsx::query]
fn delegated_maturity(id: u64) -> Option<DelegateMaturity> {
    crate::require_role(|c| c.governance);
    let actor = crate::caller();
    let at = crate::now();
    select(|d| {
        let n = neuron_of(d, id)?;
        if !permissions::may_read_balance(d, id, actor) {
            return None;
        }
        let mut b = balance(d, id);
        b.unlock(&n, at);
        Some(DelegateMaturity {
            revision: b.revision,
            free: b.free,
            staked: b.staked,
            auto_stake: b.auto_stake,
            pending: b.queue.len() as u32,
        })
    })
}
#[cdk_rsx::update]
fn stake_maturity_as_delegate(
    id: u64,
    permission_revision: u64,
    percent: u8,
    revision: u64,
) -> Result<u64, String> {
    let a = permissions::authority(id, permission_revision, permissions::STAKE)?;
    edit_as(id, revision, Edit::Stake(percent), Some(a))
}
#[cdk_rsx::update]
fn auto_stake_as_delegate(
    id: u64,
    permission_revision: u64,
    enabled: bool,
    revision: u64,
) -> Result<u64, String> {
    let a = permissions::authority(id, permission_revision, permissions::CONFIGURE)?;
    edit_as(id, revision, Edit::Auto(enabled), Some(a))
}
#[cdk_rsx::update]
fn disburse_maturity_as_delegate(
    id: u64,
    permission_revision: u64,
    percent: u8,
    revision: u64,
    recipient: Option<Recipient>,
) -> Result<u64, String> {
    let a = permissions::authority(id, permission_revision, permissions::PAY_MATURITY)?;
    edit_as(
        id,
        revision,
        Edit::Disburse {
            percent,
            config: crate::live()?,
            recipient,
        },
        Some(a),
    )
}

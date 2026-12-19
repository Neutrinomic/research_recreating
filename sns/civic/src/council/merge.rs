//! Convert free maturity to a ledger-backed stake in this same neuron.
//! No caller-supplied recipient. Unlike a queued payout, a definite refusal
//! returns the amount to free maturity and consumes the authorization.
use super::super::permissions::{self, Authority};
use super::*;
use crate::council::{account_of, exits, rewards};
use crate::history::exclusion::Exclusion;

#[derive(Serialize, Deserialize, PartialEq, Eq)]
enum Outcome {
    Pending,
    Paid(u64),
    Declined,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Reservation {
    operation: u64,
    intent: Intent,
    owner: Principal,
    at: u64,
    stake: u64,
    delay: u64,
    since: u64,
    unlock: u64,
    outcome: Outcome,
}

fn latest(data: &Data, id: u64) -> Option<Reservation> {
    data.merges.get(&id).map(|row| unpack(row))
}

pub(super) fn held(data: &Data, id: u64) -> u64 {
    latest(data, id)
        .filter(|r| r.outcome == Outcome::Pending)
        .map_or(0, |r| r.intent.gross)
}

pub(in crate::council) fn pending(data: &Data, id: u64) -> bool {
    held(data, id) != 0
}

fn confirmed(data: &Data, n: &Neuron) -> bool {
    data.owners.get(&n.owner) == Some(&n.id) || data.accounts.contains_key(&n.id)
}

impl Reservation {
    fn matches(&self, data: &Data, n: &Neuron, key: Route, p: &Payment) -> bool {
        self.outcome == Outcome::Pending
            && self.intent.key == key
            && key.merge_parts().is_some_and(|(id, _)| id == n.id)
            && p.id == self.operation
            && p.created_at_time / 1_000_000_000 == self.at
            && p.sender == self.intent.to
            && funds::matches_payment(&self.intent, p)
            && n.owner == self.owner
            && !n.withdrawing
            && (n.stake, n.since, n.delay, n.unlock)
                == (self.stake, self.since, self.delay, self.unlock)
            && confirmed(data, n)
            && account_of(data, n) == self.intent.sub
    }
}

#[derive(Serialize)]
pub(crate) enum Action {
    Reserve {
        owner: Principal,
        id: u64,
        percent: u8,
        revision: u64,
        expected_stake: u64,
        config: Network,
        operation: u64,
        at: u64,
    },
    Settle {
        key: Route,
        payment: Payment,
        at: u64,
        absence: Option<(Exclusion, Option<[u64; 3]>)>,
    },
}

pub(super) fn audit(action: &Action) -> (u8, u64, i32) {
    match action {
        Action::Reserve { id, .. } => (66, *id, 1),
        Action::Settle {
            payment,
            absence: Some(_),
            ..
        } => (69, payment.id, -1),
        Action::Settle { payment, .. } => (if payment.failed { 68 } else { 67 }, payment.id, -1),
    }
}

// Use the full elapsed age before dilution, even past the bonus cap.
// The original reservation second is stable across retries and upgrades.
fn credit(n: &mut Neuron, amount: u64, at: u64) -> Result<(), String> {
    let stake = n
        .stake
        .checked_add(amount)
        .ok_or("merge exceeds stake range")?;
    if n.stake == 0 {
        // A late reward can be earned by an already exited voter.
        n.unlock = at.max(1);
        n.delay = 0;
        n.since = 0;
    } else if n.unlock == 0 {
        let age = u128::from(at.saturating_sub(n.since)) * u128::from(n.stake) / u128::from(stake);
        n.since = at - age as u64;
    }
    n.stake = stake;
    Ok(())
}

pub(super) fn decide(tx: &mut Tx<'_>, action: &Action) -> Result<(), String> {
    let data = tx.data;
    let (id, mut b, r) = match *action {
        Action::Reserve {
            owner,
            id,
            percent,
            revision,
            expected_stake,
            ref config,
            operation,
            at,
        } => {
            let n = tx.neuron(id).ok_or("unknown neuron")?;
            if !crate::valid_id(owner) || owner != n.owner {
                return Err("only the neuron owner may merge maturity".into());
            }
            if !confirmed(data, &n) || n.withdrawing || exits::busy(data, &n) || pending(data, id) {
                return Err("staking account busy or unconfirmed".into());
            }
            if n.stake != expected_stake {
                return Err("stale stake".into());
            }
            let mut b = balance(data, id);
            let released = b.unlock(&n, at);
            if b.revision != revision {
                return Err("stale maturity revision".into());
            }
            let amount = b.part(percent)?;
            if amount <= config.token_fee {
                return Err(format!("merge must exceed {} e8s", config.token_fee));
            }
            if n.stake
                .checked_add(amount)
                .is_none_or(|v| v > rewards::max_supply(data, config))
            {
                return Err("merge exceeds issued and earned supply".into());
            }
            tx.bump_for(
                owner,
                id,
                data.epoch.get(&owner).copied().unwrap_or_default(),
            )?;
            if released {
                tx.save(n.clone());
            }
            b.free -= amount;
            let intent = Intent {
                key: Route::merge(
                    id,
                    b.revision
                        .checked_add(1)
                        .ok_or("maturity revision exhausted")?,
                ),
                ledger: config.token,
                from: ledger::mint(),
                to: config.governance,
                sub: account_of(data, &n),
                gross: amount,
                fee: 0,
                deadline: u64::MAX,
            };
            intent.validate(config, config.governance, 0)?;
            (
                id,
                b,
                Reservation {
                    operation,
                    intent,
                    owner,
                    at,
                    stake: n.stake,
                    delay: n.delay,
                    since: n.since,
                    unlock: n.unlock,
                    outcome: Outcome::Pending,
                },
            )
        }
        Action::Settle {
            key,
            ref payment,
            at,
            ref absence,
        } => {
            let (id, _) = key.merge_parts().ok_or("wrong merge route")?;
            let mut r = latest(data, id).ok_or("missing maturity merge")?;
            let mut n = tx.neuron(id).ok_or("missing merge neuron")?;
            if !r.matches(data, &n, key, payment)
                || at < r.at
                || payment.block.is_some() == payment.failed
                || payment.attempts == 0
                || (payment.failed && payment.attempts != 1 && absence.is_none())
            {
                return Err("maturity merge receipt mismatch".into());
            }
            if let Some((proof, prior)) = absence {
                proof.check(payment, *prior)?;
                if !proof.complete()
                    || !payment.failed
                    || at.saturating_sub(r.at) < funds::REPLAY_WINDOW_NS / 1_000_000_000
                {
                    return Err("incomplete merge exclusion".into());
                }
            }
            // Read the current balances, not a copy from reservation time.
            // Awards, auto-staking and queued payouts may have progressed.
            let mut b = balance(data, id);
            if let Some(block) = payment.block {
                credit(&mut n, r.intent.gross, r.at)?;
                tx.save(n);
                r.outcome = Outcome::Paid(block);
            } else {
                b.free = b
                    .free
                    .checked_add(r.intent.gross)
                    .ok_or("maturity overflow")?;
                r.outcome = Outcome::Declined;
            }
            (id, b, r)
        }
    };
    b.bump();
    tx.plan.maturity.0.insert(id, b);
    tx.plan.maturity.1 = Some((id, r));
    Ok(())
}

pub(super) fn authorized(data: &Data, id: u64, entry: &Entry) -> bool {
    let Some(r) = latest(data, id) else {
        return false;
    };
    matches!(entry.flow, Flow::Payment(_))
        && entry.matches(&r.intent)
        && neuron_of(data, id).is_some_and(|n| r.matches(data, &n, entry.key, &entry.payment))
}

pub(super) fn settle(
    view: &View<'_, Scope<'_>>,
    log: Log<'_, '_>,
    id: u64,
    request: u64,
    p: &Payment,
    at: u64,
) -> cdk_rsx_reactor::Result<Result<(), String>> {
    let key = Route::merge(id, request);
    if let Some(r) = view.select(|d| latest(d, id))? {
        // Funds already authenticated the receipt. An older local replay
        // cannot settle or undo the next reservation.
        if r.operation > p.id
            && r.intent
                .key
                .merge_parts()
                .is_some_and(|(_, new)| new > request)
        {
            return Ok(Ok(()));
        }
        let repeated = match (&r.outcome, p.block, p.failed) {
            (Outcome::Declined, None, true) => true,
            (Outcome::Paid(x), Some(y), false) => *x == y,
            _ => false,
        };
        if repeated
            && r.operation == p.id
            && r.intent.key == key
            && funds::matches_payment(&r.intent, p)
            && p.sender == r.intent.to
            && p.created_at_time / 1_000_000_000 == r.at
        {
            return Ok(Ok(()));
        }
    }
    let change = Change::Merge(Action::Settle {
        key,
        payment: p.clone(),
        at,
        absence: None,
    });
    Ok(view.dispatch(log, &Command::Maturity(change))?.map(|_| ()))
}

pub(crate) fn held_by(data: &Data, id: u64, owner: Principal, operation: u64) -> bool {
    latest(data, id).is_some_and(|r| {
        r.owner == owner && r.operation == operation && r.outcome == Outcome::Pending
    })
}

impl View<'_, Scope<'_>> {
    pub(crate) fn restore_unminted(
        &self,
        log: Log<'_, '_>,
        entry: &Entry,
        evidence: Exclusion,
        prior: Option<[u64; 3]>,
        at: u64,
    ) -> cdk_rsx_reactor::Result<Result<u64, String>> {
        let change = Action::Settle {
            key: entry.key,
            payment: entry.payment.clone(),
            at,
            absence: Some((evidence, prior)),
        };
        self.dispatch(log, &Command::Maturity(Change::Merge(change)))
    }
}

#[cdk_rsx::dto]
pub struct MaturityMerge {
    pub request: u64,
    pub operation_id: u64,
    pub execution: u64,
    pub reserved_at: u64,
    pub amount: u64,
    pub previous_stake_e8s: u64,
    pub new_stake_e8s: Option<u64>,
    pub block: Option<u64>,
    pub failed: bool,
}

#[cdk_rsx::query]
fn maturity_merge(id: u64) -> Option<MaturityMerge> {
    let owner = crate::caller();
    let r = select(|d| latest(d, id))?;
    if !crate::valid_id(owner) || r.owner != owner {
        return None;
    }
    let (_, request) = r.intent.key.merge_parts()?;
    let block = if let Outcome::Paid(block) = r.outcome {
        Some(block)
    } else {
        None
    };
    Some(MaturityMerge {
        request,
        operation_id: r.operation,
        execution: execution(r.operation),
        reserved_at: r.at,
        amount: r.intent.gross,
        previous_stake_e8s: r.stake,
        new_stake_e8s: block.map(|_| r.stake + r.intent.gross),
        block,
        failed: r.outcome == Outcome::Declined,
    })
}

#[cdk_rsx::update]
fn merge_maturity(id: u64, percent: u8, revision: u64, expected_stake: u64) -> Result<u64, String> {
    merge_as(id, percent, revision, expected_stake, None)
}
#[cdk_rsx::update]
fn merge_maturity_as_delegate(
    id: u64,
    permission_revision: u64,
    percent: u8,
    revision: u64,
    expected_stake: u64,
) -> Result<u64, String> {
    let a = permissions::authority(id, permission_revision, permissions::MERGE)?;
    merge_as(id, percent, revision, expected_stake, Some(a))
}
fn merge_as(
    id: u64,
    percent: u8,
    revision: u64,
    expected_stake: u64,
    auth: Option<Authority>,
) -> Result<u64, String> {
    let config = crate::live()?;
    let intent = root::with(|app| {
        if app.payment_queue_full()? {
            return Ok(Err("payment queue full".to_string()));
        }
        if !app
            .audit()
            .available(funds::Command::ID, FUNDS_EXIT_SLOTS + 3)?
        {
            return Ok(Err("insufficient mint history capacity".to_string()));
        }
        let action = Action::Reserve {
            owner: permissions::acting_owner(auth),
            id,
            percent,
            revision,
            expected_stake,
            config: config.clone(),
            operation: app.funds().next_id()?,
            at: crate::now(),
        };
        let cmd = permissions::checked(Command::Maturity(Change::Merge(action)), auth, 0);
        if let Err(e) = app.council().dispatch(app.audit(), &cmd)? {
            return Ok(Err(e));
        }
        let intent = app
            .council()
            .select(|d| latest(d, id).expect("reserved merge").intent)?;
        app.funds()
            .book_maturity(app.audit(), &config, intent.clone())?
            .expect("matching merge booking");
        Ok(Ok(intent))
    })?;
    // One turn. Admission must roll back both bookings on any failure.
    Ok(crate::workflows::payment::start(intent).expect("reserved merge admission"))
}

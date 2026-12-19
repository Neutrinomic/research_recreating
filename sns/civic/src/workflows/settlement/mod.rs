//! Exactly one execution per accepted buyer. Admission records the business
//! identity in the same turn as a budget-zero Takt send. Recovery takes an
//! execution ID only. No caller supplies a successor or a transfer payload.
pub mod memory;
pub mod operations;
pub mod rules;
#[cfg(test)]
mod tests;

use crate::{audit::Record as _, funds, root, swap::Command, workflows::Services};
use cdk_rsx::{Principal, api};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Key, Known, Phase, Problem, Status};
use memory::current::*;
pub use operations::Operations;

cdk_rsx_takt::workflow!("settlement");

pub(crate) struct Factory(pub(crate) Services);
impl cdk_rsx_takt::DefinitionFactory for Factory {
    type Data = Progress;
    type Error = Error;
    type View<'a, 's>
        = generated::Workflow<Operations<'a, 's>>
    where
        Self: 'a,
        's: 'a;

    fn view<'a, 's>(&'a self, scope: &'a Scope<'s>) -> Self::View<'a, 's> {
        generated::Workflow::new(Operations::new(&self.0, scope))
    }
}

#[cdk_rsx::update]
fn settle_buyer(owner: Principal) -> Result<u64, String> {
    crate::swap_role()?;
    begin(owner)
}

pub(crate) fn begin(owner: Principal) -> Result<u64, String> {
    root::with(|app| {
        let buyer = app.swap().buyer(owner)?;
        if let Some(execution) = buyer.execution {
            return Ok(Ok(execution));
        }
        let sale = app.swap().sale()?;
        if buyer.accepted == 0 || sale.phase != "Committed" {
            return Ok(Err("no committed bid for this buyer".into()));
        }
        // Bid confirmation already reserved the swap records. Hold capacity
        // for both debits and their receipts on the separate funds chain.
        let slots = app.funds().required_slots(funds::Route::Fund(owner))?;
        if !app.audit().available(funds::Command::ID, slots)? {
            return Ok(Err("insufficient settlement history capacity".into()));
        }
        let cfg = app.settings().config()?;
        let intent = operations::funding_intent(&cfg, owner, buyer.accepted, sale.raised);
        let now = api::time();
        let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
        let input = Progress::Bid(Bid { owner });
        let execution = match app.settlements().send(&workflow, input, now, 0)? {
            Ok(id) => id,
            Err(Problem::Busy) => return Ok(Err("settlement queue full".into())),
            Err(_) => return Ok(Err("settlement admission unavailable".into())),
        };
        app.swap()
            .dispatch(app.audit(), &Command::Admit { owner, execution })?
            .expect("queued settlement must own the bid");
        app.funds()
            .reserve(
                app.audit(),
                &cfg,
                intent,
                funds::Flow::Settlement(execution),
                now,
            )?
            .expect("queued settlement must own the funding hold");
        Ok(Ok(execution))
    })
}

#[cdk_rsx::dto]
pub struct SettlementStatus {
    pub id: u64,
    pub owner: Principal,
    pub neuron: u64,
    pub status: String,
    pub stage: String,
    pub operation_id: Option<u64>,
}

fn stage(progress: Progress) -> (&'static str, Option<u64>) {
    match progress {
        Progress::Bid(_) => ("Allocate", None),
        Progress::Allocation(a) => ("Fund", Some(a.operation)),
        Progress::Funded(f) => ("RecordFunding", Some(f.allocation.operation)),
        Progress::Stake(_) => ("Register", None),
        Progress::Registered(_) => ("AuthorizeSweep", None),
        Progress::Sweep(s) => ("Collect", Some(s.operation)),
        Progress::Swept(s) => ("Finish", Some(s.sweep.operation)),
        Progress::Settled(_) => ("Done", None),
    }
}

#[cdk_rsx::query]
fn settlement_status(id: u64) -> Option<SettlementStatus> {
    inspect(id)
}

fn inspect(id: u64) -> Option<SettlementStatus> {
    root::read(|app| {
        let Some(owner) = app.swap().execution(id)? else {
            return Ok(None);
        };
        let buyer = app.swap().buyer(owner)?;
        // The final buyer receipt outlives Takt's bounded result retention.
        let snapshot = app.settlements().snapshot(id)?;
        let (status, step, operation_id) = match snapshot {
            Some(snapshot) if matches!(snapshot.status, Status::Running) => {
                let node = snapshot.nodes.first();
                let (step, operation) = stage(node.map_or(snapshot.input, |n| n.data));
                let status = if node.is_some_and(|n| matches!(n.phase, Phase::Blocked(_))) {
                    "Blocked"
                } else {
                    "Pending"
                };
                (status, step, operation)
            }
            Some(cdk_rsx_takt::Snapshot {
                status: Status::Succeeded(Progress::Settled(s)),
                ..
            }) if buyer.swept && buyer.neuron == s.neuron => {
                ("Settled", "Done", buyer.sweep_operation)
            }
            None if buyer.swept => ("Settled", "Done", buyer.sweep_operation),
            _ => ("Failed", "Unavailable", None),
        };
        Ok(Some(SettlementStatus {
            id,
            owner,
            neuron: buyer.neuron,
            status: status.into(),
            stage: step.into(),
            operation_id,
        }))
    })
}

fn blocked(id: u64) -> Option<(Key, Progress)> {
    root::read(|app| {
        let Some(snapshot) = app.settlements().snapshot(id)? else {
            return Ok(None);
        };
        let [node] = snapshot.nodes.as_slice() else {
            return Ok(None);
        };
        let Some(key) = node.operation_key else {
            return Ok(None);
        };
        let Progress::Bid(bid) = snapshot.input else {
            return Ok(None);
        };
        Ok((matches!(snapshot.status, Status::Running)
            && matches!(node.phase, Phase::Blocked(_))
            && node.uncertain
            && key.execution == id
            && app.swap().execution(id)? == Some(bid.owner))
        .then_some((key, node.data)))
    })
}

fn resolve(key: Key, before: Progress, after: Progress, now_ns: u64) -> Result<(), String> {
    // A late reply or concurrent receipt proof may have won during the await.
    if blocked(key.execution) != Some((key, before)) {
        return Err("settlement already advanced".into());
    }
    root::with(|app| {
        Ok(app
            .settlements()
            .resolve(key, Known::Ok(after), now_ns)?
            .map_err(|_| "settlement resolution unavailable".into()))
    })
}

fn debit(input: Progress) -> Option<(funds::Route, u64)> {
    match input {
        Progress::Allocation(a) => Some((funds::Route::Fund(a.owner), a.operation)),
        Progress::Sweep(s) => Some((funds::Route::Sweep(s.owner), s.operation)),
        _ => None,
    }
}

fn receipt(input: Progress, block: u64) -> Option<Progress> {
    match input {
        Progress::Allocation(allocation) => Some(Progress::Funded(Funded { allocation, block })),
        Progress::Sweep(sweep) => Some(Progress::Swept(Swept { sweep, block })),
        _ => None,
    }
}

// Called only after the funds reducer has accepted a verified ledger proof.
// An earlier proof remains readable by resume_settlement if Takt is still
// waiting for the original callback.
pub(crate) fn recovered(execution: u64, payment_id: u64, block: u64) {
    apply_proof(execution, payment_id, block, api::time())
}

fn apply_proof(execution: u64, payment_id: u64, block: u64, now_ns: u64) {
    let Some((key, input)) = blocked(execution) else {
        return;
    };
    let Some((kind, operation)) = debit(input) else {
        return;
    };
    if operation != payment_id {
        return;
    }
    let entry = root::read(|app| app.funds().get(operation));
    if entry.is_some_and(|e| {
        operations::owns(&e, execution, kind, operation) && e.payment.block == Some(block)
    }) && let Some(after) = receipt(input, block)
    {
        let _ = resolve(key, input, after, now_ns);
    }
}

#[cdk_rsx::update]
async fn resume_settlement(id: u64) -> Result<(), String> {
    crate::swap_role()?;
    resume(id).await
}

async fn resume(id: u64) -> Result<(), String> {
    let (key, input) = blocked(id).ok_or("settlement is not awaiting reconciliation")?;
    if let Progress::Stake(_) = input {
        // Queue one registration retry under the original Takt visit. Concurrent
        // callers cannot dispatch overlapping continuations of a blocked task.
        return root::with(|app| {
            Ok(app
                .settlements()
                .retry_execution(id, api::time())?
                .map_err(|_| "registration retry unavailable".into()))
        });
    }
    let (kind, operation) = debit(input).ok_or("no outstanding settlement payment")?;
    let entry = root::with(|app| {
        let Some(entry) = app.funds().get(operation)? else {
            return Ok(Err("missing settlement payment".into()));
        };
        if !operations::owns(&entry, id, kind, operation) {
            return Ok(Err("settlement payment mismatch".into()));
        }
        if entry.payment.block.is_some() {
            return Ok(Ok(entry));
        }
        app.funds().retry(app.audit(), operation, api::time())
    })?;
    let block = operations::pay(entry.clone())
        .await
        .ok_or("ledger call unresolved")?;
    // The original callback or a history proof may have settled this hold.
    let current = root::read(|app| app.funds().get(operation)).ok_or("missing retry payment")?;
    if !operations::owns(&current, id, kind, operation)
        || current.bytes != entry.bytes
        || current.payment.sender != entry.payment.sender
        || current.payment.ledger != entry.payment.ledger
        || current.deadline != entry.deadline
        || current.payment.block.is_some_and(|other| other != block)
    {
        return Err("settlement payment changed during retry".into());
    }
    let after = receipt(input, block).ok_or("invalid settlement stage")?;
    resolve(key, input, after, api::time())
}

#[cdk_rsx::dto]
pub struct SettlementRecovery {
    pub operation: u64,
    pub status: String,
    pub next_end: u64,
    pub block: Option<u64>,
}

// The caller may identify a reviewed visit. All payment and history
// evidence comes from this canister's journals and its configured ledgers.
#[cdk_rsx::update]
async fn recover_settlement(
    id: u64,
    operation: u64,
    created_at_time: u64,
) -> Result<SettlementRecovery, String> {
    use crate::history::exclusion::{self, Search};
    let cfg = crate::swap_role()?;
    let (key, input) = blocked(id).ok_or("settlement is not awaiting reconciliation")?;
    let (route, op) = debit(input).ok_or("no outstanding settlement payment")?;
    if op != operation {
        return Err("settlement operation changed".into());
    }
    let (entry, cursor) = root::read(|app| Ok((app.funds().get(op)?, app.funds().scan(op)?)));
    let entry = entry.ok_or("missing settlement payment")?;
    let p = &entry.payment;
    if !operations::owns(&entry, id, route, op)
        || !entry.valid_route(&cfg)
        || p.sender != cfg.swap
        || p.created_at_time != created_at_time
        || p.block.is_some()
        || entry.deadline != u64::MAX
        || entry.bytes != crate::ledger::encode(p)?
    {
        return Err("settlement payment changed, review again".into());
    }
    if api::time().saturating_sub(created_at_time) < funds::REPLAY_WINDOW_NS {
        return Err("settlement retry window is still open".into());
    }
    let search = exclusion::search(p, p.ledger == cfg.icp, cursor).await?;
    if blocked(id) != Some((key, input)) {
        return Err("settlement already advanced".into());
    }
    let now = api::time();
    let result = |status: &str, next_end, block| SettlementRecovery {
        operation: op,
        status: status.into(),
        next_end,
        block,
    };
    match search {
        Search::Found(block) => {
            funds::record_verified(&entry, block)?;
            resolve(
                key,
                input,
                receipt(input, block).ok_or("invalid settlement stage")?,
                now,
            )?;
            Ok(result("Receipt", 0, Some(block)))
        }
        Search::Checked(evidence) => {
            let next = evidence.next();
            let held = root::with(|app| {
                if app.funds().get(op)?.as_ref() != Some(&entry) || app.funds().scan(op)? != cursor
                {
                    return Ok(Err("settlement changed during ledger search".into()));
                }
                app.funds().commit(
                    app.audit(),
                    funds::Command::CheckSettlement {
                        id: op,
                        execution: id,
                        key: route,
                        cfg,
                        evidence,
                        now_ns: now,
                    },
                )
            })?;
            if next != 0 {
                return Ok(result("Scanning", next, None));
            }
            // No await separates the final check, renewed hold and send.
            // If this call is lost, the renewed bytes use normal recovery.
            let Some(block) = operations::pay(held.clone()).await else {
                return Ok(result("Held", 0, None));
            };
            funds::record_verified(&held, block)?;
            resolve(
                key,
                input,
                receipt(input, block).ok_or("invalid settlement stage")?,
                api::time(),
            )?;
            Ok(result("Renewed", 0, Some(block)))
        }
    }
}

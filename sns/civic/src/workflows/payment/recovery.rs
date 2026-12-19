use super::{
    Operations,
    memory::current::{Decision, Error, Progress, Receipt},
    rules,
};
use crate::{
    funds::{Entry, Flow},
    ledger::{self, Outcome, Payment},
    root,
};
use cdk_rsx::api;
use cdk_rsx_takt::{Key, Known, Phase, Snapshot, Status};

fn blocked(snapshot: &Snapshot<Progress, Error>, operation: u64) -> Option<(Key, Progress)> {
    if snapshot.input != Progress::Reserved(operation)
        || !matches!(snapshot.status, Status::Running)
    {
        return None;
    }
    let [node] = snapshot.nodes.as_slice() else {
        return None;
    };
    let key = node.operation_key?;
    (key.execution == snapshot.id && node.uncertain && matches!(node.phase, Phase::Blocked(_)))
        .then_some((key, node.data))
}

pub(super) fn retained(input: Progress, p: &Payment) -> Option<Progress> {
    match input {
        // Authorize has no external effect. Its successful result is the
        // original operation ID. Account can return only after both owners
        // commit, so its retained input must agree with the sealed receipt.
        Progress::Reserved(id) if id == p.id => Some(Progress::Ready(id)),
        Progress::Ready(id) if id == p.id => Receipt::recorded(p).map(Progress::Receipt),
        Progress::Receipt(r) if Receipt::recorded(p) == Some(r) => Some(Progress::Final(r)),
        _ => None,
    }
}

/// Reconstruct results from the journal first. Only an authenticated user
/// continuation may initiate a replay, and only for an unresolved Transfer.
fn advance(id: u64, verified: Option<(u64, u64)>) -> Result<Option<(Key, Entry)>, String> {
    root::with(|app| {
        let Some(entry) = app.funds().by_execution(id)? else {
            return Ok(Err("missing payment execution".into()));
        };
        let p = &entry.payment;
        if entry.flow != Flow::Payment(id)
            || p.sender != api::canister_self()
            || verified.is_some_and(|(op, block)| p.id != op || p.block != Some(block))
        {
            return Ok(Err("payment receipt mismatch".into()));
        }
        let engine = app.payments();
        let snapshot = engine.snapshot(id)?;
        let Some((key, input)) = snapshot.as_ref().and_then(|s| blocked(s, p.id)) else {
            return Ok(if Receipt::recorded(p).is_some() {
                Ok(None)
            } else {
                Err("payment is not blocked".into())
            });
        };
        let now = api::time();
        if matches!(input, Progress::Reserved(_) | Progress::Ready(_))
            && !Operations::new(app.services(), app.scope()).authorized(&entry)?
        {
            return Ok(Err(
                "payment no longer matches an outstanding obligation".into()
            ));
        }
        if let Some(output) = retained(input, p) {
            return Ok(engine
                .resolve(key, Known::Ok(output), now)?
                .map(|()| None)
                .map_err(|_| "payment resolution unavailable".into()));
        }
        if verified.is_some() || input != Progress::Ready(p.id) {
            return Ok(Err("no matching payment evidence".into()));
        }
        // The reducer checks the retry delay, immutable expiry, grant deadline
        // and pending state before recording the new attempt.
        Ok(app
            .funds()
            .retry(app.audit(), p.id, now)?
            .map(|e| Some((key, e))))
    })
}

/// The ledger-history adapter has verified this precise transaction and
/// persisted its block. If the task is still calling, the same receipt remains
/// available to a later continuation even if the original callback is lost.
pub(crate) fn recovered(execution: u64, payment_id: u64, block: u64) {
    // Also called for a receipt supplied through reconcile_payment.
    crate::history::exclusion::Prefix::forget(payment_id);
    let _ = advance(execution, Some((payment_id, block)));
}

#[cdk_rsx::update]
async fn resume_payment(id: u64) -> Result<(), String> {
    if !crate::valid_id(crate::caller()) {
        return Err("authentication required".into());
    }
    let Some((key, entry)) = advance(id, None)? else {
        return Ok(());
    };
    if !rules::may_send(&entry, api::time()) {
        return Err("retry expired, reconcile from ledger history".into());
    }
    let p = entry.payment;
    let Outcome::Paid(block) = ledger::transfer(p.ledger, entry.bytes.clone()).await else {
        return Err("payment remains held pending a matching receipt".into());
    };
    // A prior call or history lookup could have completed while this request
    // was in flight. Never resolve a newer visit with an older reply.
    root::with(|app| {
        let Some(current) = app.funds().get(p.id)? else {
            return Ok(Err("missing payment after retry".into()));
        };
        if current.flow != Flow::Payment(id)
            || current.key != entry.key
            || current.bytes != entry.bytes
            || current.payment.sender != p.sender
            || current.payment.ledger != p.ledger
            || current.deadline != entry.deadline
            || current.payment.failed
        {
            return Ok(Err("payment changed during retry".into()));
        }
        if let Some(existing) = current.payment.block {
            return Ok(if existing == block {
                Ok(())
            } else {
                Err("conflicting receipt".into())
            });
        }
        let receipt = Receipt {
            operation: p.id,
            decision: Decision::Paid(block),
        };
        Ok(app
            .payments()
            .resolve(key, Known::Ok(Progress::Receipt(receipt)), api::time())?
            .map_err(|_| "payment execution advanced during retry".into()))
    })
}

#[cdk_rsx::dto]
pub struct MergeRecovery {
    pub operation: u64,
    pub status: String,
    pub next_end: u64,
    pub block: Option<u64>,
}

#[cdk_rsx::dto]
pub struct WithdrawalRecovery {
    pub operation: u64,
    pub status: String,
    pub next_end: u64,
    pub block: Option<u64>,
}

#[derive(Clone, Copy)]
enum Target {
    Merge(u64),
    Withdrawal,
}

struct ResultRow {
    operation: u64,
    status: String,
    next_end: u64,
    block: Option<u64>,
}

// Compare the owner, operation, retained Takt visit and the precise bytes
// before and after the inter-canister reads. A race cannot release a new hold.
fn blocked_payment(
    target: Target,
    operation: u64,
    created_at_time: u64,
    owner: cdk_rsx::Principal,
) -> Result<(Key, Entry, Option<[u64; 3]>), String> {
    root::with(|app| {
        let Some(entry) = app.funds().get(operation)? else {
            return Ok(Err("missing payment for recovery".into()));
        };
        let Flow::Payment(execution) = entry.flow else {
            return Ok(Err("wrong recovery workflow".into()));
        };
        let p = &entry.payment;
        let owned = match target {
            Target::Merge(id) => {
                entry.key.merge_parts().is_some_and(|(seat, _)| seat == id)
                    && app.council().select(|d| {
                        crate::council::maturity::merge::held_by(d, id, owner, operation)
                    })?
            }
            Target::Withdrawal => {
                entry.key.is_exit() && app.council().owns_exit(entry.key, owner)?
            }
        };
        if !owned
            || !crate::valid_id(owner)
            || p.id != operation
            || p.created_at_time != created_at_time
            || p.sender != api::canister_self()
            || p.attempts == 0
            || p.failed
            || p.block.is_some()
            || !Operations::new(app.services(), app.scope()).authorized(&entry)?
        {
            return Ok(Err(
                "only the owner can recover this pending payment, review again".into(),
            ));
        }
        let snapshot = app.payments().snapshot(execution)?;
        let Some((key, Progress::Ready(op))) =
            snapshot.as_ref().and_then(|s| blocked(s, operation))
        else {
            return Ok(Err("payment transfer is not blocked".into()));
        };
        if op != operation
            || api::time().saturating_sub(created_at_time) < crate::funds::REPLAY_WINDOW_NS
        {
            return Ok(Err("payment retry window is still open".into()));
        }
        Ok(Ok((key, entry, app.funds().scan(operation)?)))
    })
}

#[cdk_rsx::update]
async fn recover_maturity_merge(
    id: u64,
    operation: u64,
    created_at_time: u64,
) -> Result<MergeRecovery, String> {
    let result = recover_expired(Target::Merge(id), operation, created_at_time).await?;
    Ok(MergeRecovery {
        operation: result.operation,
        status: result.status,
        next_end: result.next_end,
        block: result.block,
    })
}

#[cdk_rsx::update]
async fn recover_withdrawal(
    operation: u64,
    created_at_time: u64,
) -> Result<WithdrawalRecovery, String> {
    let result = recover_expired(Target::Withdrawal, operation, created_at_time).await?;
    Ok(WithdrawalRecovery {
        operation: result.operation,
        status: result.status,
        next_end: result.next_end,
        block: result.block,
    })
}

async fn recover_expired(
    target: Target,
    operation: u64,
    created_at_time: u64,
) -> Result<ResultRow, String> {
    use crate::{
        funds,
        history::exclusion::{self, Prefix, Search},
    };
    let cfg = crate::live()?;
    let owner = crate::caller();
    let review = || blocked_payment(target, operation, created_at_time, owner);
    let held = review()?;
    // A competing request can complete a page while even the issuer read
    // is in flight. Snapshot both cursors before the first await.
    let prefix = || Prefix::load(&held.1, held.2);
    let saved = prefix()?;
    // A mint has no source field. Authenticate the configured issuer even
    // when the eventual result is negative. Never renew a mint here.
    if matches!(target, Target::Merge(_)) {
        ledger::verify_minter(cfg.token, Some(cfg.governance)).await?;
    }
    let cursor = saved.as_ref().map(Prefix::cursor).transpose()?.or(held.2);
    let result = exclusion::search(&held.1.payment, false, cursor).await?;
    if review()? != held || prefix()? != saved {
        return Err("payment changed during ledger search".into());
    }
    let (key, entry, prior) = held;
    match result {
        Search::Found(block) => {
            funds::record_verified(&entry, block)?;
            recovered(key.execution, operation, block);
            Ok(ResultRow {
                operation,
                status: "Receipt".into(),
                block: Some(block),
                next_end: 0,
            })
        }
        Search::Checked(evidence) => {
            let evidence = match saved {
                Some(prefix) => prefix.join(evidence)?,
                None => evidence,
            };
            let next_end = evidence.next();
            if !evidence.complete() {
                use crate::audit::{FUNDS_EXIT_SLOTS, Record};
                let room = root::with(|app| {
                    app.audit()
                        .available(funds::Command::ID, FUNDS_EXIT_SLOTS + 1)
                });
                if !room {
                    Prefix::remember(entry, prior, evidence)?;
                    return Ok(ResultRow {
                        operation,
                        status: "Scanning".into(),
                        block: None,
                        next_end,
                    });
                }
            }
            let now = api::time();
            root::with(|app| {
                let command = match target {
                    Target::Merge(_) => funds::Command::CheckMerge {
                        id: operation,
                        execution: key.execution,
                        key: entry.key,
                        cfg,
                        evidence: evidence.clone(),
                        now_ns: now,
                    },
                    Target::Withdrawal => funds::Command::CheckWithdrawal {
                        id: operation,
                        execution: key.execution,
                        key: entry.key,
                        cfg,
                        evidence: evidence.clone(),
                        now_ns: now,
                    },
                };
                let sealed = match app.funds().commit(app.audit(), command)? {
                    Ok(saved) => saved,
                    Err(e) => return Ok(Err(e)),
                };
                if evidence.complete() {
                    // Consume both reserved outcomes and resolve this exact
                    // visit atomically. Account can replay these sealed rows.
                    match target {
                        Target::Merge(_) => app
                            .council()
                            .restore_unminted(
                                app.audit(),
                                &sealed,
                                evidence,
                                prior,
                                now / 1_000_000_000,
                            )?
                            .map(|_| ()),
                        Target::Withdrawal => app.council().settle_payment(
                            app.audit(),
                            &sealed.key,
                            &sealed.payment,
                            now / 1_000_000_000,
                        )?,
                    }
                    .expect("matching excluded payment");
                    let receipt =
                        Receipt::recorded(&sealed.payment).expect("excluded payment receipt");
                    app.payments()
                        .resolve(key, Known::Ok(Progress::Receipt(receipt)), now)?
                        .expect("resolve excluded payment");
                }
                Ok(Ok(()))
            })?;
            Prefix::forget(operation);
            Ok(ResultRow {
                operation,
                status: if next_end == 0 {
                    match target {
                        Target::Merge(_) => "Restored",
                        Target::Withdrawal => "Released",
                    }
                } else {
                    "Scanning"
                }
                .into(),
                block: None,
                next_end,
            })
        }
    }
}

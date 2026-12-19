//! Evidence-only recovery for exchange-originated sends. Only the pinned
//! replicated ledger, never a caller or a wall clock, supplies the evidence.
use crate::{
    Action, allowed, code, engine, evidence, runtime, saved,
    state::{Data, SECOND, Transfer},
    transport::Permit,
};
use cdk_rsx::{Principal, api};

pub(crate) const DELAY: u64 = (24 * 3600 + 300) * SECOND;
const MORE: u8 = 17;

#[cdk_rsx::dto]
pub struct RecoveryProgress {
    pub next: u64,
    pub tip: u64,
}

fn pending(t: &Transfer) -> bool {
    matches!(t.kind, 1 | 2) && matches!(t.status, 2 | 3) && matches!(t.attempts, 1 | 2)
}

// Keep the v1 owner layout. For an unresolved send, block is zero until
// the first complete negative page. From then on block is the next index
// and last_send is the frozen exclusive end. The log retains every actual
// send time. Only status 4 exposes a ledger block on a public receipt.
pub(crate) fn cursor(t: &Transfer) -> RecoveryProgress {
    if pending(t) && t.block > 0 {
        RecoveryProgress {
            next: t.block,
            tip: t.last_send,
        }
    } else {
        RecoveryProgress { next: 0, tip: 0 }
    }
}

#[cdk_rsx::query]
fn recovery_progress(key: u64) -> RecoveryProgress {
    cursor(
        &saved(api::msg_caller(), key)
            .map(|p| p.1)
            .unwrap_or_default(),
    )
}

fn closed(t: &Transfer, now: u64) -> bool {
    now > t.expires && now.saturating_sub(t.created) > DELAY
}

fn page(t: &Transfer, who: cdk_rsx::Principal, now: u64, next: u64, tip: u64) -> Action {
    Action {
        asset: t.asset,
        amount: t.amount,
        side: t.attempts,
        index: t.block,
        extra: tip,
        price: next.into(),
        target_amount: t.created.into(),
        target_price: t.fee,
        peer: t.destination,
        profile: t.codec,
        when: now,
        ..Action::new(who, if next == tip { 21 } else { 20 }, t.key)
    }
}

/// Compare the page with the original instruction at the commit boundary.
/// Fields use the established v1 action encoding. No external API takes
/// a cursor, log length, proof result or block range from the customer.
pub(crate) fn advance(d: &mut Data, a: &Action) -> Result<(), u8> {
    let i = d.transfer(a.who, a.key).ok_or(4u8)?;
    let t = d.transfers[i];
    if !pending(&t) || t.attempts != a.side || t.block != a.index {
        return Err(9);
    }
    if !closed(&t, a.when) {
        return Err(12);
    }
    if t.asset != a.asset
        || t.codec != a.profile
        || t.amount != a.amount
        || t.destination != a.peer
        || u128::from(t.created) != a.target_amount
        || t.fee != a.target_price
        || !d.configured(a.asset)
    {
        return Err(15);
    }
    let prior = cursor(&t);
    let next = u64::try_from(a.price).map_err(|_| 15u8)?;
    let tip = a.extra;
    if (prior.next > 0 && (prior.tip != tip || prior.next >= tip))
        || prior.next > tip
        || next != prior.next.saturating_add(evidence::PAGE).min(tip)
        || (next == tip) != (a.op == 21)
    {
        return Err(15);
    }
    if next < tip {
        d.transfers[i].block = next;
        d.transfers[i].last_send = tip;
    } else {
        engine::unwind(d, t)?;
        d.transfers[i].status = 7;
        d.transfers[i].block = 0;
        d.transfers[i].last_send = 0;
    }
    Ok(())
}

#[cdk_rsx::dto]
pub struct Overdue {
    pub owner: Principal,
    pub key: u64,
}

// At most eight logical sends are unresolved. Only disclose identifiers
// after the owner retry window and the entire history waiting period end.
#[cdk_rsx::query(guard=cdk_rsx::guards::controller)]
fn overdue_transfers() -> Vec<Overdue> {
    let now = api::time();
    runtime::inspect(|d| {
        d.transfers[..d.moves as usize]
            .iter()
            .filter(|t| pending(t) && closed(t, now))
            .map(|t| Overdue {
                owner: d.user(t.owner).who,
                key: t.key,
            })
            .collect()
    })
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn recover_overdue(owner: Principal, key: u64) -> u8 {
    scan_page(owner, key, Some(api::msg_caller())).await
}

#[cdk_rsx::update]
async fn recover_transfer(key: u64) -> u8 {
    scan_page(api::msg_caller(), key, None).await
}

// The controller can supply only an owner and key. The only possible
// effects are the same evidence decisions as on that owner's own request.
async fn scan_page(who: Principal, key: u64, operator: Option<Principal>) -> u8 {
    let authorized = || allowed(who) && operator.is_none_or(|p| api::is_controller(&p));
    if !authorized() {
        return 1;
    }
    let Some((peer, t)) = saved(who, key) else {
        return 4;
    };
    if matches!(t.status, 4 | 7) {
        return 0;
    }
    if !pending(&t) {
        return 13;
    }
    if !closed(&t, api::time()) {
        return 12;
    }
    if runtime::queued(who, key).is_some() {
        return 9;
    }
    let Some(_lane) = Permit::history() else {
        return 7;
    };
    let prior = cursor(&t);
    let limit = (prior.next != 0).then_some(prior.tip);

    // Every earlier exchange→ledger payment uses this ordered channel.
    // The pinned ledger applies the transfer before its first await. Thus
    // this replicated read after the last possible dispatch includes every
    // possible successful attempt, even if a callback never arrives.
    let scan = evidence::scan(peer, who, t, prior.next, limit).await;
    if !authorized() {
        return 1;
    }
    match scan {
        None => 15,
        Some(evidence::Scan::Found(block)) => runtime::settle(who, key, block),
        Some(evidence::Scan::Progress { next, tip }) => {
            let action = page(&t, who, api::time(), next, tip);
            let result = runtime::submit(&action);
            if result == 0 && next < tip {
                MORE
            } else {
                code(result)
            }
        }
    }
}

#[cfg(test)]
mod tests;

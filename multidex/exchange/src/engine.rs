//! Every evaluator is deterministic. Caller, time and authenticated external
//! results are supplied by private thunks and persisted by Rechain.
use crate::{Action, spot, state::*};
use cdk_rsx::Principal;

pub(crate) const REPLAY: u8 = 249;
const MAX: u128 = 10u128.pow(25);
// Every inbound payment retains a permanent ordinary row. A pool, trade
// or wallet hold can redistribute these claims but never create credit.
// Revisit before introducing any other source of funds or recycling deposits.
const _: () = assert!(MAX * ORDINARY_MOVES as u128 <= Data::CLAIM_LIMIT);
pub(crate) fn sized(n: u128) -> bool {
    n > 0 && n <= MAX
}
pub(crate) fn personal(who: Principal) -> bool {
    who != Principal::anonymous() && who != Principal::management_canister()
}
pub(crate) fn bound(d: &Data, id: u8, key: u64) -> Result<(), u8> {
    if spot::used(d, id, key) {
        Err(10)
    } else {
        Ok(())
    }
}
fn setup(d: &mut Data, a: &Action) -> Result<(), u8> {
    let s = a.asset as usize;
    if s >= ASSETS || !personal(a.peer) || !personal(a.minter) || a.peer == a.minter {
        return Err(2);
    }
    if d.configured(a.asset) {
        return Err(if (d.ledger[s], d.mint[s]) == (a.peer, a.minter) {
            REPLAY
        } else {
            10
        });
    }
    if d.ledger.contains(&a.peer) || d.seat(a.peer).is_some() || d.seat(a.minter).is_some() {
        return Err(10);
    }
    d.ledger[s] = a.peer;
    d.mint[s] = a.minter;
    Ok(())
}
pub(crate) fn eligible(d: &Data, a: &Action) -> bool {
    d.configured(a.asset) && d.mint[a.asset as usize] != a.who && !d.ledger.contains(&a.who)
}
fn prepare(d: &mut Data, a: &Action) -> Result<(), u8> {
    let kind = match a.op {
        3 => 1,
        4 => 2,
        9 | 16 => 3,
        _ => return Err(5),
    };
    let slot = a.asset as usize;
    if !eligible(d, a) {
        return Err(2);
    }
    let (fee, codec) = match a.profile {
        1 => (FEE_V1[slot], crate::ledger::CODEC_V1),
        _ => return Err(2),
    };
    if let Some(i) = d.transfer(a.who, a.key) {
        let t = &d.transfers[i];
        let same = (t.kind, t.asset, t.amount, t.expires) == (kind, a.asset, a.amount, a.extra)
            && (a.op != 9 || (t.status == 4 && t.block == a.index));
        return Err(if same { REPLAY } else { 10 });
    }
    // Even if one owner has accumulated the entire supply, the payout
    // ceiling must allow them to leave using one transaction per ledger.
    let max = if kind == 2 {
        MAX * ORDINARY_MOVES as u128
    } else {
        MAX
    };
    if !(1..=max).contains(&a.amount) {
        return Err(5);
    }
    if d.paused && matches!(a.op, 3 | 16) {
        return Err(3);
    }
    if a.op != 9 && !(30 * SECOND..=3600 * SECOND).contains(&a.extra.saturating_sub(a.when)) {
        return Err(12);
    }
    if a.op == 9 && d.consumed(a.asset, a.index) {
        return Err(15);
    }
    let n = d.moves as usize;
    // Reserve an exit for each owner on every ledger. Do not rely on one
    // ledger to cover the obligations of another.
    if kind != 2 && n >= ORDINARY_MOVES {
        return Err(7);
    }
    let id = match d.seat(a.who) {
        Some(id) => id,
        None if kind == 2 => return Err(4),
        None => {
            if d.count as usize == SEATS {
                return Err(7);
            }
            d.count += 1;
            let id = d.count;
            d.user_mut(id).who = a.who;
            id
        }
    };
    bound(d, id, a.key)?;
    // Reuse only the caller's own protected slot. A successful dispatch
    // retires the prior receipt in the private Rechain projection. Ordinary
    // rows never move, so outstanding deposit claims retain their place.
    let dest = if n >= ORDINARY_MOVES {
        let prior = (ORDINARY_MOVES..n).find(|&i| {
            let t = &d.transfers[i];
            (t.owner, t.asset) == (id, a.asset)
        });
        match prior {
            Some(i) if d.transfers[i].kind == 2 && matches!(d.transfers[i].status, 4..=7) => i,
            None if n < MOVES => n,
            _ => return Err(7),
        }
    } else {
        n
    };
    if kind == 2 {
        spot::sweep(d, a.when)?;
        let p = d.user_mut(id);
        let debit = a.amount.checked_add(fee).ok_or(5u8)?;
        p.free[slot] = p.free[slot].checked_sub(debit).ok_or(6u8)?;
        p.locked[slot] = p.locked[slot].checked_add(debit).ok_or(251u8)?;
    }
    let status = if a.op == 9 { 4 } else { 1 };
    if a.op == 9 {
        let p = d.user_mut(id);
        p.free[slot] = p.free[slot].checked_add(a.amount).ok_or(251u8)?;
    }
    d.transfers[dest] = Transfer {
        owner: id,
        asset: a.asset,
        kind,
        codec,
        fee,
        key: a.key,
        amount: a.amount,
        created: a.when,
        expires: a.extra,
        status,
        destination: if kind == 2 { a.who } else { a.peer },
        block: a.index,
        ..Default::default()
    };
    if dest == n {
        d.moves += 1;
    }
    Ok(())
}
pub(super) fn unwind(d: &mut Data, t: Transfer) -> Result<(), u8> {
    if t.kind == 2 {
        let p = d.user_mut(t.owner);
        let slot = t.asset as usize;
        let debit = t.amount.checked_add(t.fee).ok_or(251u8)?;
        p.locked[slot] = p.locked[slot].checked_sub(debit).ok_or(251u8)?;
        p.free[slot] = p.free[slot].checked_add(debit).ok_or(251u8)?;
    }
    Ok(())
}
fn progress(d: &mut Data, a: &Action) -> Result<(), u8> {
    let i = d.transfer(a.who, a.key).ok_or(4u8)?;
    let t = d.transfers[i];
    let slot = t.asset as usize;
    match a.op {
        5 => {
            if t.status == 4 {
                return Err(REPLAY);
            }
            if t.status == 2 {
                return Err(9);
            }
            if !matches!(t.status, 1..=3) || t.kind == 3 {
                return Err(13);
            }
            if d.paused && t.kind == 1 {
                return Err(3);
            }
            if a.when >= t.expires || a.when < t.created {
                return Err(12);
            }
            if t.attempts >= 2 {
                return Err(16);
            }
            // Count unresolved instructions across both directions. A retry
            // already owns its slot, even if a legacy cohort exceeds a cap.
            if t.status != 3 {
                let mut pending = 0;
                let mut on_asset = 0;
                let mut by_owner = 0;
                for other in &d.transfers[..d.moves as usize] {
                    if matches!(other.status, 2 | 3) {
                        pending += 1;
                        on_asset += usize::from(other.asset == t.asset);
                        by_owner += usize::from(other.owner == t.owner);
                    }
                }
                let pull_limit = MAX_PENDING - PAYOUT_LANES;
                if pending >= MAX_PENDING
                    || (t.kind == 1 && pending >= pull_limit)
                    || on_asset >= MAX_PENDING - 1
                    || by_owner >= MAX_PENDING - 2
                {
                    return Err(7);
                }
            }
            d.transfers[i].attempts += 1;
            d.transfers[i].status = 2;
            d.transfers[i].last_send = a.when;
        }
        6 => {
            if t.status == 4 {
                return Err(if t.block == a.index { REPLAY } else { 15 });
            }
            if !matches!(t.status, 2 | 3) || t.attempts == 0 || d.consumed(t.asset, a.index) {
                return Err(15);
            }
            let p = d.user_mut(t.owner);
            if t.kind == 1 {
                p.free[slot] = p.free[slot].checked_add(t.amount).ok_or(251u8)?;
            } else if t.kind == 2 {
                let debit = t.amount.checked_add(t.fee).ok_or(251u8)?;
                p.locked[slot] = p.locked[slot].checked_sub(debit).ok_or(251u8)?;
            } else {
                return Err(15);
            }
            d.transfers[i].status = 4;
            d.transfers[i].block = a.index;
        }
        7 | 8 => {
            // A late refusal cannot overwrite another attempt or a posted credit.
            if t.status != 2 || t.attempts != a.side {
                return Err(REPLAY);
            }
            // The private adapter marks only authenticated InsufficientFunds
            // on a payout. The lock decision remains attempt-specific.
            if t.kind == 2 && a.price == 1 {
                d.paused = true;
            }
            if a.op == 7 && t.attempts == 1 {
                unwind(d, t)?;
                d.transfers[i].status = 5;
            } else {
                d.transfers[i].status = 3
            }
        }
        15 => {
            if t.status == 6 {
                return Err(REPLAY);
            }
            if t.kind == 3 || t.status != 1 || t.attempts != 0 {
                return Err(9);
            }
            unwind(d, t)?;
            d.transfers[i].status = 6;
        }
        17 => {
            // Evidence was read against this exact prepared ticket before
            // awaiting the ledger. A concurrent claim can only be a replay.
            if t.kind != 3
                || t.asset != a.asset
                || t.amount != a.amount
                || t.created != a.extra
                || t.destination != a.peer
                || t.expires == 0
            {
                return Err(10);
            }
            if t.status == 4 {
                return Err(if t.block == a.index { REPLAY } else { 15 });
            }
            if t.status != 1 || d.consumed(t.asset, a.index) {
                return Err(15);
            }
            let p = d.user_mut(t.owner);
            p.free[slot] = p.free[slot].checked_add(t.amount).ok_or(251u8)?;
            d.transfers[i].status = 4;
            d.transfers[i].block = a.index;
        }
        _ => return Err(5),
    }
    Ok(())
}
// In-flight payouts may have debited the ledger without a local posting.
// A prepared payout has not left custody. An inbound transfer may hide a
// shortfall, so equality never authorizes resumption or a customer credit.
pub(crate) fn reserve_floor(d: &Data, asset: u8) -> Result<u128, u8> {
    let (liabilities, _, _) = crate::totals(d, asset as usize);
    d.transfers[..d.moves as usize]
        .iter()
        .filter(|t| t.asset == asset && t.kind == 2 && matches!(t.status, 2 | 3))
        .try_fold(liabilities, |remaining, t| {
            let gross = t.amount.checked_add(t.fee).ok_or(251u8)?;
            remaining.checked_sub(gross).ok_or(251u8)
        })
}

fn apply(d: &mut Data, a: &Action, pool_cash: u128) -> Result<(), u8> {
    let segregated = if a.asset == 0 { pool_cash } else { 0 };
    if a.op == 24 && a.who == Principal::management_canister() {
        return d.books_expire(a);
    }
    if !personal(a.who) {
        return Err(1);
    }
    if a.key == 0 && a.op > 2 && !matches!(a.op, 19 | 22 | 23 | 26) {
        return Err(5);
    }
    match a.op {
        1 => setup(d, a),
        2 => {
            if d.paused == (a.side != 0) {
                return Err(REPLAY);
            }
            d.paused = a.side != 0;
            Ok(())
        }
        3 | 4 | 9 | 16 => prepare(d, a),
        5..=8 | 15 | 17 => progress(d, a),
        19 => {
            if d.revision != a.index
                || !d.configured(a.asset)
                || d.ledger[a.asset as usize] != a.peer
            {
                return Err(9);
            }
            if a.amount
                >= reserve_floor(d, a.asset)?
                    .checked_add(segregated)
                    .ok_or(251u8)?
            {
                return Err(REPLAY);
            }
            d.paused = true;
            Ok(())
        }
        22 => {
            if !d.paused
                || d.revision != a.index
                || !d.configured(a.asset)
                || d.ledger[a.asset as usize] != a.peer
                || a.amount
                    < crate::totals(d, a.asset as usize)
                        .0
                        .checked_add(segregated)
                        .ok_or(251u8)?
                || d.transfers[..d.moves as usize].iter().any(|t| {
                    t.asset == a.asset
                        && (matches!(t.status, 2 | 3) || t.kind == 3 && t.status == 1)
                })
            {
                return Err(9);
            }
            // Only the recorded per-asset latch clears. Trading stays paused.
            Ok(())
        }
        20 | 21 => crate::recovery::advance(d, a),
        23 => {
            if d.seat(a.who) == Some(a.asset) {
                Ok(())
            } else {
                Err(4)
            }
        }
        26 => d.cancel_through(a),
        18 => {
            if d.transfer(a.who, a.key).is_some() || d.transfer(a.who, a.index).is_some() {
                return Err(10);
            }
            if !eligible(d, a)
                || !d.configured(0)
                || d.mint[0] == a.who
                || !d.configured(a.side)
                || d.mint[a.side as usize] == a.who
            {
                return Err(2);
            }
            spot::route::apply(d, a)
        }
        10..=14 => {
            if d.transfer(a.who, a.key).is_some() {
                return Err(10);
            }
            if a.op != 11 && (!eligible(d, a) || !d.configured(0) || d.mint[0] == a.who) {
                return Err(2);
            }
            spot::apply(d, a)
        }
        _ => Err(5),
    }
}
pub(crate) fn decide(d: &Data, a: &Action) -> Result<Box<Data>, u8> {
    project(d, a).map(|(next, _, _)| next)
}

type Projection = (
    Box<Data>,
    Option<crate::venue::memory::current::Direct>,
    Option<crate::venue::memory::current::Partial>,
);

/// A swap's receipt and its ledger of internal claims come from the same
/// deterministic plan. The venue installs both inside the recorded reducer.
pub(crate) fn project(d: &Data, a: &Action) -> Result<Projection, u8> {
    project_with_pools(d, a, 0)
}
pub(crate) fn project_with_pools(d: &Data, a: &Action, pool_cash: u128) -> Result<Projection, u8> {
    let mut next = Box::new(*d);
    let (direct, partial) = match a.op {
        27 => (Some(spot::route::direct::apply(&mut next, a)?), None),
        28 => (None, Some(spot::route::partial::apply(&mut next, a)?)),
        _ => {
            apply(&mut next, a, pool_cash)?;
            (None, None)
        }
    };
    next.revision = next.revision.checked_add(1).ok_or(7u8)?;
    #[cfg(test)]
    {
        // Check the optimized commit against the entire planned image,
        // including untouched receipts, on every successful native decision.
        let mut installed = Box::new(*d);
        installed.install(next.clone());
        assert!(installed == next, "partial write diverged for op {}", a.op);
    }
    Ok((next, direct, partial))
}

#[cfg(test)]
mod tests;

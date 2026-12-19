//! Move V2 handles in constant work. No scans, key changes or journal rebuild.
//! Direct V1 admission stays with the qualified V2 predecessor.
use super::{
    memory::{v2, v3},
    *,
};
use cdk_rsx_store::{Detached, Error, Result as StoreResult, Upgrade};
#[cfg(test)]
use memory::v1;
#[cfg(test)]
use std::collections::BTreeMap;

pub(crate) fn convert<'s>(
    up: &Upgrade<'s>,
    source: Detached<'s, v2::Memory>,
) -> StoreResult<Detached<'s, v3::Memory>> {
    up.convert(
        source,
        &v2::KEY,
        &v3::KEY,
        |_, old| retain(old),
        |_, (), ()| Ok(()),
    )
}

pub(super) fn retain(old: v2::Data) -> StoreResult<Data> {
    if old.count as usize > CAP
        || old.count as usize != old.rows.len()
        || old.controls.changes > EDITS
        || old.users.len() > USERS
        || old.owners.len() + old.vacant.len() != old.users.len()
        || old.requests.len() != old.rows.len()
        || old.filtered.len() != old.rows.len() * 2
        || old.rights.len() > MAX_RIGHTS
        || old.transfers > old.count
    {
        return Err(Error::WrongContract);
    }
    Ok(Data {
        controls: old.controls,
        count: old.count,
        rows: old.rows,
        users: old.users,
        vacant: old.vacant,
        owners: old.owners,
        stats: old.stats,
        requests: old.requests,
        filtered: old.filtered,
        receipts: old.receipts,
        rights: old.rights,
        free: old.free,
        escrow: old.escrow,
        earned: old.earned,
        transfers: old.transfers,
        exits: Default::default(),
        latest: Default::default(),
        shared_used: 0,
    })
}

// Regression oracle for strict V1 migrations. V3 cannot directly open V1.
#[cfg(test)]
pub(super) fn migrate(old: v1::Data) -> StoreResult<Data> {
    let mut d = Data::empty();
    if old.count as usize > v1::CAP || old.changes > 512 {
        return Err(Error::WrongContract);
    }
    let c = &mut d.controls;
    c.roles = old.roles;
    c.batches = old.batches;
    c.spends = old.spends;
    c.release = old.release;
    c.jobs[..v1::POOLS].copy_from_slice(&old.jobs);
    c.weights[..v1::POOLS].copy_from_slice(&old.weights);
    c.ledger = old.ledger;
    c.governance = old.governance;
    c.operator = old.operator;
    c.enabled = old.enabled;
    c.ready = old.ready;
    c.hash = old.hash;
    c.price = old.price;
    c.fee = old.fee;
    c.changes = old.changes;
    c.pools[..v1::POOLS].copy_from_slice(&old.pools);
    c.tokens[..v1::TOKENS].copy_from_slice(&old.tokens);
    let mut cash = BTreeMap::<Principal, i128>::new();
    // A non-ready issuance needs exactly one later matching disposition.
    // The slot is its immutable ticket minus one, bounded by the V1 count.
    let mut unmatched = [false; v1::CAP];
    for (i, &r) in old.rows[..old.count as usize].iter().enumerate() {
        if !valid(r.owner)
            || r.ticket != i as u64 + 1
            || r.req.id <= d.high(r.owner)
            || (i >= v1::GENERAL && !matches!(r.req.kind, RETURN | WITHDRAW))
        {
            return Err(Error::WrongContract);
        }
        unmatched[i] = r.req.kind == ISSUE && r.state != READY;
        let amount = i128::from(r.req.amount);
        let value = match (r.req.kind, r.state) {
            (STAGE, DONE) => amount - i128::from(r.req.fee),
            (PULL, DONE) => amount,
            (WITHDRAW, DONE | PENDING) | (ISSUE, READY | HELD | SPENT) => -amount,
            (STAGE | PULL, PENDING | REFUSED) | (WITHDRAW, REFUSED) | (ISSUE, RETURNED) => 0,
            (RETURN, DONE) | (CREATE, EXISTS | REFUSED | DONE | PENDING) => {
                let pass = d
                    .item(r.req.link)
                    .filter(|p| p.owner == r.owner && p.req.kind == ISSUE)
                    .ok_or(Error::WrongContract)?;
                // EXISTS and REFUSED creations leave the right available.
                // Only a return, pending activation or completed activation
                // can discharge the obligation, and only once.
                if matches!(r.state, DONE | PENDING)
                    && !std::mem::take(&mut unmatched[(pass.ticket - 1) as usize])
                {
                    return Err(Error::WrongContract);
                }
                if r.req.kind == RETURN && pass.state != RETURNED {
                    return Err(Error::WrongContract);
                }
                if r.req.kind == CREATE && matches!(r.state, DONE | PENDING) {
                    let pool = old
                        .pools
                        .get(usize::from(r.slot))
                        .ok_or(Error::WrongContract)?;
                    if pool.creation != r.ticket
                        || pool.id != r.pool
                        || pool.pair != pass.req.pair
                        || pool.creator != r.owner
                        || (r.state == PENDING && (pass.state != HELD || pool.phase != ACTIVATING))
                        || (r.state == DONE
                            && (pass.state != SPENT
                                || !matches!(pool.phase, ACTIVE | RETIRING | RETIRED)))
                    {
                        return Err(Error::WrongContract);
                    }
                }
                0
            }
            _ => return Err(Error::WrongContract),
        };
        *cash.entry(r.owner).or_default() += value;
        d.save_row(r, i >= v1::GENERAL);
    }
    if unmatched.contains(&true) {
        return Err(Error::WrongContract);
    }
    for (i, &u) in old.users.iter().enumerate() {
        if u.high == 0 {
            if u.free != 0 || u.owner != Principal::anonymous() {
                return Err(Error::WrongContract);
            }
        } else if !valid(u.owner)
            || d.account(u.owner).is_some()
            || u.high != d.high(u.owner)
            || cash.remove(&u.owner) != Some(i128::from(u.free))
        {
            return Err(Error::WrongContract);
        }
        d.save_user(i, u);
    }
    for owner in d.stats.keys().copied() {
        let s = d.summary(owner);
        if s.exits > 2
            || (s.funded || s.funding) != (d.account(owner).is_some())
            || u64::MAX - s.high < u64::from(s.rights) + u64::from(2 - s.exits)
        {
            return Err(Error::WrongContract);
        }
    }
    if cash.values().any(|&v| v != 0)
        || d.rights.len() > v1::MAX_RIGHTS
        || d.spends
            .iter()
            .any(|s| s.state == DONE && d.receipts.contains(&s.block))
    {
        return Err(Error::WrongContract);
    }
    Ok(d)
}

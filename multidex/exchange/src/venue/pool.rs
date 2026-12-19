//! One recorded decision moves cash between an existing seat and its own
//! segregated pool. No credit, order submission, ledger payment or scheduler
//! step is authorized by a pool operation.
use super::{Action, Mem, Principal, engine, reducer, retired, seal};
use crate::{
    history,
    state::{PROFILE, SEATS},
};
use cdk_rsx_store::reducer::{Commit, Local, Prepare};
use std::collections::BTreeMap;

pub(super) const CREATE: u8 = 37;
pub(super) const FUND: u8 = 38;
pub(super) const RETURN: u8 = 39;
pub(super) const CLOSE: u8 = 40;
const MAX_CLOSURES: u16 = 128;
const MAX_POOLS: u8 = 64;
const MIN: u128 = 10_000_000;
const LIMIT: u128 = crate::state::Data::CLAIM_LIMIT;

fn valid_name(name: &str) -> bool {
    name.len() <= 256
        && name.chars().count() <= 64
        && !name.starts_with(['=', '+', '-', '@'])
        && !name.chars().any(char::is_control)
}

// The V1 journal payload is frozen. Its unused peer field on CREATE carries
// an IC SHA-224 commitment to private display metadata, never an identity
// with authority. Retain the exact preimage with the immutable registry row.
fn commitment(name: &str, isolated: bool) -> Principal {
    let mut bytes = Vec::with_capacity(32 + name.len());
    bytes.extend_from_slice(b"multidex/pool-name/v1\0");
    bytes.push(u8::from(isolated));
    bytes.extend_from_slice(name.as_bytes());
    Principal::self_authenticating(bytes)
}
pub(super) fn creation(
    who: Principal,
    key: u64,
    name: &str,
    isolated: bool,
    now: u64,
) -> Result<Action, u8> {
    if !valid_name(name) || key == 0 {
        return Err(5);
    }
    Ok(Action {
        side: u8::from(isolated),
        peer: commitment(name, isolated),
        when: now,
        ..Action::new(who, CREATE, key)
    })
}
pub(super) fn name(row: &Mem::Pool) -> Option<&str> {
    std::str::from_utf8(row.name.get(..usize::from(row.name_len))?).ok()
}

// Supply the immutable name witness to the venue's pure Store reducer.
// Rechain retains its existing Chain::Action and record contract. Rebuilding
// a creation uses the preimage from the registry and rechecks its commitment.
pub(super) struct Input<'a> {
    pub action: Action,
    pub name: Option<&'a str>,
}
pub(super) struct Witness<'a, R>(pub R, pub Option<&'a str>);
impl<'a, R: Prepare<Input<'a>, Error = u8>> Prepare<Action> for Witness<'a, R> {
    type Plan = R::Plan;
    type Error = u8;
    fn prepare(&self, a: &Action) -> cdk_rsx_store::Result<Result<Self::Plan, u8>> {
        self.0.prepare(&Input {
            action: *a,
            name: self.1,
        })
    }
}
impl<'a, R: Commit<Input<'a>, Error = u8>> Commit<Action> for Witness<'a, R> {
    fn commit(&self, plan: Self::Plan, authority: &Local) -> cdk_rsx_store::Result<()> {
        self.0.commit(plan, authority)
    }
}
pub(super) fn with_name(d: &Mem::Data, input: &Input<'_>) -> Result<reducer::Plan, u8> {
    let a = &input.action;
    if let Some(name) = input.name {
        if a.op != CREATE {
            return Err(5);
        }
        return decide(d, a, Some(name)).map(reducer::Plan::Pool);
    }
    reducer::decide(d, a)
}

pub(super) fn occupied(d: &Mem::Data, owner: u8, key: u64) -> bool {
    d.replacements.contains_key(&(owner, key))
        || d.stage_replacements.contains_key(&(owner, key))
        || d.seals.contains_key(&(owner, key))
        || seal::occupied(d, owner, key)
}
pub(super) fn collision(d: &Mem::Data, a: &Action) -> Result<(), u8> {
    if !matches!(a.op,3|4|9|10|12..=14|16|18|27..=29|33..=36) || d.pool_keys.is_empty() {
        return Ok(());
    }
    if let Some(owner) = d.economy.seat(a.who)
        && (d.pool_keys.contains_key(&(owner, a.key))
            || (matches!(a.op, 18 | 28) && d.pool_keys.contains_key(&(owner, a.index))))
    {
        return Err(10);
    }
    Ok(())
}

// A missed reply gives no permission to resubmit or reverse a debit.
// Whichever update arrives first permanently claims this owner's key.
pub(super) struct Closure {
    owner: u8,
    key: u64,
    receipt: Mem::PoolMove,
}
pub(super) fn close(d: &Mem::Data, a: &Action) -> Result<Closure, u8> {
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.op != CLOSE
        || a.profile != PROFILE
        || a.key == 0
        || a.when == 0
        || a.asset != 0
        || a.side != 0
        || a.index != 0
        || a.extra != 0
        || a.amount != 0
        || a.price != 0
        || a.target_amount != 0
        || a.target_price != 0
        || a.peer != Principal::anonymous()
        || a.minter != Principal::anonymous()
    {
        return Err(5);
    }
    let owner = d.economy.seat(a.who).ok_or(8u8)?;
    if d.pool_keys.contains_key(&(owner, a.key)) {
        return Err(engine::REPLAY);
    }
    if occupied(d, owner, a.key) {
        return Err(10);
    }
    if d.pool_closures[usize::from(owner - 1)] >= MAX_CLOSURES {
        return Err(7);
    }
    Ok(Closure {
        owner,
        key: a.key,
        receipt: Mem::PoolMove {
            op: 4,
            pool_id: 0,
            amount: 0,
            wallet_after: 0,
            cash_after: 0,
            revision: d.economy.revision.checked_add(1).ok_or(7u8)?,
            when_ns: a.when,
        },
    })
}
pub(super) fn apply_close(d: &mut Mem::Data, record: Closure) {
    let Closure {
        owner,
        key,
        receipt,
    } = record;
    d.pool_closures[usize::from(owner - 1)] += 1;
    assert!(d.pool_keys.insert((owner, key), receipt).is_none());
    d.economy.revision = receipt.revision;
}

pub(super) struct Change {
    owner: u8,
    key: u64,
    receipt: Mem::PoolMove,
    created: Option<Box<Mem::Pool>>,
    total: u128,
    active: u16,
}
pub(super) fn decide(d: &Mem::Data, a: &Action, label: Option<&str>) -> Result<Change, u8> {
    let base = &d.economy;
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.profile != PROFILE
        || a.when == 0
        || a.key == 0
        || a.asset != 0
        || a.extra != 0
        || a.price != 0
        || a.target_price != 0
        || a.target_amount != 0
        || a.minter != Principal::anonymous()
    {
        return Err(5);
    }
    let create = a.op == CREATE;
    if create {
        let text = label.ok_or(5u8)?;
        if a.side > 1
            || a.index != 0
            || a.amount != 0
            || !valid_name(text)
            || commitment(text, a.side == 1) != a.peer
        {
            return Err(5);
        }
    } else if label.is_some()
        || !matches!(a.op, FUND | RETURN)
        || a.side != 0
        || a.peer != Principal::anonymous()
        || !(1..=LIMIT).contains(&a.amount)
    {
        return Err(5);
    }
    let owner = base.seat(a.who).ok_or(8u8)?;
    if let Some(r) = d.pool_keys.get(&(owner, a.key)) {
        if r.op == 4 {
            return Err(10);
        }
        let p = d.pools.get(&r.pool_id).ok_or(251u8)?;
        let same = r.op == a.op - CREATE + 1
            && r.amount == a.amount
            && if create {
                name(p) == label && p.name_commitment == a.peer && p.isolated == (a.side == 1)
            } else {
                r.pool_id == a.index
            };
        return Err(if same { engine::REPLAY } else { 10 });
    }
    if occupied(d, owner, a.key) {
        return Err(10);
    }
    if a.op != RETURN && base.paused {
        return Err(3);
    }
    let i = usize::from(owner - 1);
    let revision = base.revision.checked_add(1).ok_or(7u8)?;
    let free = base.user(owner).free[0];
    let mut active = d.funded_pools;
    let (pool_id, wallet_after, cash_after, total, created) = if let Some(text) = label {
        if d.pool_counts[i] >= MAX_POOLS {
            return Err(7);
        }
        let id = d.pool_head.checked_add(1).ok_or(7u8)?;
        let mut row = Box::new(Mem::Pool {
            owner,
            isolated: a.side == 1,
            name: [0; 256],
            name_len: text.len() as u16,
            name_commitment: a.peer,
            cash: 0,
            revision,
            created_key: a.key,
        });
        row.name[..text.len()].copy_from_slice(text.as_bytes());
        (id, free, 0, d.pool_cash, Some(row))
    } else {
        let pool = d
            .pools
            .get(&a.index)
            .filter(|p| p.owner == owner)
            .ok_or(8u8)?;
        let n = a.amount;
        if a.op == FUND {
            let after = free.checked_sub(n).ok_or(6u8)?;
            if n < MIN && after != 0 {
                return Err(5);
            }
            let cash = pool.cash.checked_add(n).ok_or(251u8)?;
            let total = d
                .pool_cash
                .checked_add(n)
                .filter(|&v| v <= LIMIT)
                .ok_or(251u8)?;
            if pool.cash == 0 {
                active = active.checked_add(1).ok_or(251u8)?;
            }
            (a.index, after, cash, total, None)
        } else {
            let cash = pool.cash.checked_sub(n).ok_or(6u8)?;
            let after = free.checked_add(n).ok_or(251u8)?;
            let total = d.pool_cash.checked_sub(n).ok_or(251u8)?;
            if cash == 0 {
                active = active.checked_sub(1).ok_or(251u8)?;
            }
            (a.index, after, cash, total, None)
        }
    };
    let receipt = Mem::PoolMove {
        op: a.op - CREATE + 1,
        pool_id,
        amount: a.amount,
        wallet_after,
        cash_after,
        revision,
        when_ns: a.when,
    };
    Ok(Change {
        owner,
        key: a.key,
        receipt,
        created,
        total,
        active,
    })
}
pub(super) fn apply(d: &mut Mem::Data, change: Change) {
    let Change {
        owner,
        key,
        receipt,
        created,
        total,
        active,
    } = change;
    let id = receipt.pool_id;
    if let Some(row) = created {
        let count = &mut d.pool_counts[usize::from(owner - 1)];
        *count += 1;
        d.pool_head = id;
        assert!(d.pool_ids.insert((owner, *count), id).is_none());
        assert!(d.pools.insert(id, *row).is_none());
    } else {
        let row = d.pools.get_mut(&id).expect("prepared pool");
        row.cash = receipt.cash_after;
        row.revision = receipt.revision;
    }
    d.economy.user_mut(owner).free[0] = receipt.wallet_after;
    d.pool_cash = total;
    d.funded_pools = active;
    assert!(d.pool_keys.insert((owner, key), receipt).is_none());
    d.economy.revision = receipt.revision;
}

// Keep one complete return per funded pool beyond the preexisting tail.
// Full returns consume exactly their own right. All other writers see an
// effective journal shorter by the current number of outstanding rights.
pub(super) fn admit(d: &Mem::Data, a: &Action, remaining: u64) -> bool {
    let active = u64::from(d.funded_pools);
    let Some(available) = remaining.checked_sub(active) else {
        return false;
    };
    let cash = d
        .pools
        .get(&a.index)
        .filter(|p| Some(p.owner) == d.economy.seat(a.who))
        .map(|p| p.cash);
    if a.op == RETURN && a.amount > 0 && cash == Some(a.amount) {
        return active > 0;
    }
    let first = a.op == FUND && cash == Some(0);
    available > history::RECOVERY_RESERVE + u64::from(first)
}

// Rebuild per-pool cash from immutable moves in revision order. Wallet holds
// and credits can change between records, so only check the local deltas
// possible at each receipt. This is not a replay of unrelated trades.
pub(super) fn consistent(d: &Mem::Data, retired: &retired::Index) -> Option<()> {
    let base = &d.economy;
    if d.pool_head > u64::from(MAX_POOLS) * SEATS as u64
        || d.pool_head as usize != d.pools.len()
        || d.pool_ids.len() != d.pools.len()
        || d.pool_keys.len() as u64 > base.revision
        || base.revision.checked_add(u64::from(d.funded_pools))? > history::MAX_RECORDS
        || base.count as usize > SEATS
    {
        return None;
    }
    let mut counts = [0u8; SEATS];
    let mut funded = 0u16;
    let mut total = 0u128;
    let mut per_seat = [0u128; SEATS];
    let mut last_create = 0;
    for id in 1..=d.pool_head {
        let p = d.pools.get(&id)?;
        if p.owner == 0
            || p.owner > base.count
            || p.created_key == 0
            || !valid_name(name(p)?)
            || p.name_commitment != commitment(name(p)?, p.isolated)
            || p.name[p.name_len as usize..].iter().any(|&b| b != 0)
        {
            return None;
        }
        let n = &mut counts[usize::from(p.owner - 1)];
        *n = n.checked_add(1)?;
        let creation = d.pool_keys.get(&(p.owner, p.created_key))?;
        if *n > MAX_POOLS
            || d.pool_ids.get(&(p.owner, *n)) != Some(&id)
            || creation.op != 1
            || creation.pool_id != id
            || creation.revision <= last_create
        {
            return None;
        }
        last_create = creation.revision;
        let owner_total = &mut per_seat[usize::from(p.owner - 1)];
        *owner_total = owner_total.checked_add(p.cash)?;
        total = total.checked_add(p.cash)?;
        funded += u16::from(p.cash != 0);
    }
    if counts != d.pool_counts || total != d.pool_cash || total > LIMIT || funded != d.funded_pools
    {
        return None;
    }
    for seat in 1..=base.count {
        let u = base.user(seat);
        if u.free[0]
            .checked_add(u.held[0])?
            .checked_add(u.locked[0])?
            .checked_add(per_seat[usize::from(seat - 1)])?
            > LIMIT
        {
            return None;
        }
    }
    let mut rows = BTreeMap::new();
    let mut closures = [0u16; SEATS];
    for (&(owner, key), r) in &d.pool_keys {
        if owner == 0
            || owner > base.count
            || key == 0
            || r.when_ns == 0
            || r.revision == 0
            || r.revision > base.revision
            || r.wallet_after.checked_add(r.cash_after)? > LIMIT
            || occupied(d, owner, key)
            || retired.get(base.user(owner).who, key).is_some()
            || rows.insert(r.revision, (key, r)).is_some()
        {
            return None;
        }
        if r.op == 4 {
            let count = &mut closures[usize::from(owner - 1)];
            *count = count.checked_add(1)?;
            if *count > MAX_CLOSURES
                || (r.pool_id, r.amount, r.cash_after, r.wallet_after) != (0, 0, 0, 0)
            {
                return None;
            }
        } else if d.pools.get(&r.pool_id)?.owner != owner {
            return None;
        }
    }
    if closures != d.pool_closures {
        return None;
    }
    let mut balances = BTreeMap::new();
    for (revision, (key, r)) in rows {
        if r.op == 4 {
            continue;
        }
        let p = d.pools.get(&r.pool_id)?;
        let cash = match r.op {
            1 if p.created_key == key && r.amount == 0 => 0,
            2 if r.amount > 0 && (r.amount >= MIN || r.wallet_after == 0) => balances
                .get(&r.pool_id)
                .copied()
                .map(|t: (u128, u64)| t.0)?
                .checked_add(r.amount)?,
            3 if r.amount > 0 && r.wallet_after >= r.amount => balances
                .get(&r.pool_id)
                .copied()
                .map(|t: (u128, u64)| t.0)?
                .checked_sub(r.amount)?,
            _ => return None,
        };
        if cash != r.cash_after {
            return None;
        }
        balances.insert(r.pool_id, (cash, revision));
    }
    for (id, p) in &d.pools {
        if balances.get(id) != Some(&(p.cash, p.revision)) {
            return None;
        }
    }
    Some(())
}

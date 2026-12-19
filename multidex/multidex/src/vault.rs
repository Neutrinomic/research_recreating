//! Open-play LP vault. Wallet and share reservations remain the holder's
//! property. A later SOL price dispatch reprices both legs before settlement.
//! The margin simulator has separate funding, so the LP book has no loans.
//! Insurance arrears reduce NAV. Spot and margin fees credit Market::vault.
mod pricing;
use crate::{
    Action,
    engine::{REPLAY, SECOND, UNIT, free, seat},
    venue::memory::v1::{Data, SEATS},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_engine_nyxus::NyxusData;
use pricing::{Pool, basket, ratio};

const DEPOSIT: u8 = 30;
const REDEEM: u8 = 31;
const CANCEL: u8 = 32;
const STAGED: u8 = 1;
const MINTED: u8 = 2;
const REDEEMED: u8 = 3;
const CANCELLED: u8 = 4;
const EXPIRED: u8 = 5;
const REJECTED: u8 = 6;
const TTL: u64 = 300 * SECOND;

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Request {
    id: u64,
    key: u64,
    created: u64,
    settled: u64,
    cash: u64,
    sol: u64,
    shares: u64,
    minimum: u64,
    kind: u8,
    status: u8,
    reason: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Account {
    shares: u64,
    last_key: u64,
    pending: [Request; 2],
    outcomes: [Request; 8],
}

impl Account {
    fn requests(&self) -> impl Iterator<Item = &Request> {
        self.pending
            .iter()
            .chain(&self.outcomes)
            .filter(|r| r.id != 0)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
pub(crate) struct State {
    pub(crate) sol: u64,
    pub(crate) treasury_sol: u64,
    supply: u64,
    cost_basis: u64,
    sequence: u64,
    accounts: [Account; SEATS],
}

#[cdk_rsx::dto]
pub struct LpState {
    pub cash: u64,
    pub sol: u64,
    pub supply: u64,
    pub nav: u64,
    pub cost_basis: u64,
    pub shares: u64,
    pub value: u64,
    pub held_shares: u64,
    pub max_shares: u64,
    pub next_key: u64,
    pub cash_multiplier: u64,
    pub sol_multiplier: u64,
    pub mark: u64,
    pub arrears: u64,
    pub requests: Vec<LpRequest>,
}

#[cdk_rsx::dto]
pub struct LpRequest {
    pub id: u64,
    pub key: u64,
    pub created: u64,
    pub settled: u64,
    pub cash: u64,
    pub sol: u64,
    pub shares: u64,
    pub minimum: u64,
    pub kind: u8,
    pub status: u8,
    pub reason: u8,
}

#[cdk_rsx::dto]
pub struct LpQuote {
    pub code: u8,
    pub cash: u64,
    pub sol: u64,
    pub shares: u64,
    pub value: u64,
}

pub(crate) fn value(d: &Data, id: u8) -> u64 {
    if id == 0 || id > d.markets[0].count || d.vault.supply == 0 {
        return 0;
    }
    let balance = d.vault.accounts[id as usize - 1].shares;
    Pool::from_state(d)
        .and_then(|p| ratio(balance, p.nav, p.supply))
        .unwrap_or(0)
}

fn view(d: &Data, who: Principal) -> LpState {
    let v = &d.vault;
    let id = seat(&d.markets[0], who).unwrap_or(0);
    let empty = Account::default();
    let owner = if id == 0 {
        &empty
    } else {
        &v.accounts[id as usize - 1]
    };
    let pool = Pool::from_state(d).ok();
    let held = owner.pending[1].shares;
    LpState {
        cash: d.markets[0].vault,
        sol: v.sol,
        supply: v.supply,
        nav: pool.map_or(0, |p| p.nav),
        cost_basis: v.cost_basis,
        shares: owner.shares,
        value: value(d, id),
        held_shares: held,
        max_shares: pool.filter(|p| p.nav > 0).map_or(0, |p| {
            p.liquidity(owner.shares.saturating_sub(held), 0, 0).0
        }),
        next_key: owner.last_key.checked_add(1).unwrap_or(0),
        cash_multiplier: pool.map_or(0, |p| p.multiplier(true, 0, 0)),
        sol_multiplier: pool.map_or(0, |p| p.multiplier(false, 0, 0)),
        mark: d.markets[0].mark,
        arrears: d.insurance.arrears,
        requests: owner
            .requests()
            .map(|r| LpRequest {
                id: r.id,
                key: r.key,
                created: r.created / SECOND,
                settled: r.settled / SECOND,
                cash: r.cash,
                sol: r.sol,
                shares: r.shares,
                minimum: r.minimum,
                kind: r.kind,
                status: r.status,
                reason: r.reason,
            })
            .collect(),
    }
}

// Price at a single immutable snapshot. The finalizer clears only this
// request's reservation immediately before calling the same checks again.
fn quote(d: &Data, id: u8, now: u64, r: &Request) -> Result<LpQuote, u8> {
    let m = &d.markets[0];
    let pool = Pool::from_state(d)?;
    let owner = &d.vault.accounts[id as usize - 1];
    let observed = crate::oracle::observed(d);
    let stale = observed != 0 && (now < observed || now - observed > 60 * SECOND);
    if m.mark == 0 || crate::oracle::pending(d) || (stale && (d.vault.sol != 0 || r.sol != 0)) {
        return Err(17);
    }
    if r.kind == 0 {
        if r.cash == 0 && r.sol == 0 {
            return Err(5);
        }
        let cash = free(m, id, 0);
        let sol = free(m, id, 1);
        if r.cash > cash || r.sol > sol {
            return Err(6);
        }
        // Never sell genesis shares against uncovered legacy obligations.
        if pool.supply == 0 && d.insurance.arrears > pool.cash {
            return Err(17);
        }
        let all = (r.cash > 0 && r.cash == cash) || (r.sol > 0 && r.sol == sol);
        let shares = pool.mint(r.cash, ratio(r.sol, m.mark, UNIT)?, all)?;
        if shares < r.minimum {
            return Err(5);
        }
        let value = basket(m.mark, r.cash, r.sol)?;
        // Validate every ledger addition before committing either leg.
        d.vault.cost_basis.checked_add(value).ok_or(5u8)?;
        pool.supply.checked_add(shares).ok_or(5u8)?;
        pool.cash.checked_add(r.cash).ok_or(5u8)?;
        d.vault.sol.checked_add(r.sol).ok_or(5u8)?;
        Ok(LpQuote {
            code: 0,
            cash: r.cash,
            sol: r.sol,
            shares,
            value,
        })
    } else {
        if r.shares == 0 || r.cash != 0 || r.sol != 0 {
            return Err(5);
        }
        let available = owner.shares.saturating_sub(owner.pending[1].shares);
        if r.shares > pool.liquidity(available, 0, 0).0 {
            return Err(6);
        }
        // The isolated lender never draws on this LP book. A future loan
        // integration must persist any new lock before enabling such a burn.
        if pool.lock_after_exit(available, 0, 0, r.shares) != 0 {
            return Err(17);
        }
        let cash = pool.payout(pool.cash, r.shares)?;
        let sol = pool.payout(d.vault.sol, r.shares)?;
        let value = basket(m.mark, cash, sol)?;
        if value == 0 || value < r.minimum {
            return Err(5);
        }
        let p = &m.players[id as usize - 1];
        p.cash.checked_add(cash).ok_or(5u8)?;
        p.sol.checked_add(sol).ok_or(5u8)?;
        Ok(LpQuote {
            code: 0,
            cash,
            sol,
            shares: r.shares,
            value,
        })
    }
}

fn release(d: &mut Data, i: usize, r: Request) {
    d.vault.accounts[i].pending[r.kind as usize] = Request::default();
    if r.kind == 0 {
        d.markets[0].players[i].lp_cash = 0;
        d.markets[0].players[i].lp_sol = 0;
    }
}

fn record(d: &mut Data, i: usize, r: Request, now: u64, status: u8, reason: u8) {
    let outcomes = &mut d.vault.accounts[i].outcomes;
    outcomes.rotate_right(1);
    outcomes[0] = Request {
        settled: now,
        status,
        reason,
        ..r
    };
}

fn cancel(d: &mut Data, i: usize, a: &Action) -> Result<(), u8> {
    let account = &d.vault.accounts[i];
    let r = account
        .requests()
        .find(|r| r.key == a.key)
        .copied()
        .ok_or(8u8)?;
    match r.status {
        STAGED => (),
        CANCELLED | EXPIRED => return Err(REPLAY),
        _ => return Err(13),
    }
    let elapsed = a.now.saturating_sub(r.created);
    let status = if elapsed >= TTL {
        EXPIRED
    } else {
        if elapsed < 3 * SECOND || crate::oracle::in_flight(d, r.created, a.now) {
            return Err(9);
        }
        CANCELLED
    };
    release(d, i, r);
    record(d, i, r, a.now, status, 0);
    Ok(())
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    let id = seat(&d.markets[0], a.who).ok_or(4u8)?;
    let i = id as usize - 1;
    if a.key == 0 {
        return Err(5);
    }
    let mut r = Request {
        key: a.key,
        created: a.now,
        minimum: a.extra,
        status: STAGED,
        ..Request::default()
    };
    match a.op {
        DEPOSIT => {
            r.cash = a.amount;
            r.sol = a.price;
        }
        REDEEM => {
            r.kind = 1;
            r.shares = a.amount;
        }
        CANCEL => return cancel(d, i, a),
        _ => return Err(5),
    }
    let account = &d.vault.accounts[i];
    // Key order protects against replay even after the eight receipts roll over.
    if account.last_key.checked_add(1) != Some(a.key) {
        let same = account.requests().any(|old| {
            old.key == a.key
                && old.kind == r.kind
                && old.minimum == r.minimum
                && if r.kind == 0 {
                    old.cash == r.cash && old.sol == r.sol
                } else {
                    old.shares == r.shares
                }
        });
        return Err(if same { REPLAY } else { 10 });
    }
    if r.minimum == 0 {
        return Err(5);
    }
    if account.pending[r.kind as usize].id != 0 {
        return Err(7);
    }
    quote(d, id, a.now, &r)?;
    r.id = d.vault.sequence.checked_add(1).ok_or(7u8)?;
    d.vault.sequence = r.id;
    d.vault.accounts[i].last_key = r.key;
    d.vault.accounts[i].pending[r.kind as usize] = r;
    if r.kind == 0 {
        d.markets[0].players[i].lp_cash = r.cash;
        d.markets[0].players[i].lp_sol = r.sol;
    }
    Ok(())
}

fn sweep(d: &mut Data) -> Result<(), u8> {
    crate::insurance::settle(d)?;
    let m = &mut d.markets[0];
    m.treasury = m.treasury.checked_add(m.vault).ok_or(5u8)?;
    d.vault.treasury_sol = d.vault.treasury_sol.checked_add(d.vault.sol).ok_or(5u8)?;
    m.vault = 0;
    d.vault.sol = 0;
    Ok(())
}

fn settle(d: &mut Data, i: usize, mut r: Request, now: u64) -> Result<(), u8> {
    let q = match quote(d, i as u8 + 1, now, &r) {
        Ok(q) => q,
        Err(reason) => {
            record(d, i, r, now, REJECTED, reason);
            return Ok(());
        }
    };
    if r.kind == 0 {
        if d.vault.supply == 0 {
            sweep(d)?;
        }
        d.markets[0].players[i].cash -= q.cash;
        d.markets[0].players[i].sol -= q.sol;
        d.markets[0].vault += q.cash;
        d.vault.sol += q.sol;
        d.vault.cost_basis += q.value;
        d.vault.supply += q.shares;
        d.vault.accounts[i].shares += q.shares;
        r.shares = q.shares;
        record(d, i, r, now, MINTED, 0);
    } else {
        let after = d.vault.supply - q.shares;
        d.vault.cost_basis = ratio(d.vault.cost_basis, after, d.vault.supply)?;
        d.vault.supply = after;
        d.vault.accounts[i].shares -= q.shares;
        d.markets[0].vault -= q.cash;
        d.vault.sol -= q.sol;
        d.markets[0].players[i].cash += q.cash;
        d.markets[0].players[i].sol += q.sol;
        if after == 0 {
            sweep(d)?;
        }
        r.cash = q.cash;
        r.sol = q.sol;
        record(d, i, r, now, REDEEMED, 0);
    }
    Ok(())
}

pub(crate) fn on_tick(d: &mut Data, dispatch: u64) -> Result<(), u8> {
    let now = d.markets[0].last_tick_ns;
    let mut pending = Vec::new();
    for (i, owner) in d.vault.accounts.iter().enumerate() {
        for r in owner.pending {
            if r.status == STAGED {
                pending.push((i, r));
            }
        }
    }
    pending.sort_unstable_by_key(|(_, r)| r.id);
    for (i, r) in pending {
        if now.saturating_sub(r.created) >= TTL {
            release(d, i, r);
            record(d, i, r, now, EXPIRED, 0);
        } else if dispatch > r.created && dispatch <= now && !crate::oracle::pending(d) {
            release(d, i, r);
            settle(d, i, r, now)?;
        }
    }
    Ok(())
}

#[cdk_rsx::query]
fn lp_state() -> LpState {
    let who = api::msg_caller();
    crate::runtime::inspect(|d| view(d, who))
}

#[cdk_rsx::query]
fn quote_lp(cash: u64, sol: u64, shares: u64) -> LpQuote {
    let who = api::msg_caller();
    let now = api::time();
    let r = Request {
        cash,
        sol,
        shares,
        kind: u8::from(shares != 0),
        ..Request::default()
    };
    crate::runtime::inspect(|d| {
        seat(&d.markets[0], who)
            .ok_or(4u8)
            .and_then(|id| quote(d, id, now, &r))
            .unwrap_or_else(|code| LpQuote {
                code,
                cash: 0,
                sol: 0,
                shares: 0,
                value: 0,
            })
    })
}

#[cdk_rsx::update]
fn deposit_lp(cash: u64, sol: u64, min_lp: u64, key: u64) -> u8 {
    crate::extended_request(DEPOSIT, 0, 0, key, 0, cash, sol, min_lp)
}

#[cdk_rsx::update]
fn withdraw_lp(shares: u64, min_value: u64, key: u64) -> u8 {
    crate::extended_request(REDEEM, 0, 0, key, 0, shares, 0, min_value)
}

#[cdk_rsx::update]
fn cancel_lp(key: u64) -> u8 {
    crate::request(CANCEL, 0, 0, key, 0, 0, 0)
}

#[cfg(test)]
mod tests;

//! Local simulator of the verified deposit journey in §§3.2–3.3.
//!
//! The attester assigns an opaque, synthetic identity. No email, real payment
//! address or ledger block enters this service. A single recorded transition
//! replaces the simulated Bridge's two distributed writes. Reservations and
//! claim receipts share the wallet's rollback boundary. This owner is scoped
//! to open play generation zero. There is deliberately no wipe or counter reuse.

use crate::{
    Action,
    engine::{REPLAY, SECOND, UNIT, credit, register, seat},
    venue::memory::v1::{Data, Market, SEATS},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_engine_nyxus::NyxusData;

const REQUEST: u8 = 70;
pub(crate) const ATTEST: u8 = 71;
const SIMULATE: u8 = 72;
const CONFIRM: u8 = 73;
const CLAIM: u8 = 74;
const CANCEL: u8 = 75;
const WITHDRAW_ASSET: u8 = 76;
const ASSETS: u8 = 5; // ICPUSD, SOL, ICP, ETH, BTC
const EXTRAS: usize = ASSETS as usize - 2;
const ATTEMPTS: usize = 4;
const TICKETS: usize = SEATS * ATTEMPTS;
const RECEIPTS: usize = 8;
const LIMIT: u64 = 100_000 * UNIT;
const BASE_LIMIT: u64 = 10_000 * UNIT;
const CONSENT_PERIOD: u64 = 600 * SECOND;
const MARK_LIFETIME: u64 = 300 * SECOND;

// The ticket is its permanent one-based slot. Retain even expired and
// cancelled requests so an old acknowledgement cannot authorize a new one.
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
struct Consent {
    owner: Principal,
    cancelled: bool,
    key: u64,
    expires_ns: u64,
    identity: u64,
}

impl Default for Consent {
    fn default() -> Self {
        Self {
            owner: Principal::anonymous(),
            cancelled: false,
            key: 0,
            expires_ns: 0,
            identity: 0,
        }
    }
}

// One slot covers the complete lifecycle. Saturating the admission budget
// cannot prevent someone from confirming or claiming an existing deposit.
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Receipt {
    asset: u8,
    amount: u64,
    cost: u64,
    admit_key: u64,
    confirm_key: u64,
    claim_key: u64,
    admitted_ns: u64,
    wallet_after: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Withdrawal {
    asset: u8,
    amount: u64,
    wallet_after: u64,
}

// Each user's withdrawal sequence has its own recent receipt window.
// Eviction never makes a previously used key eligible again.
#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Journal {
    high: u64,
    recent: [Withdrawal; RECEIPTS],
    flow: [i64; EXTRAS],
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub(crate) struct State {
    consents: [Consent; TICKETS],
    // Each seat has a private, bounded budget.
    receipts: [[Receipt; RECEIPTS]; SEATS],
    journals: [Journal; SEATS],
}

impl Default for State {
    fn default() -> Self {
        Self {
            consents: [Consent::default(); TICKETS],
            receipts: [[Receipt::default(); RECEIPTS]; SEATS],
            journals: [Journal::default(); SEATS],
        }
    }
}

impl State {
    fn latest(&self, who: Principal) -> Option<(usize, &Consent)> {
        self.consents
            .iter()
            .enumerate()
            .rev()
            .find(|(_, c)| c.key != 0 && c.owner == who)
    }

    fn ticket(&self, id: u64) -> Option<usize> {
        let i = usize::try_from(id.checked_sub(1)?).ok()?;
        (self.consents.get(i)?.key != 0).then_some(i)
    }

    fn consent(&mut self, a: &Action) -> Result<(), u8> {
        if let Some((_, prev)) = self.latest(a.who) {
            if prev.identity != 0 || (!prev.cancelled && a.now < prev.expires_ns) {
                return Err(13);
            }
        }
        if self.consents.iter().filter(|c| c.owner == a.who).count() >= ATTEMPTS {
            return Err(7);
        }
        let row = self.consents.iter_mut().find(|c| c.key == 0).ok_or(7u8)?;
        *row = Consent {
            owner: a.who,
            key: a.key,
            expires_ns: a.now.checked_add(CONSENT_PERIOD).ok_or(5u8)?,
            ..Consent::default()
        };
        Ok(())
    }

    fn attest(&mut self, a: &Action) -> Result<(), u8> {
        if a.amount == 0 {
            return Err(5);
        }
        let i = self.ticket(a.key).ok_or(14u8)?;
        let c = self.consents[i];
        if c.identity != 0 {
            return Err(if c.identity == a.amount { REPLAY } else { 10 });
        }
        if c.cancelled
            || a.now >= c.expires_ns
            || self.consents.iter().any(|v| v.identity == a.amount)
        {
            return Err(14);
        }
        self.consents[i].identity = a.amount;
        Ok(())
    }

    fn cancel(&mut self, a: &Action) -> Result<(), u8> {
        let i = self.ticket(a.key).ok_or(14u8)?;
        let c = &mut self.consents[i];
        if c.owner != a.who || c.identity != 0 {
            return Err(14);
        }
        if c.cancelled {
            return Err(REPLAY);
        }
        c.cancelled = true;
        Ok(())
    }

    // Authorization and lookup precede all checks that can change after the
    // first success (mark, available capacity, newer confirmations, balance).
    fn fresh_key(&self, market: &Market, a: &Action) -> Result<(), u8> {
        if self
            .consents
            .iter()
            .any(|c| c.owner == a.who && c.key == a.key)
        {
            return Err(if a.op == REQUEST { REPLAY } else { 10 });
        }
        if let Some(id) = seat(market, a.who) {
            for r in &self.receipts[id as usize - 1] {
                if r.admit_key == a.key {
                    return Err(
                        if a.op == SIMULATE && a.side == r.asset && a.amount == r.amount {
                            REPLAY
                        } else {
                            10
                        },
                    );
                }
                if r.confirm_key == a.key {
                    return Err(if a.op == CONFIRM { REPLAY } else { 10 });
                }
                if r.claim_key == a.key {
                    return Err(if a.op == CLAIM && a.side == r.asset {
                        REPLAY
                    } else {
                        10
                    });
                }
            }
        }
        Ok(())
    }

    fn simulate(
        &mut self,
        m: &mut Market,
        a: &Action,
        quote: Option<(u64, u64)>,
    ) -> Result<(), u8> {
        if a.amount == 0 || a.side >= ASSETS {
            return Err(5);
        }
        let cost = if a.side == 0 {
            a.amount
        } else {
            // Reserve at the admission mark, even if a later claim sees a
            // different mark or pricing is unavailable at settlement.
            let (mark, observed) = quote.ok_or(17u8)?;
            if mark == 0
                || observed == 0
                || a.now
                    .checked_sub(observed)
                    .is_none_or(|age| age > MARK_LIFETIME)
            {
                return Err(17);
            }
            let product = u128::from(a.amount) * u128::from(mark);
            u64::try_from(product.div_ceil(u128::from(UNIT))).map_err(|_| 12u8)?
        };
        let id = register(m, a.who)? as usize - 1;
        let p = &mut m.players[id];
        if a.side >= 2 {
            // Admitted rows include pending and already claimed balances.
            // The token ceiling, like allowance, never resets on withdrawal.
            let admitted: u64 = self.receipts[id]
                .iter()
                .filter(|r| r.asset == a.side)
                .map(|r| r.amount)
                .sum();
            if admitted
                .checked_add(a.amount)
                .is_none_or(|n| n > BASE_LIMIT)
            {
                return Err(12);
            }
        }
        let r = self.receipts[id]
            .iter_mut()
            .find(|r| r.admit_key == 0)
            .ok_or(7u8)?;
        let reserved = p.pending_cost.checked_add(cost).ok_or(12u8)?;
        if p.used.checked_add(reserved).is_none_or(|sum| sum > LIMIT) {
            return Err(12);
        }
        if a.side == 1 {
            let pending = p.pending_sol.checked_add(a.amount).ok_or(12u8)?;
            if p.deposited_sol
                .checked_add(pending)
                .is_none_or(|sum| sum > BASE_LIMIT)
            {
                return Err(12);
            }
            p.pending_sol = pending;
        }
        p.pending_cost = reserved;
        *r = Receipt {
            asset: a.side,
            amount: a.amount,
            cost,
            admit_key: a.key,
            admitted_ns: a.now,
            ..Receipt::default()
        };
        Ok(())
    }

    fn confirm(&mut self, m: &Market, a: &Action) -> Result<(), u8> {
        let id = seat(m, a.who).ok_or(13u8)?;
        let mut changed = false;
        for r in &mut self.receipts[id as usize - 1] {
            if r.admit_key != 0 && r.confirm_key == 0 {
                r.confirm_key = a.key;
                changed = true;
            }
        }
        if changed { Ok(()) } else { Err(13) }
    }

    fn claim(d: &mut Data, a: &Action) -> Result<(), u8> {
        if a.side >= ASSETS {
            return Err(5);
        }
        let m = &mut d.markets[0];
        let id = seat(m, a.who).ok_or(13u8)?;
        let i = id as usize - 1;
        let rows = &d.funding.receipts[i];
        let eligible = |r: &Receipt| r.asset == a.side && r.confirm_key != 0 && r.claim_key == 0;
        let mut delta = 0u64;
        let mut cost = 0u64;
        for r in rows.iter().filter(|r| eligible(r)) {
            delta = delta.checked_add(r.amount).ok_or(251u8)?;
            cost = cost.checked_add(r.cost).ok_or(251u8)?;
        }
        if delta == 0 {
            return Err(13);
        }
        // Only this batch leaves reserved state. A subsequent pending batch,
        // even of the same asset, never contributes to this claim.
        let p = &mut m.players[id as usize - 1];
        p.pending_cost = p.pending_cost.checked_sub(cost).ok_or(251u8)?;
        if a.side == 1 {
            p.pending_sol = p.pending_sol.checked_sub(delta).ok_or(251u8)?;
        }
        if a.side <= 1 {
            credit(m, id, a.side, delta, cost)?;
        } else {
            let used = p.used.checked_add(cost).ok_or(251u8)?;
            if used.checked_add(p.pending_cost).is_none_or(|n| n > LIMIT) {
                return Err(251);
            }
            p.used = used;
            let flow = &mut d.funding.journals[i].flow[a.side as usize - 2];
            *flow = flow.checked_add_unsigned(delta).ok_or(251u8)?;
            let wallet = crate::swap::wallet(d, id, a.side);
            *wallet = wallet.checked_add(delta).ok_or(251u8)?;
        }
        let wallet_after = *crate::swap::wallet(d, id, a.side);
        for r in d.funding.receipts[i].iter_mut().filter(|r| eligible(r)) {
            r.claim_key = a.key;
            r.wallet_after = wallet_after;
        }
        Ok(())
    }
}

pub(crate) fn benchmark(d: &Data, id: u8) -> i64 {
    // At most 16 seats with 10,000 units of each extra asset plus finite
    // dealer inventories, valued at <=100,000. The sum fits signed E8.
    let flow = d.funding.journals[id as usize - 1].flow;
    let net: i128 = (2..ASSETS)
        .map(|asset| {
            i128::from(flow[asset as usize - 2]) * i128::from(crate::swap::mark(d, asset))
                / i128::from(UNIT)
        })
        .sum();
    i64::try_from(net).expect("bounded play capital")
}

fn withdraw(d: &mut Data, a: &Action) -> Result<(), u8> {
    let m = &d.markets[0];
    let id = seat(m, a.who).ok_or(4u8)?;
    let i = id as usize - 1;
    if m.players[i].used == 0 {
        return Err(4);
    }
    let journal = &d.funding.journals[i];
    let slot = (a.key % RECEIPTS as u64) as usize;
    if a.key <= journal.high {
        if journal.high - a.key >= RECEIPTS as u64 {
            return Err(13);
        }
        let old = journal.recent[slot];
        return Err(if (old.asset, old.amount) == (a.side, a.amount) {
            REPLAY
        } else {
            10
        });
    }
    if a.key != journal.high + 1
        || a.key == u64::MAX
        || a.amount == 0
        || !(2..ASSETS).contains(&a.side)
    {
        return Err(5);
    }
    // Additional assets held by a pending swap are already outside the
    // available wallet. No price, attestation or external delivery is needed.
    let wallet = crate::swap::wallet(d, id, a.side);
    *wallet = wallet.checked_sub(a.amount).ok_or(6u8)?;
    let receipt = Withdrawal {
        asset: a.side,
        amount: a.amount,
        wallet_after: *wallet,
    };
    let journal = &mut d.funding.journals[i];
    let flow = &mut journal.flow[a.side as usize - 2];
    *flow = flow.checked_sub_unsigned(a.amount).ok_or(251u8)?;
    journal.high = a.key;
    journal.recent[slot] = receipt;
    Ok(())
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    if a.who == Principal::anonymous() {
        return Err(1);
    }
    if a.key == 0 {
        return Err(5);
    }
    if a.op == WITHDRAW_ASSET {
        return withdraw(d, a);
    }
    // Measure freshness from observation. Reporting latency cannot extend a
    // quote's lifetime. Pending jumps block SOL admission, never earlier claims.
    let quote = match a.side {
        1 if !crate::oracle::pending(d) => Some((d.markets[0].mark, crate::oracle::observed(d))),
        2..ASSETS => Some((
            crate::swap::mark(d, a.side),
            crate::swap::observed(d, a.side),
        )),
        _ => None,
    };
    let f = &mut d.funding;
    let m = &mut d.markets[0];
    match a.op {
        ATTEST => return f.attest(a),
        CANCEL => return f.cancel(a),
        _ => f.fresh_key(m, a)?,
    }
    if a.op == REQUEST {
        return f.consent(a);
    }
    if !f.latest(a.who).is_some_and(|(_, c)| c.identity != 0) {
        return Err(14);
    }
    match a.op {
        SIMULATE => f.simulate(m, a, quote),
        CONFIRM => f.confirm(m, a),
        CLAIM => State::claim(d, a),
        _ => Err(5),
    }
}

#[cdk_rsx::dto]
pub struct DepositAsset {
    pub asset: u8,
    pub pending: u64,
    pub claimable: u64,
    pub claimed: u64,
}

#[cdk_rsx::dto]
pub struct FundingReceipt {
    pub asset: u8,
    pub amount: u64,
    pub cost: u64,
    pub admit_key: u64,
    pub confirm_key: u64,
    pub claim_key: u64,
    pub admitted: u64,
    pub wallet_after: u64,
}

#[cdk_rsx::dto]
pub struct FundingClaim {
    pub asset: u8,
    pub key: u64,
    pub acknowledged: u64,
    pub credited: u64,
    pub wallet_after: u64,
}

#[cdk_rsx::dto]
pub struct FundingWithdrawal {
    pub asset: u8,
    pub key: u64,
    pub amount: u64,
    pub wallet_after: u64,
}

#[cdk_rsx::dto]
pub struct FundingStatus {
    pub ticket: u64,
    pub consent_key: u64,
    pub expires: u64,
    pub cancelled: bool,
    pub verified: bool,
    pub registered: bool,
    /// Cumulative charged allowance, including pending and claimable units.
    pub used: u64,
    pub reserved: u64,
    pub allowance: u64,
    pub assets: Vec<DepositAsset>,
    pub receipts: Vec<FundingReceipt>,
    pub claims: Vec<FundingClaim>,
    pub next_withdrawal: u64,
    pub withdrawals: Vec<FundingWithdrawal>,
}

fn status(d: &Data, who: Principal) -> FundingStatus {
    let m = &d.markets[0];
    let consent = d.funding.latest(who);
    let id = seat(m, who).map(|id| id as usize - 1);
    let mut assets: Vec<_> = (0..ASSETS)
        .map(|asset| DepositAsset {
            asset,
            pending: 0,
            claimable: 0,
            claimed: 0,
        })
        .collect();
    let mut receipts = Vec::new();
    let mut claims: Vec<FundingClaim> = Vec::new();
    let mut withdrawals = Vec::new();
    let mut next_withdrawal = 1;
    if let Some(i) = id {
        let journal = &d.funding.journals[i];
        next_withdrawal = journal.high + 1;
        for key in journal.high.saturating_sub(RECEIPTS as u64) + 1..=journal.high {
            let r = journal.recent[(key % RECEIPTS as u64) as usize];
            withdrawals.push(FundingWithdrawal {
                asset: r.asset,
                key,
                amount: r.amount,
                wallet_after: r.wallet_after,
            });
        }
        for r in d.funding.receipts[i].iter().filter(|r| r.admit_key != 0) {
            let balance = &mut assets[r.asset as usize];
            if r.claim_key != 0 {
                // Confirm sweeps the pending prefix and claim sweeps one
                // asset's confirmed prefix. The admission order is therefore
                // also claim order within each asset. Group by command key
                // so a batch of several deposits yields a single credit.
                balance.claimed += r.amount;
                if let Some(claim) = claims.iter_mut().find(|c| c.key == r.claim_key) {
                    claim.credited += r.amount;
                    claim.acknowledged = balance.claimed;
                } else {
                    claims.push(FundingClaim {
                        asset: r.asset,
                        key: r.claim_key,
                        acknowledged: balance.claimed,
                        credited: r.amount,
                        wallet_after: r.wallet_after,
                    });
                }
            } else if r.confirm_key != 0 {
                balance.claimable += r.amount;
            } else {
                balance.pending += r.amount;
            }
            receipts.push(FundingReceipt {
                asset: r.asset,
                amount: r.amount,
                cost: r.cost,
                admit_key: r.admit_key,
                confirm_key: r.confirm_key,
                claim_key: r.claim_key,
                admitted: r.admitted_ns / SECOND,
                wallet_after: r.wallet_after,
            });
        }
    }
    let spent = id.map_or(0, |i| m.players[i].used);
    let reserved = id.map_or(0, |i| m.players[i].pending_cost);
    let used = spent + reserved;
    FundingStatus {
        ticket: consent.map_or(0, |(i, _)| i as u64 + 1),
        consent_key: consent.map_or(0, |(_, c)| c.key),
        expires: consent.map_or(0, |(_, c)| c.expires_ns / SECOND),
        cancelled: consent.is_some_and(|(_, c)| c.cancelled),
        verified: consent.is_some_and(|(_, c)| c.identity != 0),
        registered: spent != 0,
        used,
        reserved,
        allowance: LIMIT - used,
        assets,
        receipts,
        claims,
        next_withdrawal,
        withdrawals,
    }
}

#[cdk_rsx::update]
fn request_verification(key: u64) -> u8 {
    crate::request(REQUEST, 0, 0, key, 0, 0, 0)
}
#[cdk_rsx::update]
fn cancel_verification(ticket: u64) -> u8 {
    crate::request(CANCEL, 0, 0, ticket, 0, 0, 0)
}

/// Local controller only. Supply opaque simulator numbers, never personal data.
#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn attest_simulated(ticket: u64, identity: u64) -> u8 {
    crate::request(ATTEST, 0, 0, ticket, 0, identity, 0)
}

#[cdk_rsx::query(guard = cdk_rsx::guards::controller)]
fn verification_owner(ticket: u64) -> Principal {
    crate::runtime::inspect(|d| {
        d.funding
            .ticket(ticket)
            .map_or(Principal::anonymous(), |i| d.funding.consents[i].owner)
    })
}

#[cdk_rsx::update]
fn simulate_deposit(asset: u8, amount: u64, key: u64) -> u8 {
    crate::request(SIMULATE, 0, 0, key, asset, amount, 0)
}
#[cdk_rsx::update]
fn confirm_deposits(key: u64) -> u8 {
    crate::request(CONFIRM, 0, 0, key, 0, 0, 0)
}
#[cdk_rsx::update]
fn claim_deposit(asset: u8, key: u64) -> u8 {
    crate::request(CLAIM, 0, 0, key, asset, 0, 0)
}
#[cdk_rsx::update]
fn withdraw_asset(asset: u8, amount: u64, key: u64) -> u8 {
    crate::request(WITHDRAW_ASSET, 0, 0, key, asset, amount, 0)
}
#[cdk_rsx::query]
fn funding_status() -> FundingStatus {
    let who = api::msg_caller();
    crate::runtime::inspect(|d| status(d, who))
}

#[cfg(test)]
mod tests;

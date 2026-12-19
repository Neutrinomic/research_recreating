//! Open-play junior insurance fund (MULTIDEX §7.4).
//!
//! Use the reference virtual share and cash offsets together. This keeps the
//! original sequential quotes, including their order dependence after a loss.
//! The separate equal-payout round in proof/insurance is a proposed new tranche.
//! A stake and its receipt commit in the same recorded venue decision.
use crate::{
    Action,
    engine::{REPLAY, SECOND, UNIT, free, seat},
    venue::memory::v1::{Data, SEATS},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_engine_nyxus::NyxusData;

const STAKE: u8 = 40;
const UNSTAKE: u8 = 41;
const COOLDOWN: u64 = 600 * SECOND;
const RECEIPTS: usize = 16;

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Receipt {
    key: u64,
    amount: u64,
    minimum: u64,
    received: u64,
    op: u8,
    consent: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Holding {
    shares: u64,
    unlock_ns: u64,
    high: u64,
    receipts: [Receipt; RECEIPTS],
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
pub(crate) struct State {
    pub(crate) cash: u64,
    // The LP vault and the isolated cash lender pay only their own obligations.
    pub(crate) arrears: u64,
    pub(crate) margin_arrears: u64,
    pub(crate) uncovered: u64,
    supply: u64,
    // At closing, isolate cash left by rounding and record lapsed receivables.
    // Neither goes to the first depositor of the next fund.
    reserve: u64,
    forfeited: u64,
    holders: [Holding; SEATS],
}

#[cdk_rsx::dto]
pub struct InsuranceReceipt {
    pub key: u64,
    pub stake: bool,
    pub amount: u64,
    pub minimum: u64,
    pub accept_shortfall: bool,
    pub received: u64,
}

#[cdk_rsx::dto]
pub struct InsuranceState {
    pub cash: u64,
    pub arrears: u64,
    pub supply: u64,
    pub uncovered: u64,
    pub reserve: u64,
    pub forfeited: u64,
    pub shares: u64,
    pub value: u64,
    pub unlock_ns: u64,
    pub available: u64,
    pub mint_preview: u64,
    pub immediate_value: u64,
    pub book_preview: u64,
    pub redeem_preview: u64,
    pub next_key: u64,
    pub receipts: Vec<InsuranceReceipt>,
}

fn add(x: u64, y: u64) -> Result<u64, u8> {
    x.checked_add(y).ok_or(5)
}

// Both factors are u64. Allow exactly one whole virtual unit on either side.
fn ratio(amount: u64, numerator: u64, denominator: u64) -> Result<u64, u8> {
    let n = u128::from(add(numerator, UNIT)?);
    let d = u128::from(add(denominator, UNIT)?);
    u64::try_from(u128::from(amount) * n / d).map_err(|_| 5)
}

fn redeem(shares: u64, cash: u64, supply: u64) -> u64 {
    if shares == 0 || shares > supply {
        return 0;
    }
    // Never use unpaid penalties to back spendable credit. On an invalid
    // basis, return zero so the positive minimum refuses the transaction.
    ratio(shares, cash, supply).unwrap_or(0).min(cash)
}

#[derive(Default)]
struct Mint {
    shares: u64,
    immediate: u64,
    book: u64,
}

fn mint(fund: &State, amount: u64) -> Result<Mint, u8> {
    let nav = add(fund.cash, add(fund.arrears, fund.margin_arrears)?)?;
    let shares = if fund.supply == 0 {
        if amount < 100 * UNIT || nav != 0 {
            return Err(5);
        }
        amount
    } else {
        if nav == 0 {
            // Outstanding shares in a wiped fund need a separate wind-down.
            return Err(17);
        }
        ratio(amount, fund.supply, nav)?
    };
    if shares == 0 {
        return Err(5);
    }
    let supply = add(fund.supply, shares)?;
    let book = add(nav, amount)?;
    let cash = add(fund.cash, amount)?;
    // Every reachable positive supply and asset basis must admit the offset.
    add(supply, UNIT)?;
    add(book, UNIT)?;
    Ok(Mint {
        shares,
        immediate: redeem(shares, cash, supply),
        book: redeem(shares, book, supply),
    })
}

/// Score only the exact, cash-backed payout of the current holding.
pub(crate) fn value(d: &Data, id: u8) -> u64 {
    let f = &d.insurance;
    let Some(h) = id.checked_sub(1).and_then(|i| f.holders.get(i as usize)) else {
        return 0;
    };
    redeem(h.shares, f.cash, f.supply)
}

fn view(d: &Data, who: Principal, deposit: u64, burn: u64) -> InsuranceState {
    let f = &d.insurance;
    let owner = seat(&d.markets[0], who);
    let empty = Holding::default();
    let h = owner.map_or(&empty, |id| &f.holders[id as usize - 1]);
    let quote = mint(f, deposit).unwrap_or_default();
    InsuranceState {
        cash: f.cash,
        arrears: f.arrears + f.margin_arrears,
        supply: f.supply,
        uncovered: f.uncovered,
        reserve: f.reserve,
        forfeited: f.forfeited,
        shares: h.shares,
        value: redeem(h.shares, f.cash, f.supply),
        unlock_ns: h.unlock_ns,
        available: owner.map_or(0, |id| free(&d.markets[0], id, 0)),
        mint_preview: quote.shares,
        immediate_value: quote.immediate,
        book_preview: quote.book,
        next_key: h.high.checked_add(1).unwrap_or(0),
        redeem_preview: if burn <= h.shares {
            redeem(burn, f.cash, f.supply)
        } else {
            0
        },
        receipts: h
            .receipts
            .iter()
            .take_while(|r| r.key != 0)
            .map(|r| InsuranceReceipt {
                key: r.key,
                stake: r.op == STAKE,
                amount: r.amount,
                minimum: r.minimum,
                accept_shortfall: r.consent == 1,
                received: r.received,
            })
            .collect(),
    }
}

#[cdk_rsx::query]
fn insurance_state(deposit: u64, redeem_shares: u64) -> InsuranceState {
    let who = api::msg_caller();
    crate::runtime::inspect(|d| view(d, who, deposit, redeem_shares))
}

#[cdk_rsx::update]
fn stake_insurance(amount: u64, min_shares: u64, accept_shortfall: bool, key: u64) -> u8 {
    crate::request(
        STAKE,
        0,
        0,
        key,
        accept_shortfall.into(),
        amount,
        min_shares,
    )
}

#[cdk_rsx::update]
fn unstake_insurance(shares: u64, min_cash: u64, key: u64) -> u8 {
    crate::request(UNSTAKE, 0, 0, key, 0, shares, min_cash)
}

/// A burn leaves unpaid penalties with the remaining holders. On the final
/// exit the liability lapses. Require a separate, explicit decision.
#[cdk_rsx::update]
fn unstake_insurance_waive_arrears(shares: u64, min_cash: u64, key: u64) -> u8 {
    crate::request(UNSTAKE, 0, 0, key, 1, shares, min_cash)
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    let m = &mut d.markets[0];
    let id = seat(m, a.who).ok_or(4)?;
    let i = id as usize - 1;
    let f = &mut d.insurance;
    let h = &f.holders[i];
    if a.key == 0 {
        return Err(5);
    }
    if let Some(r) = h.receipts.iter().find(|r| r.key == a.key) {
        return Err(
            if (r.op, r.amount, r.minimum, r.consent) == (a.op, a.amount, a.price, a.side) {
                REPLAY
            } else {
                10
            },
        );
    }
    // A compact read-back window does not consume exit capacity. Keys
    // below its lower edge never become executable again.
    if a.key <= h.high {
        return Err(13);
    }
    if Some(a.key) != h.high.checked_add(1) || a.side > 1 || a.amount == 0 || a.price == 0 {
        return Err(5);
    }
    if a.key == u64::MAX && !(a.op == UNSTAKE && a.amount == h.shares) {
        return Err(7);
    }

    let received = match a.op {
        STAKE => {
            let available = free(m, id, 0);
            if a.amount > available {
                return Err(6);
            }
            if a.amount < 10 * UNIT && a.amount != available {
                return Err(5);
            }
            let quote = mint(f, a.amount)?;
            if quote.shares < a.price || (a.side == 0 && quote.immediate < a.amount) {
                return Err(17);
            }
            let unlock_ns = add(a.now, COOLDOWN)?;
            let h = &mut f.holders[i];
            h.shares = add(h.shares, quote.shares)?;
            h.unlock_ns = unlock_ns;
            f.supply = add(f.supply, quote.shares)?;
            f.cash = add(f.cash, a.amount)?;
            m.players[i].cash = m.players[i].cash.checked_sub(a.amount).ok_or(6)?;
            quote.shares
        }
        UNSTAKE => {
            if h.shares < a.amount {
                return Err(6);
            }
            if a.now < h.unlock_ns {
                return Err(9);
            }
            let payment = redeem(a.amount, f.cash, f.supply);
            if payment < a.price || ((f.arrears > 0 || f.margin_arrears > 0) && a.side == 0) {
                return Err(17);
            }
            m.players[i].cash = add(m.players[i].cash, payment)?;
            let h = &mut f.holders[i];
            h.shares -= a.amount;
            if h.shares == 0 {
                h.unlock_ns = 0;
            }
            f.supply = f.supply.checked_sub(a.amount).ok_or(5)?;
            f.cash -= payment;
            if f.supply == 0 {
                close(f)?;
            }
            payment
        }
        _ => return Err(5),
    };
    let h = &mut f.holders[i];
    h.high = a.key;
    let slot = h
        .receipts
        .iter()
        .position(|r| r.key == 0)
        .unwrap_or_else(|| {
            h.receipts.rotate_left(1);
            RECEIPTS - 1
        });
    h.receipts[slot] = Receipt {
        key: a.key,
        op: a.op,
        amount: a.amount,
        minimum: a.price,
        received,
        consent: a.side,
    };
    Ok(())
}

fn close(f: &mut State) -> Result<(), u8> {
    f.reserve = add(f.reserve, f.cash)?;
    f.forfeited = add(f.forfeited, add(f.arrears, f.margin_arrears)?)?;
    f.cash = 0;
    f.arrears = 0;
    f.margin_arrears = 0;
    Ok(())
}

/// Move only realizable vault cash. The unpaid balance is also a liability
/// in the vault's NAV. Called before a sweep and during market settlement.
pub(crate) fn settle(d: &mut Data) -> Result<(), u8> {
    let f = &mut d.insurance;
    if f.supply == 0 {
        return close(f);
    }
    transfer(&mut f.cash, &mut f.arrears, &mut d.markets[0].vault)
}

pub(crate) fn settle_margin(d: &mut Data) -> Result<(), u8> {
    let f = &mut d.insurance;
    if f.supply == 0 {
        return close(f);
    }
    transfer(
        &mut f.cash,
        &mut f.margin_arrears,
        &mut d.margin.lender_cash,
    )
}

fn transfer(cash: &mut u64, owed: &mut u64, lender: &mut u64) -> Result<(), u8> {
    let paid = (*owed).min(*lender);
    *cash = add(*cash, paid)?;
    *owed -= paid;
    *lender -= paid;
    Ok(())
}

/// For penalties in a vault that can hold collateral in kind.
pub(crate) fn penalty(d: &mut Data, amount: u64) -> Result<(), u8> {
    let f = &mut d.insurance;
    if f.supply == 0 || amount == 0 {
        return Ok(());
    }
    let arrears = add(f.arrears, amount)?;
    add(add(f.cash, add(arrears, f.margin_arrears)?)?, UNIT)?;
    f.arrears = arrears;
    settle(d)
}

/// The isolated cash lender transfers a realized penalty directly. Never
/// charge the LP vault for the isolated lender's obligations.
pub(crate) fn margin_penalty(d: &mut Data, amount: u64) -> Result<(), u8> {
    let f = &mut d.insurance;
    if f.supply == 0 || amount == 0 {
        return Ok(());
    }
    let arrears = add(f.margin_arrears, amount)?;
    add(add(f.cash, add(arrears, f.arrears)?)?, UNIT)?;
    f.margin_arrears = arrears;
    settle_margin(d)
}

fn cover(f: &mut State, lender: &mut u64, residual: u64) -> Result<u64, u8> {
    let paid = residual.min(f.cash);
    let uncovered = add(f.uncovered, residual - paid)?;
    *lender = add(*lender, paid)?;
    f.cash -= paid;
    f.uncovered = uncovered;
    Ok(paid)
}

pub(crate) fn absorb(d: &mut Data, residual: u64) -> Result<u64, u8> {
    cover(&mut d.insurance, &mut d.markets[0].vault, residual)
}

pub(crate) fn margin_absorb(d: &mut Data, residual: u64) -> Result<u64, u8> {
    cover(&mut d.insurance, &mut d.margin.lender_cash, residual)
}

#[cfg(test)]
mod tests;

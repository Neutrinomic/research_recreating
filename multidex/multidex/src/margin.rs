//! Open-play margin pools for SOL/ICPUSD. Each pool owns its collateral and
//! loans. The lender and dealer have finite, separate simulation inventories.
//! See MULTIDEX.md §6 and proof/reduce. The reducer runs on a discardable copy.
mod risk;
#[cfg(test)]
mod tests;

use crate::{
    Action,
    engine::{REPLAY, SECOND, UNIT, free, rate, seat},
    venue::memory::v1::{Data, SEATS},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_engine_nyxus::NyxusData;

const CREATE: u8 = 50;
const FUND: u8 = 51;
const WITHDRAW: u8 = 52;
const REPAY: u8 = 53;
const BUY: u8 = 54;
const SELL: u8 = 55;
const CLOSE: u8 = 56;
const CANCEL: u8 = 57;
const PER_SEAT: usize = 2;
const POOLS: usize = SEATS * PER_SEAT;
const HISTORY: usize = 4;
const MAX_SIZE: u64 = 10_000 * UNIT;
const INITIAL: u64 = 125_000_000;
const MAINTENANCE: u64 = 115_000_000;
const LTV: u64 = 85_000_000;
const YEAR: u64 = 365 * 86400 * SECOND;

#[derive(Clone, Copy, Default, PartialEq, NyxusData)]
#[repr(C)]
struct Receipt {
    op: u8,
    pool: u8,
    amount: u64,
    price: u64,
    extra: u64,
}

// Clients use the next sequential key. Eviction from this small read-back
// window never permits re-execution and never uses up withdrawal capacity.
#[derive(Clone, Copy, Default, NyxusData)]
#[repr(C)]
struct Journal {
    high: u64,
    recent: [Receipt; HISTORY],
}

#[derive(Clone, Copy, Default, NyxusData)]
#[repr(C)]
struct Intent {
    key: u64,
    sequence: u64,
    created: u64,
    episode: u64,
    quantity: u64,
    bound: u64,
    filled: u64,
    remaining: u64,
    side: u8,
    market: u8,
    status: u8, // 0 none, 1 staged, 2 resting, 3 filled, 4 cancelled, 5 refused/expired
    reason: u8,
}

#[derive(Clone, Copy, Default, NyxusData)]
#[repr(C)]
struct Pool {
    owner: u8,
    cash: u64,
    sol: u64,
    debt: [u64; 2],
    accrued: [u64; 2],
    episode: u64,
    entry: u64,
    realized: i64,
    fees: u64,
    orders: [Intent; 2], // 0 ordinary, 1 protective, never shared
    liquidated: u64,
    recovered: u64,
    penalty: u64,
    written_off: u64,
}

#[derive(Clone, Copy, NyxusData)]
#[repr(C)]
pub(crate) struct State {
    pools: [Pool; POOLS],
    journals: [Journal; SEATS],
    sequence: u64,
    pub(crate) lender_cash: u64,
    lender_sol: u64,
    dealer_cash: u64,
    dealer_sol: u64,
}
impl Default for State {
    fn default() -> Self {
        Self {
            pools: [Pool::default(); POOLS],
            journals: [Journal::default(); SEATS],
            sequence: 0,
            lender_cash: 1_000_000 * UNIT,
            lender_sol: 1_000 * UNIT,
            dealer_cash: 1_000_000 * UNIT,
            dealer_sol: 1_000 * UNIT,
        }
    }
}

// Participating stocks are bounded by the inventories above plus open-play
// funding caps. Ratios and advisory sizes can exceed u64 for near-zero debt,
// where MAX is the conservative representable ceiling. No float prices.
fn div(a: u64, b: u64, den: u64, up: bool) -> u64 {
    let n = u128::from(a) * u128::from(b);
    let d = u128::from(den);
    u64::try_from(if up { n.div_ceil(d) } else { n / d }).unwrap_or(u64::MAX)
}
fn floor(a: u64, b: u64) -> u64 {
    div(a, b, UNIT, false)
}
fn ceil(a: u64, b: u64) -> u64 {
    div(a, b, UNIT, true)
}
fn health(collateral: u64, debt: u64) -> u64 {
    if debt == 0 {
        u64::MAX
    } else {
        div(collateral, UNIT, debt, false)
    }
}
fn buy_cost(qty: u64, bound: u64) -> u64 {
    let gross = ceil(qty, bound);
    gross + gross.div_ceil(1000)
}
fn pnl(size: i64, entry: u64, mark: u64) -> i64 {
    (i128::from(size) * (i128::from(mark) - i128::from(entry)) / i128::from(UNIT)) as i64
}
fn fresh(d: &Data, now: u64) -> bool {
    let observed = crate::oracle::observed(d);
    d.markets[0].mark != 0 && observed != 0 && observed <= now && now - observed <= 300 * SECOND
}
fn owner(d: &Data, who: Principal) -> Result<u8, u8> {
    let id = seat(&d.markets[0], who).ok_or(4u8)?;
    if d.markets[0].players[id as usize - 1].used == 0 {
        return Err(4);
    }
    Ok(id)
}
fn pool_index(d: &Data, id: u8, pool: u8) -> Result<usize, u8> {
    let index = pool.checked_sub(1).ok_or(8u8)? as usize;
    if index >= POOLS || d.margin.pools[index].owner != id {
        return Err(8);
    }
    Ok(index)
}
impl Intent {
    fn active(&self) -> bool {
        self.remaining != 0
    }
    fn finish(&mut self, status: u8, reason: u8) {
        self.remaining = 0;
        self.status = status;
        self.reason = reason;
    }
    fn shrink(&mut self, cap: u64) {
        if cap < self.remaining {
            self.remaining = cap;
            self.reason = 6;
            if cap == 0 {
                self.status = 5;
            }
        }
    }
    fn need(&self, asset: u8) -> u64 {
        if self.side != asset {
            0
        } else if asset == 0 {
            buy_cost(self.remaining, self.bound)
        } else {
            self.remaining
        }
    }
}
impl Pool {
    fn size(&self) -> i64 {
        self.sol as i64 - self.debt[1] as i64
    }
    fn holding(&self, asset: u8) -> u64 {
        if asset == 0 { self.cash } else { self.sol }
    }
    fn available(&self, asset: u8) -> u64 {
        self.holding(asset)
            .saturating_sub(self.orders.iter().map(|o| o.need(asset)).sum())
    }
    fn collateral(&self, mark: u64) -> u64 {
        self.cash + floor(floor(self.sol, mark), LTV)
    }
    fn debts(&self, mark: u64) -> u64 {
        self.debt[0] + ceil(self.debt[1], mark)
    }
    fn equity(&self, mark: u64) -> i64 {
        (self.cash + floor(self.sol, mark)) as i64 - self.debts(mark) as i64
    }
    fn health(&self, mark: u64) -> u64 {
        health(self.collateral(mark), self.debts(mark))
    }
    fn accrue(&mut self, now: u64) -> Result<(), u8> {
        for (i, factor) in [20, 10].into_iter().enumerate() {
            let interest = div(
                self.debt[i],
                now.saturating_sub(self.accrued[i]),
                factor * YEAR,
                false,
            );
            if interest > 0 {
                self.debt[i] = self.debt[i].checked_add(interest).ok_or(5u8)?;
                self.accrued[i] = now;
            }
        }
        Ok(())
    }
    // A close is authorized only for this exact position episode.
    fn trim_close(&mut self) {
        let o = self.orders[1];
        if !o.active() {
            return;
        }
        let size = self.size();
        if o.episode != self.episode || size == 0 || o.side != u8::from(size > 0) {
            self.orders[1].finish(5, 13);
        } else {
            self.orders[1].shrink(size.unsigned_abs());
        }
    }
    fn account_fill(&mut self, prior: i64, price: u64) -> Result<(), u8> {
        let current = self.size();
        if current == prior {
            return Ok(());
        }
        let delta = current - prior;
        if prior != 0 && prior.signum() != delta.signum() {
            let closed = prior.unsigned_abs().min(delta.unsigned_abs());
            self.realized = self
                .realized
                .checked_add(pnl(prior.signum() * closed as i64, self.entry, price))
                .ok_or(5u8)?;
        }
        if current == 0 {
            self.entry = 0;
        } else if prior.signum() != current.signum() {
            self.episode = self.episode.checked_add(1).ok_or(7u8)?;
            self.entry = price;
        } else if prior.unsigned_abs() < current.unsigned_abs() {
            self.entry = ((u128::from(self.entry) * u128::from(prior.unsigned_abs())
                + u128::from(price) * u128::from(delta.unsigned_abs()))
                / u128::from(current.unsigned_abs())) as u64;
        }
        self.trim_close();
        Ok(())
    }
    fn flattenable(&self, side: u8) -> u64 {
        let size = self.size();
        if side == u8::from(size > 0) {
            size.unsigned_abs()
        } else {
            0
        }
    }
    fn headroom(&self, mark: u64) -> i64 {
        self.collateral(mark) as i64 - ceil(self.debts(mark), INITIAL) as i64
    }
    fn health_room(&self, asset: u8, mark: u64) -> u64 {
        let (price, weight) = if asset == 0 {
            (UNIT, UNIT)
        } else {
            (mark, LTV)
        };
        let margin = self.headroom(mark).max(0) as u64;
        div(
            div(margin, UNIT, INITIAL - weight, false),
            UNIT,
            price,
            false,
        )
    }
    fn expected_loss(&self, mark: u64) -> u64 {
        let h = self.health(mark);
        if h >= MAINTENANCE {
            return 0;
        }
        let stressed_recovery = floor(self.collateral(mark), 85_000_000);
        let gap = self.debts(mark).saturating_sub(stressed_recovery);
        if h < UNIT {
            gap
        } else {
            div(gap, MAINTENANCE - h, MAINTENANCE - UNIT, true)
        }
    }
    fn release_cap(&self, side: u8, bound: u64, mark: u64) -> u64 {
        let delta = delta_per_unit(side, bound, mark);
        if delta >= 0 {
            return MAX_SIZE;
        }
        self.flattenable(side)
            .saturating_add(div(
                self.headroom(mark).max(0) as u64,
                UNIT,
                delta.unsigned_abs(),
                false,
            ))
            .min(MAX_SIZE)
    }
}

fn delta_per_unit(side: u8, bound: u64, mark: u64) -> i64 {
    if side == 0 {
        floor(mark, LTV) as i64 - ceil(INITIAL, bound) as i64
    } else {
        bound as i64 - ceil(INITIAL, mark) as i64
    }
}

pub(crate) fn value(d: &Data, id: u8) -> i64 {
    d.margin
        .pools
        .iter()
        .filter(|p| p.owner == id)
        .map(|p| p.equity(d.markets[0].mark))
        .sum()
}

fn projected(s: &State, p: &Pool, asset: u8, amount: u64, mark: u64) -> Result<u64, u8> {
    if amount == 0 {
        return Ok(p.health(mark));
    }
    let debts = s.pools.iter().map(|v| v.debt[asset as usize]).sum::<u64>();
    let stock = if asset == 0 {
        s.lender_cash
    } else {
        s.lender_sol
    };
    if amount > (stock / 2).saturating_sub(debts) {
        return Err(7);
    }
    let (price, weight) = if asset == 0 {
        (UNIT, UNIT)
    } else {
        (mark, LTV)
    };
    let ratio = health(
        p.collateral(mark) + floor(floor(amount, price), weight),
        p.debts(mark) + ceil(amount, price),
    );
    if ratio < INITIAL {
        return Err(6);
    }
    Ok(ratio)
}

fn price_bound(side: u8, mark: u64, limit: u64, slippage: u64) -> Result<u64, u8> {
    if mark == 0 || side > 1 {
        return Err(5);
    }
    if limit != 0 {
        if slippage != 0 || limit.abs_diff(mark) > mark / 20 {
            return Err(5);
        }
        Ok(limit)
    } else {
        if !(UNIT / 100..=UNIT / 4).contains(&slippage) {
            return Err(5);
        }
        Ok(if side == 0 {
            ceil(mark, UNIT + slippage)
        } else {
            floor(mark, UNIT - slippage)
        })
    }
}
fn proposal(
    d: &Data,
    p: &Pool,
    side: u8,
    quantity: u64,
    limit: u64,
    slippage: u64,
    now: u64,
) -> Result<MarginPreview, u8> {
    if !fresh(d, now) {
        return Err(17);
    }
    if p.orders[0].active() || p.orders[1].active() {
        return Err(7);
    }
    if crate::engine::staged(d, p.owner) >= 32 {
        return Err(7);
    }
    if quantity > MAX_SIZE {
        return Err(5);
    }
    let mark = d.markets[0].mark;
    let bound = price_bound(side, mark, limit, slippage)?;
    let lender = if side == 0 {
        d.margin.lender_cash
    } else {
        d.margin.lender_sol
    };
    let outstanding = d
        .margin
        .pools
        .iter()
        .map(|pool| pool.debt[side as usize])
        .sum::<u64>();
    let room = p
        .health_room(side, mark)
        .min((lender / 2).saturating_sub(outstanding));
    let tokens = p.available(side) + room;
    let capacity = p.release_cap(side, bound, mark).min(if side == 0 {
        div(tokens, UNIT, bound, false)
    } else {
        tokens
    });
    if quantity != 0 && ceil(quantity, if limit == 0 { mark } else { limit }) < 10 * UNIT {
        return Err(5);
    }
    let needed = if side == 0 {
        ceil(quantity, bound)
    } else {
        quantity
    };
    let borrow = needed.saturating_sub(p.available(side));
    let result = projected(&d.margin, p, side, borrow, mark);
    let code = result
        .err()
        .unwrap_or(if quantity > capacity { 6 } else { 0 });
    let (direction, trigger) = if code == 0 && quantity > 0 {
        let mut simulated = *p;
        simulated.debt[side as usize] += borrow;
        if side == 0 {
            simulated.cash = simulated.cash + borrow - needed;
            simulated.sol += quantity;
        } else {
            simulated.sol = simulated.sol + borrow - needed;
            simulated.cash += floor(quantity, bound);
        }
        risk::trigger(&simulated)
    } else {
        (0, 0)
    };
    Ok(MarginPreview {
        direction,
        trigger,
        code,
        capacity,
        bound,
        borrow_asset: side,
        borrow,
        projected_health: result.unwrap_or(0),
    })
}

fn stage(d: &mut Data, index: usize, a: &Action) -> Result<(), u8> {
    let p = &d.margin.pools[index];
    let closing = a.op == CLOSE;
    let slot = usize::from(closing);
    if p.orders[slot].active() {
        return Err(7);
    }
    if a.amount == 0 || a.amount > MAX_SIZE {
        return Err(5);
    }
    let mark = d.markets[0].mark;
    let (side, bound, remaining) = if closing {
        let size = p.size();
        if size == 0 {
            return Err(13);
        }
        let side = u8::from(size > 0);
        let mut bound = price_bound(
            side,
            mark,
            a.price,
            if a.price == 0 { UNIT / 20 } else { 0 },
        )?;
        let mut amount = a.amount.min(size.unsigned_abs());
        if side == 1 {
            amount = amount.min(p.available(1));
        } else {
            let available = p.available(0);
            if buy_cost(amount, bound) > available && a.price == 0 {
                bound = mark;
            }
            let effective = div(available, 1000, 1001, false);
            amount = amount.min(div(effective, UNIT, bound, false));
        }
        if amount == 0 {
            return Err(6);
        }
        (side, bound, amount)
    } else {
        let side = u8::from(a.op == SELL);
        let preview = proposal(d, p, side, a.amount, a.price, a.extra, a.now)?;
        // Placement uses the borrow check. The stricter fill-room bound is
        // advisory until release at the next qualifying price dispatch.
        projected(&d.margin, p, side, preview.borrow, mark)?;
        (side, preview.bound, a.amount)
    };
    d.margin.sequence = d.margin.sequence.checked_add(1).ok_or(7u8)?;
    d.margin.pools[index].orders[slot] = Intent {
        key: a.key,
        sequence: d.margin.sequence,
        created: a.now,
        episode: p.episode,
        quantity: a.amount,
        bound,
        filled: 0,
        remaining,
        side,
        market: u8::from(a.price == 0),
        status: 1,
        reason: if remaining < a.amount { 6 } else { 0 },
    };
    Ok(())
}

fn repay(s: &mut State, i: usize, asset: u8, cap: u64, now: u64) -> u64 {
    let p = &mut s.pools[i];
    let a = asset as usize;
    let paid = p.debt[a].min(cap).min(p.available(asset));
    if paid == 0 {
        return 0;
    }
    if asset == 0 {
        p.cash -= paid;
        s.lender_cash += paid;
    } else {
        p.sol -= paid;
        s.lender_sol += paid;
    }
    p.debt[a] -= paid;
    p.accrued[a] = now;
    paid
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    let id = owner(d, a.who)?;
    let seat_index = id as usize - 1;
    let journal = &d.margin.journals[seat_index];
    let receipt = Receipt {
        op: a.op,
        pool: a.side,
        amount: a.amount,
        price: a.price,
        extra: a.extra,
    };
    if a.key == 0 || a.key == u64::MAX {
        return Err(5);
    }
    if a.key <= journal.high {
        if journal.high - a.key >= HISTORY as u64 {
            return Err(13);
        }
        return Err(if journal.recent[a.key as usize % HISTORY] == receipt {
            REPLAY
        } else {
            10
        });
    }
    if a.key != journal.high + 1 {
        return Err(10);
    }
    if a.op == CREATE {
        if d.margin.pools.iter().filter(|p| p.owner == id).count() >= PER_SEAT {
            return Err(7);
        }
        d.margin
            .pools
            .iter_mut()
            .find(|p| p.owner == 0)
            .ok_or(7u8)?
            .owner = id;
    } else {
        let i = pool_index(d, id, a.side)?;
        d.margin.pools[i].accrue(a.now)?;
        let mark = d.markets[0].mark;
        match a.op {
            FUND => {
                let avail = free(&d.markets[0], id, 0);
                if a.amount == 0 || (a.amount < 10 * UNIT && a.amount != avail) {
                    return Err(5);
                }
                if a.amount > avail {
                    return Err(6);
                }
                d.markets[0].players[seat_index].cash -= a.amount;
                d.margin.pools[i].cash += a.amount;
            }
            WITHDRAW => {
                if a.amount == 0 {
                    return Err(5);
                }
                let p = &d.margin.pools[i];
                if a.amount > p.available(0) {
                    return Err(6);
                }
                if p.debts(mark) != 0 {
                    if !fresh(d, a.now) {
                        return Err(17);
                    }
                    if health(p.collateral(mark) - a.amount, p.debts(mark)) < INITIAL {
                        return Err(6);
                    }
                }
                d.margin.pools[i].cash -= a.amount;
                d.markets[0].players[seat_index].cash += a.amount;
            }
            REPAY => {
                if a.amount == 0 || a.price > 1 {
                    return Err(5);
                }
                if repay(&mut d.margin, i, a.price as u8, a.amount, a.now) == 0 {
                    return Err(6);
                }
            }
            BUY | SELL | CLOSE => stage(d, i, a)?,
            CANCEL => {
                let slot = d.margin.pools[i]
                    .orders
                    .iter()
                    .position(|o| o.key != 0 && o.key == a.amount)
                    .ok_or(8u8)?;
                let o = d.margin.pools[i].orders[slot];
                if !o.active() {
                    return Err(if o.status == 3 { 16 } else { 13 });
                }
                let age = a.now.saturating_sub(o.created);
                if o.status == 1
                    && (age < 3 * SECOND
                        || (age < 15 * SECOND && crate::oracle::in_flight(d, o.created, a.now)))
                {
                    return Err(9);
                }
                d.margin.pools[i].orders[slot].finish(4, 0);
                for asset in 0..=1 {
                    repay(&mut d.margin, i, asset, u64::MAX, a.now);
                }
            }
            _ => return Err(5),
        }
    }
    let journal = &mut d.margin.journals[seat_index];
    journal.high = a.key;
    journal.recent[a.key as usize % HISTORY] = receipt;
    Ok(())
}

pub(crate) fn staged(d: &Data, id: u8) -> usize {
    d.margin
        .pools
        .iter()
        .filter(|p| p.owner == id && p.orders[0].status == 1)
        .count()
}

// A fill is planned in a pool copy. A refusal here cannot leave a loan,
// transfer, or fee behind. The caller expires the rejected remainder.
fn fill(d: &mut Data, i: usize, slot: usize, qty: u64, now: u64) -> Result<(), u8> {
    let mut p = d.margin.pools[i];
    let order = p.orders[slot];
    let prior = p.size();
    let mark = d.markets[0].mark;
    let maker = order.status == 2;
    let gross = floor(qty, mark);
    if gross == 0 {
        return Err(5);
    }
    let user = p.owner as usize - 1;
    let fee = div(
        gross,
        u64::from(rate(d.markets[0].players[user].level, maker)),
        100_000,
        false,
    );
    let spent = if order.side == 0 { gross + fee } else { qty };
    let other = p.orders[1 - slot].need(order.side);
    let available = p.holding(order.side).saturating_sub(other);
    let borrow = spent.saturating_sub(available);
    let flatten = qty.min(p.flattenable(order.side));
    if slot == 1 && (flatten != qty || order.episode != p.episode) {
        return Err(13);
    }
    if borrow > 0 {
        // Only the increased part of a reversal may draw new financing.
        let close_cost = if order.side == 0 {
            let g = floor(flatten, mark);
            g + div(
                g,
                u64::from(rate(d.markets[0].players[user].level, maker)),
                100_000,
                false,
            )
        } else {
            flatten
        };
        if qty == flatten || close_cost > available {
            return Err(6);
        }
        projected(&d.margin, &p, order.side, borrow, mark)?;
        p.debt[order.side as usize] += borrow;
        p.accrued[order.side as usize] = now;
    }
    if order.side == 0 {
        if qty > d.margin.dealer_sol {
            return Err(7);
        }
        p.cash = p.cash + borrow - spent;
        p.sol += qty;
    } else {
        if gross > d.margin.dealer_cash {
            return Err(7);
        }
        p.sol = p.sol + borrow - spent;
        p.cash += gross - fee;
    }
    let o = &mut p.orders[slot];
    o.filled += qty;
    o.remaining -= qty;
    if o.remaining == 0 {
        o.status = if o.filled == o.quantity { 3 } else { 5 }
    } else if o.market == 0 {
        o.status = 2
    } else if slot == 0 {
        o.finish(5, 7)
    }
    p.fees = p.fees.checked_add(fee).ok_or(5u8)?;
    p.account_fill(prior, mark)?;
    if qty > flatten && p.health(mark) < INITIAL {
        return Err(6);
    }
    if p.equity(mark) < 0 {
        return Err(6);
    }
    let s = &mut d.margin;
    if order.side == 0 {
        s.dealer_sol -= qty;
        s.dealer_cash += gross;
        s.lender_cash -= borrow;
    } else {
        s.dealer_cash -= gross;
        s.dealer_sol += qty;
        s.lender_sol -= borrow;
    }
    s.pools[i] = p;
    let m = &mut d.markets[0];
    m.vault += fee / 2;
    m.treasury += fee - fee / 2;
    m.volume[0] += gross;
    m.players[user].volume[0] += if maker { 2 * gross } else { gross };
    Ok(())
}

fn deleverage(s: &mut State, i: usize, mark: u64, now: u64) -> Result<(), u8> {
    for asset in 0..=1 {
        repay(s, i, asset, u64::MAX, now);
    }
    let p = &mut s.pools[i];
    // An in-flight short close can accrue a few atoms before dispatch.
    // The small residual is bought from free cash only, at the same mark.
    let cost = ceil(p.debt[1], mark);
    if cost > 0
        && cost <= 5 * UNIT
        && cost <= p.available(0)
        && !p.orders.iter().any(|o| o.active() && o.side == 0)
    {
        let prior = p.size();
        p.cash -= cost;
        s.lender_cash += cost;
        p.debt[1] = 0;
        p.accrued[1] = now;
        p.account_fill(prior, mark)?;
    }
    Ok(())
}

fn release(d: &mut Data, i: usize, slot: usize, depth: &mut [u64; 2], now: u64) -> Result<(), u8> {
    let mark = d.markets[0].mark;
    let p = &mut d.margin.pools[i];
    if slot == 1 {
        p.trim_close();
    } else {
        let o = p.orders[0];
        let capacity = p.release_cap(o.side, o.bound, mark);
        p.orders[0].shrink(capacity);
    }
    let order = p.orders[slot];
    if !order.active() {
        return Ok(());
    }
    let within = if order.side == 0 {
        mark <= order.bound
    } else {
        mark >= order.bound
    };
    let remaining = &mut depth[order.side as usize];
    let qty = order.remaining.min(*remaining);
    if within && qty > 0 {
        match fill(d, i, slot, qty, now) {
            Ok(()) => *remaining -= qty,
            Err(reason) => d.margin.pools[i].orders[slot].finish(5, reason),
        }
    } else if order.market == 0 {
        p.orders[slot].status = 2;
        return Ok(());
    } else if !within || slot == 0 {
        p.orders[slot].finish(5, if within { 7 } else { 5 });
    } else {
        return Ok(());
    }
    deleverage(&mut d.margin, i, mark, now)
}

pub(crate) fn on_tick(d: &mut Data, now: u64, dispatch: u64) -> Result<(), u8> {
    if !fresh(d, now) {
        return Ok(());
    }
    for p in &mut d.margin.pools {
        if p.owner != 0 {
            p.accrue(now)?;
        }
    }
    risk::sweep(d, now)?;
    // Freeze the eligible set in acceptance order. A late oracle callback
    // cannot release an order placed while that request was in flight.
    let mut eligible = Vec::new();
    for (i, p) in d.margin.pools.iter().enumerate() {
        for (slot, o) in p.orders.iter().enumerate() {
            if o.active() && o.created < dispatch {
                eligible.push((o.sequence, i, slot))
            }
        }
    }
    eligible.sort_unstable();
    let mut depth = [UNIT; 2];
    for (_, i, slot) in eligible {
        release(d, i, slot, &mut depth, now)?;
    }
    Ok(())
}

#[cdk_rsx::dto]
pub struct MarginState {
    pub next_key: u64,
    pub mark: u64,
    pub fresh: bool,
    pub pools: Vec<MarginPool>,
    pub receipts: Vec<MarginReceipt>,
}

#[cdk_rsx::dto]
pub struct MarginReceipt {
    pub key: u64,
    pub op: u8,
    pub pool: u8,
    pub amount: u64,
    pub price: u64,
    pub extra: u64,
}

#[cdk_rsx::dto]
pub struct MarginPool {
    pub id: u8,
    pub cash: u64,
    pub sol: u64,
    pub free_cash: u64,
    pub free_sol: u64,
    pub cash_debt: u64,
    pub sol_debt: u64,
    pub equity: i64,
    pub health: u64,
    pub usage: u64,
    pub size: i64,
    pub entry: u64,
    pub realized: i64,
    pub unrealized: i64,
    pub fees: u64,
    pub episode: u64,
    pub liquidated: u64,
    pub recovered: u64,
    pub penalty: u64,
    pub written_off: u64,
    pub expected_loss: u64,
    pub trigger: u64,
    pub direction: u8,
    pub orders: Vec<MarginOrder>,
}

#[cdk_rsx::dto]
pub struct MarginOrder {
    pub key: u64,
    pub side: u8,
    pub protective: bool,
    pub market: bool,
    pub quantity: u64,
    pub bound: u64,
    pub filled: u64,
    pub remaining: u64,
    pub cancelled: u64,
    pub status: u8,
    pub reason: u8,
    pub created: u64,
}

#[cdk_rsx::dto]
pub struct MarginPreview {
    pub code: u8,
    pub capacity: u64,
    pub bound: u64,
    pub borrow_asset: u8,
    pub borrow: u64,
    pub projected_health: u64,
    pub direction: u8,
    pub trigger: u64,
}

fn view(d: &Data, who: Principal, now: u64) -> MarginState {
    let mark = d.markets[0].mark;
    let mut result = MarginState {
        next_key: 1,
        mark,
        fresh: fresh(d, now),
        pools: Vec::new(),
        receipts: Vec::new(),
    };
    let Ok(owner) = owner(d, who) else {
        return result;
    };
    let journal = &d.margin.journals[owner as usize - 1];
    result.next_key = journal.high + 1;
    for key in journal.high.saturating_sub(HISTORY as u64) + 1..=journal.high {
        let r = journal.recent[key as usize % HISTORY];
        result.receipts.push(MarginReceipt {
            key,
            op: r.op,
            pool: r.pool,
            amount: r.amount,
            price: r.price,
            extra: r.extra,
        });
    }
    for (i, p) in d
        .margin
        .pools
        .iter()
        .enumerate()
        .filter(|(_, p)| p.owner == owner)
    {
        let (direction, trigger) = risk::trigger(p);
        let c = p.collateral(mark);
        let debt = p.debts(mark);
        let usage = if debt == 0 {
            0
        } else if c == 0 {
            UNIT
        } else {
            div(debt, MAINTENANCE, c, true).min(UNIT)
        };
        let orders = p
            .orders
            .iter()
            .enumerate()
            .filter(|(_, o)| o.key != 0)
            .map(|(slot, o)| MarginOrder {
                key: o.key,
                side: o.side,
                protective: slot == 1,
                market: o.market == 1,
                quantity: o.quantity,
                bound: o.bound,
                filled: o.filled,
                remaining: o.remaining,
                cancelled: o.quantity - o.filled - o.remaining,
                status: o.status,
                reason: o.reason,
                created: o.created / SECOND,
            })
            .collect();
        result.pools.push(MarginPool {
            id: (i + 1) as u8,
            cash: p.cash,
            sol: p.sol,
            free_cash: p.available(0),
            free_sol: p.available(1),
            cash_debt: p.debt[0],
            sol_debt: p.debt[1],
            equity: p.equity(mark),
            health: p.health(mark),
            usage,
            size: p.size(),
            entry: p.entry,
            realized: p.realized,
            unrealized: pnl(p.size(), p.entry, mark),
            fees: p.fees,
            episode: p.episode,
            liquidated: p.liquidated / SECOND,
            recovered: p.recovered,
            penalty: p.penalty,
            written_off: p.written_off,
            expected_loss: p.expected_loss(mark),
            trigger,
            direction,
            orders,
        });
    }
    result
}

#[cdk_rsx::query]
fn margin_state() -> MarginState {
    let who = api::msg_caller();
    let now = api::time();
    crate::runtime::inspect(|d| view(d, who, now))
}

#[cdk_rsx::query]
fn margin_preview(pool: u8, side: u8, quantity: u64, limit: u64, slippage: u64) -> MarginPreview {
    let who = api::msg_caller();
    let now = api::time();
    crate::runtime::inspect(|d| {
        let attempt = || {
            let i = pool_index(d, owner(d, who)?, pool)?;
            let mut p = d.margin.pools[i];
            p.accrue(now)?;
            proposal(d, &p, side, quantity, limit, slippage, now)
        };
        attempt().unwrap_or_else(|code| MarginPreview {
            code,
            capacity: 0,
            bound: 0,
            borrow_asset: 0,
            borrow: 0,
            projected_health: 0,
            direction: 0,
            trigger: 0,
        })
    })
}

#[cdk_rsx::update]
fn margin_create(key: u64) -> u8 {
    crate::request(CREATE, 0, 0, key, 0, 0, 0)
}
#[cdk_rsx::update]
fn margin_fund(pool: u8, amount: u64, key: u64) -> u8 {
    crate::request(FUND, 0, 0, key, pool, amount, 0)
}
#[cdk_rsx::update]
fn margin_withdraw(pool: u8, amount: u64, key: u64) -> u8 {
    crate::request(WITHDRAW, 0, 0, key, pool, amount, 0)
}
#[cdk_rsx::update]
fn margin_repay(pool: u8, asset: u8, amount: u64, key: u64) -> u8 {
    crate::request(REPAY, 0, 0, key, pool, amount, asset.into())
}
#[cdk_rsx::update]
fn margin_open(pool: u8, side: u8, quantity: u64, limit: u64, slippage: u64, key: u64) -> u8 {
    if side > 1 {
        return 5;
    }
    crate::extended_request(BUY + side, 0, 0, key, pool, quantity, limit, slippage)
}
#[cdk_rsx::update]
fn margin_close(pool: u8, quantity: u64, limit: u64, key: u64) -> u8 {
    crate::request(CLOSE, 0, 0, key, pool, quantity, limit)
}
#[cdk_rsx::update]
fn margin_cancel(pool: u8, order_key: u64, key: u64) -> u8 {
    crate::request(CANCEL, 0, 0, key, pool, order_key, 0)
}

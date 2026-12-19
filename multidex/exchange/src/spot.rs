//! Orders move already credited claims between free and held balances.
//! All changes belong to one local Rechain decision. A failure discards
//! the projection, including the fees and order receipts of earlier slices.
use crate::{Action, state::*};
use cdk_rsx::{Principal, api};
use cdk_rsx_engine_nyxus::NyxusData;

mod query;
pub(crate) mod route;
#[cfg(test)]
mod tests;
mod units;

use units::{MAX_AMOUNT, cost, fees, hold};

const ORDERS: usize = 128;
const LIMIT: u8 = 0;
const IOC: u8 = 1;
const FOK: u8 = 2;
const POST: u8 = 3;
const BUY: u8 = 0;
const SELL: u8 = 1;
const RESTING: u8 = 1;
const FILLED: u8 = 2;
const CANCELLED: u8 = 3;
const EXPIRED: u8 = 4;
const KILLED: u8 = 5;
const REPLAY: u8 = 249;

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(PartialEq))]
struct Ticket {
    owner: u8,
    asset: u8,
    side: u8,
    kind: u8,
    status: u8,
    key: u64,
    route_peer: u64,
    created_ns: u64,
    deadline_ns: u64,
    price: u128,
    amount: u128,
    filled: u128,
    gross: u128,
    fee: u128,
    held: u128,
}

impl Ticket {
    fn remaining(&self) -> u128 {
        self.amount - self.filled
    }

    fn past(&self, now: u64) -> bool {
        self.deadline_ns != 0 && now >= self.deadline_ns
    }

    fn input(&self) -> usize {
        if self.side == BUY {
            0
        } else {
            self.asset as usize
        }
    }

    fn output(&self) -> usize {
        if self.side == BUY {
            self.asset as usize
        } else {
            0
        }
    }

    fn crosses(&self, maker: &Self) -> bool {
        maker.status == RESTING
            && self.asset == maker.asset
            && self.side != maker.side
            && if self.side == BUY {
                maker.price <= self.price
            } else {
                maker.price >= self.price
            }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
#[cfg_attr(test, derive(PartialEq))]
struct Execution {
    maker: u16,
    taker: u16,
    amount: u128,
    price: u128,
    gross: u128,
    at_ns: u64,
}

// Each fill exhausts at least one of its two tickets. Their slots are never
// reused, so an equally sized execution log can retain every receipt. One
// global sequence supplies the price-time tie breaker even at equal IC times.
#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
#[cfg_attr(test, derive(PartialEq))]
pub(crate) struct Books {
    count: u16,
    fills: u16,
    orders: [Ticket; ORDERS],
    trades: [Execution; ORDERS],
}
impl Default for Books {
    fn default() -> Self {
        Self {
            count: 0,
            fills: 0,
            orders: [Ticket::default(); ORDERS],
            trades: [Execution::default(); ORDERS],
        }
    }
}

impl Books {
    // Order receipts can change. Published fills are append-only.
    pub(crate) fn install(&mut self, next: &Self) {
        let end = next.count as usize;
        self.orders[..end].copy_from_slice(&next.orders[..end]);
        let added = self.fills as usize..next.fills as usize;
        self.trades[added.clone()].copy_from_slice(&next.trades[added]);
        self.count = next.count;
        self.fills = next.fills;
    }

    fn orders(&self) -> &[Ticket] {
        &self.orders[..self.count as usize]
    }
    fn lookup(&self, id: u8, key: u64) -> Option<usize> {
        self.orders()
            .iter()
            .position(|t| t.owner == id && t.key == key)
    }
}

pub(crate) fn used(d: &Data, id: u8, key: u64) -> bool {
    d.books.lookup(id, key).is_some()
}

fn add_free(d: &mut Data, id: u8, asset: usize, amount: u128) -> Result<(), u8> {
    let p = d.user_mut(id);
    let next = p.free[asset].checked_add(amount).ok_or(5u8)?;
    let total = next
        .checked_add(p.held[asset])
        .and_then(|v| v.checked_add(p.locked[asset]))
        .ok_or(5u8)?;
    if total > MAX_AMOUNT {
        return Err(5);
    }
    p.free[asset] = next;
    Ok(())
}

// Only this ticket's collateral may move. Settlement removes spent atoms
// first, retains a newly rounded hold for the remainder and refunds the rest.
fn resize(d: &mut Data, t: &mut Ticket, keep: u128, spent: u128) -> Result<(), u8> {
    let released = t.held.checked_sub(keep).ok_or(251u8)?;
    let refund = released.checked_sub(spent).ok_or(251u8)?;
    // A refund is a reclassification of the same claim. New-credit
    // limits must never prevent an owner from cancelling an older order.
    let p = d.user_mut(t.owner);
    let slot = t.input();
    p.held[slot] = p.held[slot].checked_sub(released).ok_or(251u8)?;
    p.free[slot] = p.free[slot].checked_add(refund).ok_or(251u8)?;
    t.held = keep;
    Ok(())
}

fn close(d: &mut Data, i: usize, status: u8) -> Result<(), u8> {
    let mut t = d.books.orders[i];
    resize(d, &mut t, 0, 0)?;
    t.status = status;
    d.books.orders[i] = t;
    Ok(())
}

pub(crate) fn sweep(d: &mut Data, now: u64) -> Result<(), u8> {
    for i in 0..d.books.count as usize {
        let t = &d.books.orders[i];
        if t.status == RESTING && t.past(now) {
            close(d, i, EXPIRED)?;
        }
    }
    Ok(())
}

fn settle_party(d: &mut Data, i: usize, amount: u128, gross: u128, fee: u128) -> Result<(), u8> {
    let mut t = d.books.orders[i];
    t.filled = t
        .filled
        .checked_add(amount)
        .filter(|v| *v <= t.amount)
        .ok_or(251u8)?;
    t.gross = t.gross.checked_add(gross).ok_or(5u8)?;
    t.fee = t.fee.checked_add(fee).ok_or(5u8)?;
    let (spent, received) = if t.side == BUY {
        (gross.checked_add(fee).ok_or(5u8)?, amount)
    } else {
        (amount, gross.checked_sub(fee).ok_or(251u8)?)
    };
    let keep = hold(t.asset, t.side, t.remaining(), t.price)?;
    resize(d, &mut t, keep, spent)?;
    add_free(d, t.owner, t.output(), received)?;
    if t.filled == t.amount {
        t.status = FILLED;
    }
    d.books.orders[i] = t;
    Ok(())
}

fn settle(d: &mut Data, slice: Execution) -> Result<(), u8> {
    let (maker, taker, vault, treasury) = fees(slice.gross);
    settle_party(d, slice.maker as usize, slice.amount, slice.gross, maker)?;
    settle_party(d, slice.taker as usize, slice.amount, slice.gross, taker)?;
    d.vault[0] = d.vault[0].checked_add(vault).ok_or(5u8)?;
    d.treasury[0] = d.treasury[0].checked_add(treasury).ok_or(5u8)?;
    let log = d.books.trades.get_mut(d.books.fills as usize).ok_or(7u8)?;
    *log = slice;
    d.books.fills += 1;
    Ok(())
}

fn clean_remainder(d: &mut Data, i: usize) -> Result<(), u8> {
    let t = d.books.orders[i];
    if t.status == RESTING && cost(t.asset, t.remaining(), t.price)?.0 == 0 {
        // An atomically unpayable tail cannot stand at the head of the book.
        close(d, i, CANCELLED)?;
    }
    Ok(())
}

fn execute(d: &mut Data, mut order: Ticket) -> Result<(), u8> {
    let i = d.books.count as usize;
    if i >= ORDERS {
        return Err(7);
    }
    let balance = d.user(order.owner).free[order.input()];
    if balance < order.held {
        return Err(6);
    }
    let mut makers: Vec<_> = d
        .books
        .orders()
        .iter()
        .enumerate()
        .filter_map(|(j, m)| order.crosses(m).then_some(j))
        .collect();
    makers.sort_unstable_by_key(|&j| {
        let p = d.books.orders[j].price;
        (if order.side == BUY { p } else { u128::MAX - p }, j)
    });
    let mut remaining = order.amount;
    let mut plan = Vec::new();
    let mut self_cross = Vec::new();
    let mut dust = false;
    // The full plan, including all rounding, precedes any FOK side effects.
    // Every resting maker has already reserved its own worst-case debit.
    if order.kind != POST {
        for &j in &makers {
            let maker = &d.books.orders[j];
            if maker.owner == order.owner {
                self_cross.push(j);
                continue;
            }
            let amount = remaining.min(maker.remaining());
            let gross = cost(order.asset, amount, maker.price)?.0;
            if gross == 0 {
                dust = true;
                break;
            }
            plan.push(Execution {
                maker: j as u16,
                taker: i as u16,
                amount,
                price: maker.price,
                gross,
                at_ns: order.created_ns,
            });
            remaining -= amount;
            if remaining == 0 {
                break;
            }
        }
    }
    let kill = (order.kind == POST && !makers.is_empty()) || (order.kind == FOK && remaining != 0);
    if kill {
        // Keep the terminal outcome to make a lost reply safe to retry.
        order.status = KILLED;
        order.held = 0;
    } else {
        let user = d.user_mut(order.owner);
        user.free[order.input()] = balance - order.held;
        let held = &mut user.held[order.input()];
        *held = held.checked_add(order.held).ok_or(5u8)?;
    }
    d.books.orders[i] = order;
    d.books.count += 1;
    if kill {
        return Ok(());
    }
    for j in self_cross {
        close(d, j, CANCELLED)?;
    }
    for slice in plan {
        settle(d, slice)?;
        clean_remainder(d, slice.maker as usize)?;
    }
    if remaining > 0 && (order.kind == IOC || dust) {
        close(d, i, CANCELLED)?;
    } else {
        clean_remainder(d, i)?;
    }
    Ok(())
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    let owner = d.seat(a.who).ok_or(4u8)?;
    if a.key == 0 {
        return Err(5);
    }
    let prior = d.books.lookup(owner, a.key);
    if a.op == 11 {
        let i = prior.ok_or(8u8)?;
        let t = d.books.orders[i];
        return match t.status {
            RESTING => close(d, i, if t.past(a.when) { EXPIRED } else { CANCELLED }),
            CANCELLED | EXPIRED => Err(REPLAY),
            _ => Err(13),
        };
    }
    let kind = match a.op {
        10 => LIMIT,
        12 => IOC,
        13 => FOK,
        14 => POST,
        _ => return Err(5),
    };
    if let Some(i) = prior {
        let t = &d.books.orders[i];
        let same = t.route_peer == 0
            && (t.asset, t.side, t.kind, t.amount, t.price, t.deadline_ns)
                == (a.asset, a.side, kind, a.amount, a.price, a.extra);
        return Err(if same { REPLAY } else { 10 });
    }
    if d.paused {
        return Err(3);
    }
    if a.asset == 0 || a.asset as usize >= ASSETS {
        return Err(2);
    }
    if a.extra != 0 && a.when >= a.extra {
        return Err(12);
    }
    let held = units::admit(a.asset, a.side, a.amount, a.price)?;
    sweep(d, a.when)?;
    execute(
        d,
        Ticket {
            owner,
            asset: a.asset,
            side: a.side,
            kind,
            status: RESTING,
            key: a.key,
            amount: a.amount,
            price: a.price,
            held,
            created_ns: a.when,
            deadline_ns: a.extra,
            ..Ticket::default()
        },
    )
}

#[cdk_rsx::update]
fn order(
    asset: u8,
    key: u64,
    side: u8,
    amount: u128,
    price: u128,
    kind: u8,
    deadline_ns: u64,
) -> u8 {
    let op = match kind {
        LIMIT => 10,
        IOC => 12,
        FOK => 13,
        POST => 14,
        _ => return 5,
    };
    crate::request(Action {
        asset,
        side,
        amount,
        price,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), op, key)
    })
}

#[cdk_rsx::update]
fn cancel(key: u64) -> u8 {
    crate::request(Action::new(api::msg_caller(), 11, key))
}

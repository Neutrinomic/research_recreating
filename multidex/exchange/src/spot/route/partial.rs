//! An opt-in sale and purchase in one local journal record. Walk once for
//! the maximum sale budget, then minimize the source for the chosen output.
//! No previous cash, reserved funds or future credit can extend that budget.
use super::direct::PlannedFill;
use super::*;
use crate::{engine, root, venue::memory::current::Partial};
use std::ops::Bound::{Excluded, Included};

#[cfg(test)]
mod tests;

const PAIR: u8 = 6;
const DEPTH: u8 = 1;
const ABSOLUTE: u8 = 2;
const RATE: u8 = 3;
const OWN: u8 = 4;
const DUST: u8 = 5;

// The journal has one frozen Action wire type. Only op 1 uses the two
// configuration fields as identities. In op 28 the otherwise vacant
// minter slot carries a tagged, exact 128-bit minimum. It is never a
// principal for authorization, routing, or the public interface.
#[allow(clippy::too_many_arguments)]
pub(crate) fn action(
    who: Principal,
    source: u8,
    target: u8,
    sell_key: u64,
    buy_key: u64,
    requested: u128,
    floor: u128,
    cap: u128,
    absolute: u128,
    full: u128,
    deadline_ns: u64,
) -> Action {
    let mut field = [0u8; 19];
    field[..2].copy_from_slice(b"M1");
    field[2..18].copy_from_slice(&full.to_be_bytes());
    field[18] = 0x7f;
    Action {
        asset: source,
        side: target,
        index: buy_key,
        amount: requested,
        price: floor,
        target_price: cap,
        target_amount: absolute,
        minter: Principal::from_slice(&field),
        extra: deadline_ns,
        ..Action::new(who, 28, sell_key)
    }
}

fn full_minimum(a: &Action) -> Option<u128> {
    let field = a.minter.as_slice();
    if a.op != 28
        || a.peer != Principal::anonymous()
        || field.len() != 19
        || &field[..2] != b"M1"
        || field[18] != 0x7f
    {
        return None;
    }
    Some(u128::from_be_bytes(field[2..18].try_into().ok()?))
}

impl Partial {
    pub(crate) fn matches(&self, a: &Action) -> bool {
        self.source == a.asset
            && self.target == a.side
            && self.buy_key == a.index
            && self.requested == a.amount
            && self.floor == a.price
            && self.cap == a.target_price
            && self.absolute == a.target_amount
            && Some(self.full) == full_minimum(a)
            && self.deadline_ns == a.extra
    }

    fn accepts_rate(&self, sold: u128, received: u128) -> Result<bool, u8> {
        // Compare both full-width cross products without truncation. For
        // sold <= requested the rounded quotient is bounded by full.
        let (q, rem) = units::scaled(self.full, sold, self.requested)?;
        Ok(received > q || (!rem && received == q))
    }
}

fn empty() -> Leg {
    Leg {
        slices: Vec::new(),
        gross: 0,
        fee: 0,
    }
}

impl Leg {
    fn append(&mut self, fill: Execution) -> Result<(), u8> {
        self.gross = self.gross.checked_add(fill.gross).ok_or(5u8)?;
        self.fee = self.fee.checked_add(fees(fill.gross).1).ok_or(5u8)?;
        self.slices.push(fill);
        Ok(())
    }

    fn preview(&self) -> Vec<PlannedFill> {
        self.slices
            .iter()
            .map(|f| PlannedFill {
                amount: f.amount,
                price: f.price,
                gross: f.gross,
                fee: fees(f.gross).1,
            })
            .collect()
    }
}

// For a terminal ask with debit above the remaining budget, invert the
// per-maker fee floor, then the gross floor. The strict upper bound on
// quantity is (G+1)*scale/price, including when exactly divisible.
fn affordable(asset: u8, budget: u128, price: u128) -> Result<u128, u8> {
    let n = budget.checked_add(1).ok_or(5u8)?;
    let (qty, rem) = units::scaled(n - n / 1001, units::scale(asset)?, price)?;
    qty.checked_sub(u128::from(!rem)).ok_or(251)
}

fn walk(d: &Data, t: &Ticket, taker: u16, mut budget: u128) -> Result<(Leg, u128, u8), u8> {
    let mut leg = empty();
    let mut qty = 0;
    let limit = if t.side == BUY { MAX_AMOUNT } else { t.amount };
    let mut reason = DEPTH;
    for (j, m) in depth(d, t) {
        if qty == limit || (t.side == BUY && budget == 0) {
            break;
        }
        if m.owner == t.owner {
            reason = OWN;
            break;
        }
        let mut amount = m.remaining().min(limit - qty);
        let mut gross = cost(t.asset, amount, m.price)?.0;
        let trim = t.side == BUY && gross.checked_add(fees(gross).1).ok_or(5u8)? > budget;
        if trim {
            amount = affordable(t.asset, budget, m.price)?;
            if amount == 0 {
                break;
            }
            gross = cost(t.asset, amount, m.price)?.0;
        }
        if gross == 0 {
            reason = DUST;
            break;
        }
        if t.side == BUY {
            budget = budget
                .checked_sub(gross)
                .and_then(|b| b.checked_sub(fees(gross).1))
                .ok_or(251u8)?;
        }
        qty = qty
            .checked_add(amount)
            .filter(|q| *q <= limit)
            .ok_or(251u8)?;
        leg.append(Execution {
            maker: j as u16,
            taker,
            amount,
            price: m.price,
            gross,
            at_ns: t.created_ns,
        })?;
        if trim {
            break;
        }
    }
    Ok((leg, qty, reason))
}

// A whole bid that pays exactly the remainder can still be trimmed.
// Reprice its single slice, never subdivide a maker to obtain a lower fee.
fn minimum_sale(asset: u8, max_sale: Leg, mut needed: u128) -> Result<(Leg, u128), u8> {
    let mut sale = empty();
    let mut sold = 0u128;
    for mut fill in max_sale.slices {
        let net = fill.gross - fees(fill.gross).1;
        if net >= needed {
            let gross = needed.checked_add((needed - 1) / 999).ok_or(5u8)?;
            let (q, rem) = units::scaled(gross, units::scale(asset)?, fill.price)?;
            fill.amount = q
                .checked_add(u128::from(rem))
                .filter(|n| *n <= fill.amount)
                .ok_or(251u8)?;
            fill.gross = cost(asset, fill.amount, fill.price)?.0;
        }
        sold = sold.checked_add(fill.amount).ok_or(5u8)?;
        sale.append(fill)?;
        if net >= needed {
            return Ok((sale, sold));
        }
        needed -= net;
    }
    Err(251)
}

struct Plan {
    sell: Ticket,
    buy: Ticket,
    receipt: Partial,
    legs: Option<(Leg, Leg)>,
}

fn plan_pair(d: &Data, a: &Action) -> Result<Plan, u8> {
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.asset == 0
        || a.side == 0
        || a.asset == a.side
        || !engine::eligible(d, a)
        || !d.configured(0)
        || !d.configured(a.side)
        || d.mint[0] == a.who
        || d.mint[a.side as usize] == a.who
    {
        return Err(2);
    }
    let owner = d.seat(a.who).ok_or(4u8)?;
    if d.paused {
        return Err(3);
    }
    if a.when >= a.extra {
        return Err(12);
    }
    let full = full_minimum(a).ok_or(5u8)?;
    if a.when == 0
        || a.price == 0
        || a.target_price == 0
        || [a.amount, a.target_amount, full]
            .into_iter()
            .any(|n| !(1..=MAX_AMOUNT).contains(&n))
    {
        return Err(5);
    }
    if d.books.count as usize + 2 > ORDERS {
        return Err(7);
    }
    if d.user(owner).free[a.asset as usize] < a.amount {
        return Err(6);
    }
    let mut p = Plan {
        sell: Ticket {
            kind: PAIR,
            ..terms(owner, a, SELL)
        },
        buy: Ticket {
            kind: PAIR,
            amount: 0,
            ..terms(owner, a, BUY)
        },
        receipt: Partial {
            source: a.asset,
            target: a.side,
            buy_key: a.index,
            requested: a.amount,
            floor: a.price,
            cap: a.target_price,
            absolute: a.target_amount,
            full,
            deadline_ns: a.extra,
            created_ns: a.when,
            status: KILLED,
            ..Default::default()
        },
        legs: None,
    };
    let (maximum, _, stop) = walk(d, &p.sell, d.books.count, 0)?;
    let budget = maximum.gross - maximum.fee;
    if budget == 0 {
        p.receipt.reason = stop;
        return Ok(p);
    }
    let (purchase, received, stop) = walk(d, &p.buy, d.books.count + 1, budget)?;
    if received == 0 {
        p.receipt.reason = stop;
        return Ok(p);
    }
    if received < p.receipt.absolute {
        p.receipt.reason = ABSOLUTE;
        return Ok(p);
    }
    let debit = purchase.gross.checked_add(purchase.fee).ok_or(5u8)?;
    let (sale, sold) = minimum_sale(a.asset, maximum, debit)?;
    if !p.receipt.accepts_rate(sold, received)? {
        p.receipt.reason = RATE;
        return Ok(p);
    }
    p.buy.amount = received;
    p.receipt = Partial {
        status: FILLED,
        sold,
        received,
        sale_gross: sale.gross,
        sale_fee: sale.fee,
        buy_gross: purchase.gross,
        buy_fee: purchase.fee,
        residual: (sale.gross - sale.fee).checked_sub(debit).ok_or(251u8)?,
        ..p.receipt
    };
    p.legs = Some((sale, purchase));
    Ok(p)
}

// Called only on a private projection. A late maker, fee or balance
// failure discards both tickets, every fill and the corresponding fees.
fn settle(d: &mut Data, p: Plan) -> Result<Partial, u8> {
    let Plan {
        sell,
        buy,
        mut receipt,
        legs,
    } = p;
    let i = d.books.count as usize;
    d.books.orders[i] = sell;
    d.books.orders[i + 1] = buy;
    d.books.count += 2;
    if let Some((sale, purchase)) = legs {
        let free = &mut d.user_mut(sell.owner).free[sell.input()];
        *free = free.checked_sub(receipt.sold).ok_or(251u8)?;
        add_free(d, sell.owner, buy.output(), receipt.received)?;
        add_free(d, sell.owner, 0, receipt.residual)?;
        receipt.first_fill = d.working_fills() + 1;
        commit_leg(d, i, sale)?;
        receipt.last_sale = d.working_fills();
        commit_leg(d, i + 1, purchase)?;
        receipt.last_fill = d.working_fills();
    }
    Ok(receipt)
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<Partial, u8> {
    if a.key == 0 || a.index == 0 || a.key == a.index {
        return Err(5);
    }
    for key in [a.key, a.index] {
        if d.transfer(a.who, key).is_some() || d.seat(a.who).is_some_and(|id| used(d, id, key)) {
            return Err(10);
        }
    }
    sweep(d, a.when)?;
    settle(d, plan_pair(d, a)?)
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct PartialSwap {
    pub code: u8,
    pub sell_key: u64,
    pub source: u8,
    pub target: u8,
    pub buy_key: u64,
    pub requested: u128,
    pub floor: u128,
    pub cap: u128,
    pub absolute: u128,
    pub full: u128,
    pub deadline_ns: u64,
    pub created_ns: u64,
    pub status: u8,
    pub reason: u8,
    pub sold: u128,
    pub received: u128,
    pub sale_gross: u128,
    pub sale_fee: u128,
    pub buy_gross: u128,
    pub buy_fee: u128,
    pub residual: u128,
    pub first_fill: u64,
    pub last_sale: u64,
    pub last_fill: u64,
    pub free_source: u128,
    pub free_target: u128,
    pub free_quote: u128,
    pub sale_plan: Vec<PlannedFill>,
    pub buy_plan: Vec<PlannedFill>,
}

impl Partial {
    fn view(self, sell_key: u64) -> PartialSwap {
        PartialSwap {
            sell_key,
            source: self.source,
            target: self.target,
            buy_key: self.buy_key,
            requested: self.requested,
            floor: self.floor,
            cap: self.cap,
            absolute: self.absolute,
            full: self.full,
            deadline_ns: self.deadline_ns,
            created_ns: self.created_ns,
            status: self.status,
            reason: self.reason,
            sold: self.sold,
            received: self.received,
            sale_gross: self.sale_gross,
            sale_fee: self.sale_fee,
            buy_gross: self.buy_gross,
            buy_fee: self.buy_fee,
            residual: self.residual,
            first_fill: self.first_fill,
            last_sale: self.last_sale,
            last_fill: self.last_fill,
            ..Default::default()
        }
    }
}

#[cdk_rsx::dto]
pub struct PartialPage {
    pub owner: Principal,
    pub revision: u64,
    pub items: Vec<PartialSwap>,
    pub more: bool,
}

#[cdk_rsx::update]
fn partial_swap(
    source: u8,
    target: u8,
    sell_key: u64,
    buy_key: u64,
    requested: u128,
    floor: u128,
    cap: u128,
    absolute: u128,
    full: u128,
    deadline_ns: u64,
) -> u8 {
    crate::request(action(
        api::msg_caller(),
        source,
        target,
        sell_key,
        buy_key,
        requested,
        floor,
        cap,
        absolute,
        full,
        deadline_ns,
    ))
}

fn preview(mut work: Box<Data>, a: &Action, mask: u64) -> Result<PartialSwap, u8> {
    let expiry = Action {
        index: mask,
        when: a.when,
        ..Action::new(Principal::management_canister(), 24, 0)
    };
    match work.books_expire(&expiry) {
        Ok(()) | Err(REPLAY) => (),
        Err(code) => return Err(code),
    }
    if work.books.count as usize + 2 > ORDERS {
        work = work.packed();
    }
    let plan = plan_pair(&work, a)?;
    let free = &work.user(plan.sell.owner).free;
    let mut quote = plan.receipt.view(0);
    quote.free_source = free[a.asset as usize];
    quote.free_target = free[a.side as usize];
    quote.free_quote = free[0];
    if let Some((sale, buy)) = &plan.legs {
        quote.sale_plan = sale.preview();
        quote.buy_plan = buy.preview();
        // Preflight maker credits and fee limits on this same disposable
        // image. Neither the simulated fill IDs nor the image escape.
        settle(&mut work, plan)?;
    }
    Ok(quote)
}

#[cdk_rsx::query]
fn partial_quote(
    source: u8,
    target: u8,
    requested: u128,
    floor: u128,
    cap: u128,
    absolute: u128,
    full: u128,
    deadline_ns: u64,
) -> PartialSwap {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return PartialSwap {
            code: 1,
            ..Default::default()
        };
    }
    let mut a = action(
        who,
        source,
        target,
        0,
        0,
        requested,
        floor,
        cap,
        absolute,
        full,
        deadline_ns,
    );
    a.when = api::time();
    root::read(|app| {
        let venue = app.venue();
        Ok(venue
            .quote_book(&a, preview)?
            .unwrap_or_else(|code| PartialSwap {
                code,
                ..Default::default()
            }))
    })
}

#[cdk_rsx::query]
fn partial_status(sell_key: u64) -> PartialSwap {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue().inspect_partial(|d, rows| {
            d.seat(who)
                .and_then(|owner| rows.get(&(owner, sell_key)))
                .map(|r| r.view(sell_key))
                .unwrap_or(PartialSwap {
                    code: 8,
                    ..Default::default()
                })
        })
    })
}

#[cdk_rsx::query]
fn partial_page(after: u64, limit: u8) -> PartialPage {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue().inspect_partial(|d, rows| {
            let Some(owner) = d.seat(who) else {
                return PartialPage {
                    owner: who,
                    revision: 0,
                    items: Vec::new(),
                    more: false,
                };
            };
            let mut it = rows.range((Excluded((owner, after)), Included((owner, u64::MAX))));
            let items = it
                .by_ref()
                .take(usize::from(limit.clamp(1, 64)))
                .map(|(&(_, key), r)| r.view(key))
                .collect();
            PartialPage {
                owner: who,
                revision: d.revision,
                items,
                more: it.next().is_some(),
            }
        })
    })
}

// Compaction retires both adjacent tickets and the entire working fill
// suffix together. After check_shape, audit that suffix in linear time.
impl Data {
    pub(crate) fn check_partial_receipts(
        &self,
        through: u64,
        lookup: impl Fn(u8, u64) -> Option<Partial>,
    ) -> bool {
        let mut ranges = [(0u64, 0u64); ORDERS];
        let orders = self.books.orders();
        for (i, fill) in self.books.trades[..self.books.fills as usize]
            .iter()
            .enumerate()
        {
            let j = fill.taker as usize;
            if orders[j].kind != PAIR {
                continue;
            }
            let id = through + i as u64 + 1;
            let range = &mut ranges[j];
            if range.0 == 0 {
                range.0 = id;
            } else if range.1 + 1 != id {
                return false;
            }
            range.1 = id;
        }
        let mut i = 0;
        while i < orders.len() {
            let s = &orders[i];
            if s.kind != PAIR {
                i += 1;
                continue;
            }
            let Some(b) = orders.get(i + 1) else {
                return false;
            };
            let Some(r) = lookup(s.owner, s.key) else {
                return false;
            };
            if b.kind != PAIR
                || s.owner != b.owner
                || s.side != SELL
                || b.side != BUY
                || s.key == b.key
                || s.route_peer != b.key
                || b.route_peer != s.key
                || r.buy_key != b.key
                || s.asset == b.asset
                || s.asset == 0
                || b.asset == 0
                || !self.configured(s.asset)
                || !self.configured(b.asset)
                || r.created_ns == 0
                || r.created_ns >= r.deadline_ns
                || r.floor == 0
                || r.cap == 0
                || [r.requested, r.absolute, r.full]
                    .into_iter()
                    .any(|n| !(1..=MAX_AMOUNT).contains(&n))
                || [s, b].iter().any(|t| {
                    t.held != 0
                        || t.created_ns != r.created_ns
                        || t.deadline_ns != r.deadline_ns
                        || t.status != r.status
                })
                || (s.asset, s.amount, s.price, s.filled, s.gross, s.fee)
                    != (
                        r.source,
                        r.requested,
                        r.floor,
                        r.sold,
                        r.sale_gross,
                        r.sale_fee,
                    )
                || (b.asset, b.amount, b.price, b.filled, b.gross, b.fee)
                    != (
                        r.target,
                        r.received,
                        r.cap,
                        r.received,
                        r.buy_gross,
                        r.buy_fee,
                    )
                || ranges[i] != (r.first_fill, r.last_sale)
            {
                return false;
            }
            let valid = match r.status {
                FILLED => {
                    r.reason == 0
                        && r.first_fill != 0
                        && r.last_sale < r.last_fill
                        && ranges[i + 1] == (r.last_sale + 1, r.last_fill)
                        && (1..=r.requested).contains(&r.sold)
                        && (r.absolute..=MAX_AMOUNT).contains(&r.received)
                        && r.accepts_rate(r.sold, r.received) == Ok(true)
                        && r.buy_gross > 0
                        && r.sale_gross > 0
                        && r.sale_gross
                            .checked_sub(r.sale_fee)
                            .and_then(|n| n.checked_sub(r.buy_gross))
                            .and_then(|n| n.checked_sub(r.buy_fee))
                            == Some(r.residual)
                }
                KILLED => {
                    (DEPTH..=DUST).contains(&r.reason)
                        && ranges[i + 1] == (0, 0)
                        && (r.first_fill, r.last_sale, r.last_fill) == (0, 0, 0)
                        && [
                            r.sold,
                            r.received,
                            r.sale_gross,
                            r.sale_fee,
                            r.buy_gross,
                            r.buy_fee,
                            r.residual,
                        ]
                        .iter()
                        .all(|n| *n == 0)
                }
                _ => false,
            };
            if !valid {
                return false;
            }
            i += 2;
        }
        true
    }
}

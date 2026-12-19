//! One local, fee-inclusive exchange with ckUSDC. The order and receipt
//! are installed only after the complete walk passes every authorization.
use super::*;
use crate::{engine, root, venue::memory::current::Direct};
use std::ops::Bound::{Excluded, Included};

#[cfg(test)]
mod tests;

const PARTIAL_DIRECT: u8 = 4;
const EXACT_DIRECT: u8 = 5;
const DEPTH: u8 = 1;
const MINIMUM: u8 = 2;
const SELF_CROSS: u8 = 3;
const DUST: u8 = 4;

impl Data {
    pub(crate) fn working_fills(&self) -> u64 {
        u64::from(self.books.fills)
    }

    // Called after archive shape validation. A compaction retires all
    // executions and every terminal ticket together, so a working swap
    // can reference only this bounded suffix of the execution log.
    pub(crate) fn check_direct_receipts(
        &self,
        through: u64,
        lookup: impl Fn(u8, u64) -> Option<Direct>,
    ) -> bool {
        let mut ranges = [(0u64, 0u64); ORDERS];
        for (i, fill) in self.books.trades[..self.books.fills as usize]
            .iter()
            .enumerate()
        {
            let range = &mut ranges[fill.taker as usize];
            let id = through + i as u64 + 1;
            if range.0 == 0 {
                range.0 = id;
            }
            range.1 = id;
        }
        self.books.orders().iter().enumerate().all(|(i, t)| {
            if !matches!(t.kind, PARTIAL_DIRECT | EXACT_DIRECT) {
                return true;
            }
            let Some(r) = lookup(t.owner, t.key) else {
                return false;
            };
            r.exact == (t.kind == EXACT_DIRECT)
                && r.asset == t.asset
                && r.side == t.side
                && r.limit == t.price
                && r.created_ns == t.created_ns
                && r.deadline_ns == t.deadline_ns
                && r.status == t.status
                && r.base == t.filled
                && r.gross == t.gross
                && r.fee == t.fee
                && t.held == 0
                && (r.first_fill, r.last_fill) == ranges[i]
                && t.amount
                    == if r.side == SELL {
                        r.input
                    } else if r.exact {
                        r.target
                    } else {
                        r.base
                    }
                && match r.status {
                    FILLED => {
                        r.reason == 0
                            && r.first_fill != 0
                            && r.base > 0
                            && (!r.exact || r.target == r.base)
                            && if r.side == BUY {
                                r.base >= r.minimum
                                    && r.gross.checked_add(r.fee).is_some_and(|n| n <= r.input)
                            } else {
                                r.base <= r.input
                                    && r.gross.checked_sub(r.fee).is_some_and(|n| n >= r.minimum)
                            }
                    }
                    KILLED => {
                        (DEPTH..=DUST).contains(&r.reason)
                            && r.first_fill == 0
                            && r.base == 0
                            && r.gross == 0
                            && r.fee == 0
                    }
                    _ => false,
                }
        })
    }
}

impl Direct {
    pub(crate) fn matches(&self, a: &Action) -> bool {
        self.asset == a.asset
            && self.side == a.side
            && u64::from(self.exact) == a.index
            && self.input == a.amount
            && self.limit == a.price
            && self.minimum == a.target_amount
            && self.deadline_ns == a.extra
    }

    fn from_action(a: &Action) -> Self {
        Self {
            asset: a.asset,
            side: a.side,
            exact: a.index == 1,
            input: a.amount,
            limit: a.price,
            minimum: a.target_amount,
            deadline_ns: a.extra,
            created_ns: a.when,
            ..Default::default()
        }
    }

    fn movement(&self) -> (u128, u128) {
        if self.side == BUY {
            (
                self.gross.checked_add(self.fee).expect("authorized debit"),
                self.base,
            )
        } else {
            (
                self.base,
                self.gross.checked_sub(self.fee).expect("authorized net"),
            )
        }
    }

    fn view(self, key: u64) -> DirectSwap {
        let (spent, received) = self.movement();
        DirectSwap {
            code: 0,
            key,
            asset: self.asset,
            side: self.side,
            exact: self.exact,
            input: self.input,
            limit: self.limit,
            minimum: self.minimum,
            deadline_ns: self.deadline_ns,
            created_ns: self.created_ns,
            status: self.status,
            reason: self.reason,
            base: self.base,
            gross: self.gross,
            fee: self.fee,
            target: self.target,
            spent,
            received,
            remaining: self.input.checked_sub(spent).expect("authorized input"),
            first_fill: self.first_fill,
            last_fill: self.last_fill,
            plan: Vec::new(),
            free_input: 0,
            free_output: 0,
        }
    }
}

struct Plan {
    order: Ticket,
    receipt: Direct,
    leg: Option<Leg>,
}

// A quote has no key and no write. The caller has already projected all
// due hard deadlines and wallet cutoffs on the same book used for the walk.
fn plan_direct(d: &Data, a: &Action) -> Result<Plan, u8> {
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.asset == 0 || !engine::eligible(d, a) || !d.configured(0) || d.mint[0] == a.who {
        return Err(2);
    }
    let owner = d.seat(a.who).ok_or(4u8)?;
    if d.paused {
        return Err(3);
    }
    if a.when >= a.extra {
        return Err(12);
    }
    if a.side > SELL
        || a.index > 1
        || a.price == 0
        || !(1..=MAX_AMOUNT).contains(&a.amount)
        || !(1..=MAX_AMOUNT).contains(&a.target_amount)
    {
        return Err(5);
    }
    if d.books.count as usize >= ORDERS {
        return Err(7);
    }

    let mut r = Direct::from_action(a);
    let mut t = Ticket {
        owner,
        key: a.key,
        asset: r.asset,
        side: r.side,
        price: r.limit,
        kind: if r.exact {
            EXACT_DIRECT
        } else {
            PARTIAL_DIRECT
        },
        status: KILLED,
        created_ns: r.created_ns,
        deadline_ns: r.deadline_ns,
        ..Default::default()
    };
    if d.user(owner).free[t.input()] < r.input {
        return Err(6);
    }
    let buy = r.side == BUY;
    let budget_walk = buy && !r.exact;
    r.target = if !buy {
        r.input
    } else if r.exact {
        units::affordable(r.asset, r.input, r.limit)?
    } else {
        0
    };
    if r.target > MAX_AMOUNT {
        return Err(5);
    }
    t.amount = r.target;
    let mut leg = Leg {
        slices: Vec::new(),
        gross: 0,
        fee: 0,
    };
    let mut remaining = r.input;
    let mut filled = 0u128;
    let mut stopped = if !budget_walk && r.target == 0 {
        DUST
    } else {
        DEPTH
    };
    for (j, m) in depth(d, &t) {
        if remaining == 0 || (!budget_walk && filled == r.target) {
            break;
        }
        // Never skip an earlier maker to trade around our own funds.
        if m.owner == owner {
            stopped = SELF_CROSS;
            break;
        }
        let mut amount = m.remaining();
        if !budget_walk {
            amount = amount.min(r.target - filled);
        }
        let mut gross = cost(r.asset, amount, m.price)?.0;
        // Test the actual debit of a whole maker before conservatively
        // shrinking the final slice. Reserve ceilings are not trade fees.
        let shrink = buy && gross.checked_add(fees(gross).1).ok_or(5u8)? > remaining;
        if shrink {
            amount = amount.min(units::affordable(r.asset, remaining, m.price)?);
            gross = cost(r.asset, amount, m.price)?.0;
        }
        if amount == 0 || gross == 0 {
            stopped = DUST;
            break;
        }
        let fee = fees(gross).1;
        let spent = if buy {
            gross.checked_add(fee).ok_or(5u8)?
        } else {
            amount
        };
        remaining = remaining.checked_sub(spent).ok_or(251u8)?;
        filled = filled
            .checked_add(amount)
            .filter(|&n| n <= MAX_AMOUNT)
            .ok_or(5u8)?;
        leg.gross = leg.gross.checked_add(gross).ok_or(5u8)?;
        leg.fee = leg.fee.checked_add(fee).ok_or(5u8)?;
        leg.slices.push(Execution {
            maker: j as u16,
            taker: d.books.count,
            amount,
            price: m.price,
            gross,
            at_ns: a.when,
        });
        if shrink {
            break;
        }
    }
    let out = if buy {
        filled
    } else {
        leg.gross.checked_sub(leg.fee).ok_or(251u8)?
    };
    if stopped == SELF_CROSS || filled == 0 || (r.exact && filled != r.target) || out < r.minimum {
        r.status = KILLED;
        r.reason = if stopped != SELF_CROSS && filled != 0 && (!r.exact || filled == r.target) {
            MINIMUM
        } else {
            stopped
        };
        return Ok(Plan {
            order: t,
            receipt: r,
            leg: None,
        });
    }
    if budget_walk {
        t.amount = filled;
    }
    r.status = FILLED;
    r.base = filled;
    r.gross = leg.gross;
    r.fee = leg.fee;
    Ok(Plan {
        order: t,
        receipt: r,
        leg: Some(leg),
    })
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<Direct, u8> {
    if a.key == 0 {
        return Err(5);
    }
    if d.transfer(a.who, a.key).is_some() || d.seat(a.who).is_some_and(|id| used(d, id, a.key)) {
        return Err(10);
    }
    sweep(d, a.when)?;
    let Plan {
        order,
        mut receipt,
        leg,
    } = plan_direct(d, a)?;
    let i = d.books.count as usize;
    d.books.orders[i] = order;
    d.books.count += 1;
    if let Some(leg) = leg {
        let (spent, received) = receipt.movement();
        let free = &mut d.user_mut(order.owner).free[order.input()];
        *free = free.checked_sub(spent).ok_or(251u8)?;
        add_free(d, order.owner, order.output(), received)?;
        receipt.first_fill = d.working_fills() + 1;
        commit_leg(d, i, leg)?;
        receipt.last_fill = d.working_fills();
    }
    Ok(receipt)
}

#[cdk_rsx::dto]
pub struct PlannedFill {
    pub amount: u128,
    pub price: u128,
    pub gross: u128,
    pub fee: u128,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct DirectSwap {
    pub code: u8,
    pub key: u64,
    pub asset: u8,
    pub side: u8,
    pub exact: bool,
    pub input: u128,
    pub limit: u128,
    pub minimum: u128,
    pub deadline_ns: u64,
    pub created_ns: u64,
    pub status: u8,
    pub reason: u8,
    pub base: u128,
    pub gross: u128,
    pub fee: u128,
    pub target: u128,
    pub spent: u128,
    pub received: u128,
    pub remaining: u128,
    pub first_fill: u64,
    pub last_fill: u64,
    // Nonbinding. Receipts point to actual execution IDs instead.
    pub plan: Vec<PlannedFill>,
    // Quote-only balances before trading, after any projected expiries.
    // Terminal receipts omit these estimates by returning zero.
    pub free_input: u128,
    pub free_output: u128,
}

#[cdk_rsx::dto]
pub struct DirectPage {
    pub owner: Principal,
    pub revision: u64,
    pub items: Vec<DirectSwap>,
    pub more: bool,
}

#[cdk_rsx::update]
fn direct_swap(
    asset: u8,
    side: u8,
    exact: bool,
    key: u64,
    input: u128,
    limit: u128,
    minimum: u128,
    deadline_ns: u64,
) -> u8 {
    crate::request(Action {
        asset,
        side,
        index: u64::from(exact),
        amount: input,
        price: limit,
        target_amount: minimum,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), 27, key)
    })
}

fn preview_plan(mut work: Box<Data>, a: &Action, mask: u64) -> Result<(Plan, u128, u128), u8> {
    let expiry = Action {
        index: mask,
        when: a.when,
        ..Action::new(Principal::management_canister(), 24, 0)
    };
    match work.books_expire(&expiry) {
        Ok(()) | Err(REPLAY) => (),
        Err(code) => return Err(code),
    }
    let packed = (work.books.count as usize == ORDERS).then(|| work.packed());
    let book = packed.as_deref().unwrap_or(&work);
    let plan = plan_direct(book, a)?;
    let ticket = plan.order;
    let free = &book.user(ticket.owner).free;
    Ok((plan, free[ticket.input()], free[ticket.output()]))
}

#[cdk_rsx::query]
fn direct_quote(
    asset: u8,
    side: u8,
    exact: bool,
    input: u128,
    limit: u128,
    minimum: u128,
    deadline_ns: u64,
) -> DirectSwap {
    let a = Action {
        asset,
        side,
        index: u64::from(exact),
        amount: input,
        price: limit,
        target_amount: minimum,
        extra: deadline_ns,
        when: api::time(),
        ..Action::new(api::msg_caller(), 27, 0)
    };
    if !crate::allowed(a.who) {
        return DirectSwap {
            code: 1,
            ..Default::default()
        };
    }
    root::read(|app| {
        let venue = app.venue();
        Ok(match venue.quote_book(&a, preview_plan)? {
            Ok((plan, free_input, free_output)) => {
                let mut quote = plan.receipt.view(0);
                quote.free_input = free_input;
                quote.free_output = free_output;
                if let Some(leg) = plan.leg {
                    quote.plan = leg
                        .slices
                        .into_iter()
                        .map(|fill| PlannedFill {
                            amount: fill.amount,
                            price: fill.price,
                            gross: fill.gross,
                            fee: fees(fill.gross).1,
                        })
                        .collect();
                }
                quote
            }
            Err(code) => DirectSwap {
                code,
                ..Default::default()
            },
        })
    })
}

#[cdk_rsx::query]
fn direct_status(key: u64) -> DirectSwap {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue().inspect_direct(|d, rows| {
            d.seat(who)
                .and_then(|owner| rows.get(&(owner, key)))
                .map(|row| row.view(key))
                .unwrap_or(DirectSwap {
                    code: 8,
                    ..Default::default()
                })
        })
    })
}

#[cdk_rsx::query]
fn direct_page(after: u64, limit: u8) -> DirectPage {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue().inspect_direct(|d, rows| {
            let Some(owner) = d.seat(who) else {
                return DirectPage {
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
            DirectPage {
                owner: who,
                revision: d.revision,
                items,
                more: it.next().is_some(),
            }
        })
    })
}

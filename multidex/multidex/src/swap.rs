//! Open-play swaps against a finite, synthetic dealer. No external asset moves.
//!
//! A draft binds the request key to reviewed amounts, marks and a fee ceiling.
//! Confirm transfers free funds to escrow. A fresh dispatch plans both legs
//! against the same snapshot. The only possible buy budget for a cross-swap
//! is the net sale on that ticket. There is no cash-only fallback.
use crate::{
    Action,
    engine::{REPLAY, SECOND, UNIT, free, seat},
    venue::memory::v1::{Data, SEATS},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_engine_nyxus::NyxusData;

const PREPARE: u8 = 80;
const CONFIRM: u8 = 81;
const CANCEL: u8 = 82;
const SET_MARK: u8 = 83;
const CASH: u8 = 0;
const SOL: u8 = 1;
const ASSETS: usize = 5; // ICPUSD, SOL, ICP, ETH, BTC
const EXTRAS: usize = ASSETS - 2;
const RECEIPTS: usize = 72;
const TTL: u64 = 300 * SECOND;
const DEN: u128 = 100_000;
const INVALID: u8 = 5;
const FULL: u8 = 7;

const DRAFT: u8 = 1;
const STAGED: u8 = 2;
const FILLED: u8 = 3;
const PARTIAL: u8 = 4;
const CANCELLED: u8 = 5;
const EXPIRED: u8 = 6;
const DECLINED: u8 = 7;
const SLIPPAGE: u8 = 1;
const FLOOR: u8 = 2;
const DEPTH: u8 = 3;
const FEE: u8 = 4;
const STALE: u8 = 5;

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Receipt {
    owner: u8,
    route: u8,
    sequence: u8,
    status: u8,
    reason: u8,
    max_rate: u8,
    slippage: u8,
    key: u64,
    amount: u64,
    absolute_min: u64,
    prepared_ns: u64,
    anchor_from: u64,
    anchor_to: u64,
    proportional_min: u64,
    confirmed_ns: u64,
    deadline_ns: u64,
    staged: u64,
    consumed: u64,
    received: u64,
    sell_fee: u64,
    buy_fee: u64,
    residual_cash: u64,
    closed_ns: u64,
    price_from: u64,
    price_to: u64,
}

impl Receipt {
    fn source(&self) -> u8 {
        (self.route >> 3) & 7
    }
    fn target(&self) -> u8 {
        self.route & 7
    }
    fn partial(&self) -> bool {
        self.route & 64 != 0
    }
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub(crate) struct State {
    inventory: [u64; ASSETS],
    marks: [u64; EXTRAS],
    observed: [u64; EXTRAS],
    balances: [[u64; EXTRAS]; SEATS],
    tickets: [Receipt; RECEIPTS],
    count: u8,
    confirmed: u8,
}

impl Default for State {
    fn default() -> Self {
        Self {
            inventory: [100_000, 1_000, 10_000, 33, 2].map(|n| n * UNIT),
            marks: [10, 3_000, 60_000].map(|n| n * UNIT),
            observed: [0; EXTRAS],
            balances: [[0; EXTRAS]; SEATS],
            tickets: [Receipt::default(); RECEIPTS],
            count: 0,
            confirmed: 0,
        }
    }
}

impl State {
    fn active(&self) -> &[Receipt] {
        &self.tickets[..self.count as usize]
    }
    fn owned(&self, id: u8) -> impl Iterator<Item = &Receipt> {
        self.active().iter().filter(move |r| r.owner == id)
    }
    fn escrow(&self, id: u8) -> [u64; ASSETS] {
        let mut amounts = [0; ASSETS];
        for r in self.owned(id).filter(|r| r.status == STAGED) {
            amounts[r.source() as usize] += r.staged;
        }
        amounts
    }
}

pub(crate) fn staged(d: &Data, id: u8) -> usize {
    d.swap.owned(id).filter(|r| r.status == STAGED).count()
}

pub(crate) fn observed(d: &Data, asset: u8) -> u64 {
    d.swap.observed[asset as usize - 2]
}

pub(crate) fn mark(d: &Data, asset: u8) -> u64 {
    match asset {
        CASH => UNIT,
        SOL => d.markets[0].mark,
        n => d.swap.marks[n as usize - 2],
    }
}

fn balance(d: &Data, id: u8, asset: u8) -> u64 {
    let i = id as usize - 1;
    match asset {
        CASH => d.markets[0].players[i].cash,
        SOL => d.markets[0].players[i].sol,
        n => d.swap.balances[i][n as usize - 2],
    }
}

fn available(d: &Data, id: u8, asset: u8) -> u64 {
    if asset <= SOL {
        free(&d.markets[0], id, asset)
    } else {
        balance(d, id, asset)
    }
}

pub(crate) fn wallet(d: &mut Data, id: u8, asset: u8) -> &mut u64 {
    let i = id as usize - 1;
    match asset {
        CASH => &mut d.markets[0].players[i].cash,
        SOL => &mut d.markets[0].players[i].sol,
        n => &mut d.swap.balances[i][n as usize - 2],
    }
}

fn rate(d: &Data, id: u8) -> u8 {
    crate::engine::rate(d.markets[0].players[id as usize - 1].level, false) as u8
}

fn gross(qty: u64, price: u64) -> u64 {
    // All callers use funded quantities or cap them at the dealer's cash.
    (qty as u128 * price as u128 / UNIT as u128) as u64
}

pub(crate) fn value(d: &Data, id: u8) -> u64 {
    // Count each escrow once, with the same base-unit rounding as the wallet.
    let locked = d.swap.escrow(id);
    let mut total = locked[0];
    for asset in SOL..ASSETS as u8 {
        let qty = balance(d, id, asset);
        let price = mark(d, asset);
        total += gross(qty + locked[asset as usize], price);
        if asset == SOL {
            total -= gross(qty, price);
        }
    }
    total
}

fn valid(from: u8, to: u8) -> bool {
    from < ASSETS as u8 && to < ASSETS as u8 && from != to
}

fn plus(slot: &mut u64, n: u64) -> Result<(), u8> {
    *slot = slot.checked_add(n).ok_or(INVALID)?;
    Ok(())
}

#[derive(Default, Debug)]
struct Plan {
    consumed: u64,
    received: u64,
    sell_gross: u64,
    buy_gross: u64,
    sell_fee: u64,
    buy_fee: u64,
    residual_cash: u64,
    exhausted: bool,
}

// Invert floor(q * price / UNIT) <= cap, including fractional-price atoms.
// Even an untrusted u64 budget in a read-only quote cannot overflow u128.
fn max_base(cap: u128, price: u64) -> u128 {
    ((cap + 1) * UNIT as u128 - 1) / price as u128
}

fn fee(g: u64, rate: u8) -> u64 {
    (g as u128 * rate as u128 / DEN) as u64
}

fn plan(inventory: &[u64; ASSETS], r: &Receipt, rate: u8) -> Result<Plan, u8> {
    let mut p = Plan::default();
    let from = r.source();
    let to = r.target();
    let mut budget = r.staged;
    if from != CASH {
        let mut limit = max_base(inventory[0] as u128, r.price_from);
        if to != CASH && r.partial() {
            // Preserve the reference's sale ceiling on thin destination depth.
            // The second leg is still limited to *net* proceeds below.
            let depth = inventory[to as usize] as u128 * r.price_to as u128 / UNIT as u128;
            limit = limit.min(depth * UNIT as u128 / r.price_from as u128);
        }
        p.consumed = limit.min(r.staged as u128) as u64;
        p.exhausted = p.consumed < r.staged;
        p.sell_gross = gross(p.consumed, r.price_from);
        p.sell_fee = fee(p.sell_gross, rate);
        budget = p.sell_gross - p.sell_fee;
    }
    if to == CASH {
        p.received = budget;
    } else {
        // g + floor(g*r/D) = floor(g*(D+r)/D).
        let affordable = ((budget as u128 + 1) * DEN - 1) / (DEN + rate as u128);
        let wanted = max_base(affordable, r.price_to);
        p.received = wanted.min(inventory[to as usize] as u128) as u64;
        p.exhausted |= wanted > p.received as u128;
        p.buy_gross = gross(p.received, r.price_to);
        if p.buy_gross == 0 {
            return Err(DEPTH);
        }
        p.buy_fee = fee(p.buy_gross, rate);
        let cost = p.buy_gross + p.buy_fee;
        if from == CASH {
            p.consumed = cost;
        } else {
            if r.partial() {
                // Minimize the source for this purchase. The inverse of
                // g - floor(g*r/D) >= cost is strict on its lower boundary.
                let min_gross = (cost as u128 - 1) * DEN / (DEN - rate as u128) + 1;
                let need = (min_gross * UNIT as u128).div_ceil(r.price_from as u128);
                if need > p.consumed as u128 {
                    return Err(DEPTH);
                }
                p.consumed = need as u64;
                p.sell_gross = gross(p.consumed, r.price_from);
                p.sell_fee = fee(p.sell_gross, rate);
                budget = p.sell_gross - p.sell_fee;
            }
            p.residual_cash = budget.checked_sub(cost).ok_or(DEPTH)?;
        }
    }
    if p.received == 0 || p.consumed == 0 || (!r.partial() && p.exhausted) {
        return Err(DEPTH);
    }
    if p.received < r.absolute_min
        || (p.received as u128 * r.amount as u128)
            < (r.proportional_min as u128 * p.consumed as u128)
    {
        return Err(FLOOR);
    }
    Ok(p)
}

fn prepare(d: &mut Data, a: &Action, id: u8) -> Result<(), u8> {
    let r = Receipt {
        owner: id,
        route: a.side,
        key: a.key,
        amount: a.amount,
        absolute_min: a.price,
        prepared_ns: a.now,
        status: DRAFT,
        max_rate: rate(d, id),
        ..Default::default()
    };
    if !valid(r.source(), r.target()) || a.side >= 128 || a.amount == 0 || a.price == 0 {
        return Err(INVALID);
    }
    // Never evict a decision, even an old cancellation. Keep two reserved
    // positions per other seat so one active trader cannot exhaust the table.
    let mut owner_counts = [0usize; SEATS];
    for t in d.swap.active() {
        owner_counts[t.owner as usize - 1] += 1;
    }
    owner_counts[id as usize - 1] += 1;
    if owner_counts.iter().map(|n| (*n).max(2)).sum::<usize>() > RECEIPTS {
        return Err(FULL);
    }
    d.swap.tickets[d.swap.count as usize] = Receipt {
        anchor_from: mark(d, r.source()),
        anchor_to: mark(d, r.target()),
        ..r
    };
    d.swap.count += 1;
    Ok(())
}

fn confirm(d: &mut Data, a: &Action, i: usize) -> Result<(), u8> {
    let mut r = d.swap.tickets[i];
    if r.sequence != 0 {
        return Err(
            if r.proportional_min == a.amount && r.slippage == a.side && r.deadline_ns == a.price {
                REPLAY
            } else {
                10
            },
        );
    }
    if r.status != DRAFT {
        return Err(13);
    }
    if !(1..=25).contains(&a.side)
        || a.amount < r.absolute_min
        || a.price <= a.now
        || a.price - a.now > TTL
        || a.now.saturating_sub(r.prepared_ns) >= TTL
    {
        return Err(INVALID);
    }
    let id = r.owner;
    if crate::engine::staged(d, id) >= 32 {
        return Err(FULL);
    }
    let spendable = available(d, id, r.source());
    if spendable == 0 || (r.amount > spendable && !(r.partial() && r.source() == CASH)) {
        return Err(6);
    }
    r.staged = r.amount.min(spendable);
    if r.staged < spendable
        && (r.staged as u128 * r.anchor_from as u128) < 10 * (UNIT as u128).pow(2)
    {
        return Err(INVALID);
    }
    *wallet(d, id, r.source()) -= r.staged;
    d.swap.confirmed += 1;
    r.sequence = d.swap.confirmed;
    r.slippage = a.side;
    r.proportional_min = a.amount;
    r.deadline_ns = a.price;
    r.confirmed_ns = a.now;
    r.status = STAGED;
    d.swap.tickets[i] = r;
    Ok(())
}

fn close(d: &mut Data, i: usize, now: u64, status: u8, reason: u8) -> Result<(), u8> {
    let r = d.swap.tickets[i];
    if r.status == STAGED {
        plus(wallet(d, r.owner, r.source()), r.staged)?;
    }
    d.swap.tickets[i] = Receipt {
        closed_ns: now,
        status,
        reason,
        ..r
    };
    Ok(())
}

fn cancel(d: &mut Data, i: usize, now: u64) -> Result<(), u8> {
    let r = d.swap.tickets[i];
    match r.status {
        CANCELLED | EXPIRED => Err(REPLAY),
        STAGED if now >= r.deadline_ns => close(d, i, now, EXPIRED, 0),
        STAGED if now.saturating_sub(r.confirmed_ns) < 3 * SECOND => Err(9),
        STAGED
            if now.saturating_sub(r.confirmed_ns) < 15 * SECOND
                && crate::oracle::in_flight(d, r.confirmed_ns, now) =>
        {
            Err(9)
        }
        STAGED | DRAFT => close(d, i, now, CANCELLED, 0),
        FILLED | PARTIAL => Err(16),
        _ => Err(13),
    }
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    if a.op == SET_MARK {
        if !(2..ASSETS as u8).contains(&a.side) || !(UNIT..=100_000 * UNIT).contains(&a.price) {
            return Err(INVALID);
        }
        let i = a.side as usize - 2;
        if a.now <= d.swap.observed[i] {
            return Err(17);
        }
        d.swap.marks[i] = a.price;
        d.swap.observed[i] = a.now;
        return Ok(());
    }
    if a.key == 0 {
        return Err(INVALID);
    }
    let m = &d.markets[0];
    let id = seat(m, a.who)
        .filter(|&id| m.players[id as usize - 1].used != 0)
        .ok_or(4u8)?;
    let index = d
        .swap
        .active()
        .iter()
        .position(|r| r.owner == id && r.key == a.key);
    if a.op == PREPARE {
        if let Some(i) = index {
            let r = d.swap.tickets[i];
            return Err(
                if r.route == a.side && r.amount == a.amount && r.absolute_min == a.price {
                    REPLAY
                } else {
                    10
                },
            );
        }
        return prepare(d, a, id);
    }
    let i = index.ok_or(8u8)?;
    match a.op {
        CONFIRM => confirm(d, a, i),
        CANCEL => cancel(d, i, a.now),
        _ => Err(INVALID),
    }
}

fn settle(d: &mut Data, i: usize, r: Receipt, p: Plan, now: u64) -> Result<(), u8> {
    // 'decide' publishes this candidate only after every checked write succeeds.
    let inv = &mut d.swap.inventory;
    if r.source() != CASH {
        plus(&mut inv[r.source() as usize], p.consumed)?;
        inv[0] = inv[0].checked_sub(p.sell_gross).ok_or(INVALID)?;
    }
    if r.target() != CASH {
        inv[r.target() as usize] = inv[r.target() as usize]
            .checked_sub(p.received)
            .ok_or(INVALID)?;
        plus(&mut inv[0], p.buy_gross)?;
    }
    plus(
        wallet(d, r.owner, r.source()),
        r.staged.checked_sub(p.consumed).ok_or(INVALID)?,
    )?;
    plus(wallet(d, r.owner, r.target()), p.received)?;
    plus(wallet(d, r.owner, CASH), p.residual_cash)?;
    let m = &mut d.markets[0];
    for (g, f) in [(p.sell_gross, p.sell_fee), (p.buy_gross, p.buy_fee)] {
        plus(&mut m.vault, f / 2)?;
        plus(&mut m.treasury, f - f / 2)?;
        plus(&mut m.volume[0], g)?;
        plus(&mut m.players[r.owner as usize - 1].volume[0], g)?;
    }
    let partial =
        p.exhausted || r.staged < r.amount || (r.source() != CASH && p.consumed < r.amount);
    d.swap.tickets[i] = Receipt {
        status: if partial { PARTIAL } else { FILLED },
        consumed: p.consumed,
        received: p.received,
        sell_fee: p.sell_fee,
        buy_fee: p.buy_fee,
        residual_cash: p.residual_cash,
        closed_ns: now,
        ..r
    };
    Ok(())
}

pub(crate) fn on_tick(d: &mut Data, dispatch: u64) -> Result<(), u8> {
    let now = d.markets[0].last_tick_ns;
    // Confirmations, not unfunded drafts, establish queue priority.
    let mut queue: Vec<_> = d
        .swap
        .active()
        .iter()
        .enumerate()
        .filter_map(|(i, r)| (r.status == STAGED).then_some((r.sequence, i)))
        .collect();
    queue.sort_unstable();
    for (_, i) in queue {
        let mut r = d.swap.tickets[i];
        if now >= r.deadline_ns {
            close(d, i, now, EXPIRED, 0)?;
            continue;
        }
        // Both participating marks must postdate the confirmation. Never
        // combine a delayed dispatch with an auxiliary observation from its future.
        if dispatch <= r.confirmed_ns
            || dispatch > now
            || [r.source(), r.target()].iter().any(|&a| {
                if a <= SOL {
                    return false;
                }
                let observed = d.swap.observed[a as usize - 2];
                observed <= r.confirmed_ns || observed > dispatch
            })
        {
            continue;
        }
        r.price_from = mark(d, r.source());
        r.price_to = mark(d, r.target());
        let rate = rate(d, r.owner);
        let result = if (r.source() == SOL || r.target() == SOL)
            && crate::oracle::observed(d) <= r.confirmed_ns
        {
            Err(STALE)
        } else if (r.price_from as u128 * 100)
            < (r.anchor_from as u128 * (100 - r.slippage as u128))
            || (r.price_to as u128 * 100) > (r.anchor_to as u128 * (100 + r.slippage as u128))
        {
            Err(SLIPPAGE)
        } else if rate > r.max_rate {
            Err(FEE)
        } else {
            plan(&d.swap.inventory, &r, rate)
        };
        match result {
            Ok(p) => settle(d, i, r, p, now)?,
            Err(reason) => {
                d.swap.tickets[i] = r;
                close(d, i, now, DECLINED, reason)?;
            }
        }
    }
    Ok(())
}

#[cdk_rsx::dto]
pub struct SwapQuote {
    pub code: u8,
    pub available: u64,
    pub clamped: bool,
    pub consumed: u64,
    pub received: u64,
    pub residual_cash: u64,
    pub sell_fee: u64,
    pub buy_fee: u64,
    pub source_mark: u64,
    pub target_mark: u64,
    pub exhausted: bool,
    pub taker_bps10: u16,
}

#[cdk_rsx::dto]
pub struct SwapReceipt {
    pub from: u8,
    pub to: u8,
    pub partial: bool,
    pub slippage_percent: u8,
    pub max_taker_bps10: u16,
    pub status: u8,
    pub reason: u8,
    pub revision: u8,
    pub key: u64,
    pub amount: u64,
    pub absolute_min: u64,
    pub prepared_ns: u64,
    pub anchor_from: u64,
    pub anchor_to: u64,
    pub proportional_min: u64,
    pub confirmed_ns: u64,
    pub deadline_ns: u64,
    pub staged: u64,
    pub consumed: u64,
    pub received: u64,
    pub sell_fee: u64,
    pub buy_fee: u64,
    pub residual_cash: u64,
    pub closed_ns: u64,
    pub price_from: u64,
    pub price_to: u64,
}

impl From<&Receipt> for SwapReceipt {
    fn from(r: &Receipt) -> Self {
        Self {
            from: r.source(),
            to: r.target(),
            partial: r.partial(),
            slippage_percent: r.slippage,
            max_taker_bps10: r.max_rate.into(),
            status: r.status,
            reason: r.reason,
            revision: 1 + u8::from(r.sequence != 0) + u8::from(r.status > STAGED),
            key: r.key,
            amount: r.amount,
            absolute_min: r.absolute_min,
            prepared_ns: r.prepared_ns,
            anchor_from: r.anchor_from,
            anchor_to: r.anchor_to,
            proportional_min: r.proportional_min,
            confirmed_ns: r.confirmed_ns,
            deadline_ns: r.deadline_ns,
            staged: r.staged,
            consumed: r.consumed,
            received: r.received,
            sell_fee: r.sell_fee,
            buy_fee: r.buy_fee,
            residual_cash: r.residual_cash,
            closed_ns: r.closed_ns,
            price_from: r.price_from,
            price_to: r.price_to,
        }
    }
}

#[cdk_rsx::dto]
pub struct SwapState {
    pub now_ns: u64,
    pub balances: Vec<u64>,
    pub available: Vec<u64>,
    pub escrow: Vec<u64>,
    pub marks: Vec<u64>,
    pub inventory: Vec<u64>,
    pub receipts: Vec<SwapReceipt>,
}

fn read(d: &Data, who: Principal, now: u64) -> SwapState {
    let id = seat(&d.markets[0], who);
    let assets = 0..ASSETS as u8;
    SwapState {
        now_ns: now,
        balances: assets
            .clone()
            .map(|a| id.map_or(0, |i| balance(d, i, a)))
            .collect(),
        available: assets
            .clone()
            .map(|a| id.map_or(0, |i| available(d, i, a)))
            .collect(),
        escrow: id.map_or([0; ASSETS], |i| d.swap.escrow(i)).to_vec(),
        marks: assets.map(|a| mark(d, a)).collect(),
        inventory: d.swap.inventory.to_vec(),
        receipts: d
            .swap
            .owned(id.unwrap_or(0))
            .map(SwapReceipt::from)
            .collect(),
    }
}

fn quote(d: &Data, who: Principal, from: u8, to: u8, amount: u64) -> SwapQuote {
    let id = seat(&d.markets[0], who);
    let rate = id.map_or(100, |i| rate(d, i));
    let mut q = SwapQuote {
        code: INVALID,
        available: 0,
        clamped: false,
        consumed: 0,
        received: 0,
        residual_cash: 0,
        sell_fee: 0,
        buy_fee: 0,
        source_mark: 0,
        target_mark: 0,
        exhausted: false,
        taker_bps10: rate.into(),
    };
    if !valid(from, to) || amount == 0 {
        return q;
    }
    if let Some(i) = id {
        q.available = available(d, i, from);
        q.clamped = q.available < amount
            && (balance(d, i, from) > q.available || d.swap.escrow(i)[from as usize] > 0);
    }
    q.source_mark = mark(d, from);
    q.target_mark = mark(d, to);
    let r = Receipt {
        route: route(from, to, true),
        amount,
        staged: amount,
        price_from: q.source_mark,
        price_to: q.target_mark,
        ..Default::default()
    };
    q.code = 0;
    match plan(&d.swap.inventory, &r, rate) {
        Ok(p) => {
            q.consumed = p.consumed;
            q.received = p.received;
            q.residual_cash = p.residual_cash;
            q.sell_fee = p.sell_fee;
            q.buy_fee = p.buy_fee;
            q.exhausted = p.exhausted;
        }
        Err(_) => q.exhausted = true,
    }
    q
}

fn route(from: u8, to: u8, partial: bool) -> u8 {
    (from << 3) | to | (u8::from(partial) << 6)
}

#[cdk_rsx::query]
fn quote_swap(from: u8, to: u8, amount: u64) -> SwapQuote {
    let who = api::msg_caller();
    crate::runtime::inspect(|d| quote(d, who, from, to, amount))
}

#[cdk_rsx::query]
fn swap_state() -> SwapState {
    let who = api::msg_caller();
    let now = api::time();
    crate::runtime::inspect(|d| read(d, who, now))
}

#[cdk_rsx::update]
fn prepare_swap(from: u8, to: u8, amount: u64, absolute_min: u64, partial: bool, key: u64) -> u8 {
    if !valid(from, to) {
        return INVALID;
    }
    crate::request(
        PREPARE,
        0,
        0,
        key,
        route(from, to, partial),
        amount,
        absolute_min,
    )
}

#[cdk_rsx::update]
fn confirm_swap(key: u64, proportional_min: u64, slippage_percent: u8, deadline_ns: u64) -> u8 {
    crate::request(
        CONFIRM,
        0,
        0,
        key,
        slippage_percent,
        proportional_min,
        deadline_ns,
    )
}

#[cdk_rsx::update]
fn cancel_swap(key: u64) -> u8 {
    crate::request(CANCEL, 0, 0, key, 0, 0, 0)
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn set_swap_mark(asset: u8, mark: u64) -> u8 {
    crate::request(SET_MARK, 0, 0, 0, asset, 0, mark)
}

#[cfg(test)]
mod tests;

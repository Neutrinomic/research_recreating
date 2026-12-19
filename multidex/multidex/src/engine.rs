//! Deterministic play economy. The reducer owns all monetary transitions.
//! Prices, quantities and balances are integer atoms. Timestamps are IC ns.
use crate::{Action, Fill, Order, Quote, Row, Snapshot, venue::memory::v1::*};
use cdk_rsx::Principal;

pub(crate) const UNIT: u64 = 100_000_000;
pub(crate) const SECOND: u64 = 1_000_000_000;
pub(crate) const OPEN: u8 = 0;
pub(crate) const RANKED: u8 = 1;
pub(crate) const GRANT: u8 = 1;
pub(crate) const DEPOSIT: u8 = 2;
pub(crate) const WITHDRAW: u8 = 3;
pub(crate) const JOIN: u8 = 4;
pub(crate) const PLACE: u8 = 5;
pub(crate) const CANCEL: u8 = 6;
pub(crate) const START: u8 = 7;
pub(crate) const TICK: u8 = 8;
pub(crate) const FINALIZE: u8 = 9;
pub(crate) const NEXT: u8 = 10;
pub(crate) const MARKET: u8 = 11;
pub(crate) const FOK: u8 = 12;
pub(crate) const POST: u8 = 13;
pub(crate) const REPLAY: u8 = 249;
const GRANT_SIZE: u64 = 250 * UNIT;
const CAP: u64 = 100_000 * UNIT;
const MAX_SOL: u64 = 10_000 * UNIT;
const STAGED: u8 = 1;
const RESTING: u8 = 2;
const FILLED: u8 = 3;
const CANCELED: u8 = 4;
const EXPIRED: u8 = 5;
const PERIOD: u64 = 15 * 86400 * SECOND;

fn fresh(round: u64) -> Market {
    Market {
        round,
        phase: u8::from(round == 0),
        end_ns: 0,
        mark: 100 * UNIT,
        last_tick_ns: 0,
        bucket: 0,
        last_minute: 0,
        volume: [0; 2],
        vault: 0,
        treasury: 0,
        dealer_cash: CAP,
        dealer_sol: 1_000 * UNIT,
        count: 0,
        tickets: 0,
        movements: 0,
        fills: 0,
        players: [Player::default(); SEATS],
        orders: [Ticket::default(); ORDERS],
        flows: [Movement::default(); FLOWS],
        trades: [Trade::default(); TAPE],
    }
}
impl Default for Data {
    fn default() -> Self {
        Self {
            margin: Default::default(),
            funding: Default::default(),
            oracle: Default::default(),
            vault: Default::default(),
            insurance: Default::default(),
            swap: Default::default(),
            markets: [fresh(0), fresh(1)],
            previous: [ResultRow::default(); SEATS],
        }
    }
}
pub(crate) fn seat(m: &Market, who: Principal) -> Option<u8> {
    m.players[..m.count as usize]
        .iter()
        .position(|p| p.owner == who)
        .map(|i| i as u8 + 1)
}
pub(crate) fn granted(d:&Data,who:Principal)->bool{
    let m=&d.markets[0];
    seat(m,who).is_some_and(|id|m.players[id as usize-1].granted==1)
}
// A reserved deposit seat is already committed to the delayed funding path.
pub(crate) fn funded(d: &Data, who: Principal) -> bool {
    seat(&d.markets[0], who).is_some()
}
pub(crate) fn register(m: &mut Market, who: Principal) -> Result<u8, u8> {
    if who == Principal::anonymous() {
        return Err(1);
    }
    if let Some(id) = seat(m, who) {
        return Ok(id);
    }
    if m.count as usize == SEATS {
        return Err(7);
    }
    m.players[m.count as usize] = Player {
        owner: who,
        ..Default::default()
    };
    m.count += 1;
    Ok(m.count)
}
pub(crate) fn credit(m: &mut Market, id: u8, asset: u8, amount: u64, cost: u64) -> Result<(), u8> {
    if amount == 0 || cost == 0 || asset > 1 || id == 0 || id > m.count {
        return Err(5);
    }
    let p = &mut m.players[id as usize - 1];
    if cost > CAP - p.used - p.pending_cost {
        return Err(12);
    }
    if asset == 0 {
        if amount != cost {
            return Err(5);
        }
        p.cash += amount;
        p.flow_cash += amount as i64;
    } else {
        if amount > MAX_SOL - p.deposited_sol - p.pending_sol {
            return Err(12);
        }
        p.sol += amount;
        p.deposited_sol += amount;
        p.flow_sol += amount as i64;
    }
    p.used += cost;
    Ok(())
}
pub(crate) fn rate(level: u8, maker: bool) -> u16 {
    (if maker {
        [50, 45, 35, 25, 0]
    } else {
        [100, 90, 80, 70, 60]
    })[level as usize]
}
fn product(q: u64, p: u64) -> u64 {
    (q as u128 * p as u128 / UNIT as u128) as u64
}
fn ceiling(q: u64, p: u64) -> u64 {
    (q as u128 * p as u128).div_ceil(UNIT as u128) as u64
}
fn hold(side: u8, q: u64, price: u64) -> u64 {
    if side == 1 {
        return q;
    }
    let gross = ceiling(q, price);
    gross + gross.div_ceil(1000)
}
fn held(m: &Market, id: u8, asset: u8) -> u64 {
    let p = &m.players[id as usize - 1];
    let other = if asset == 0 { p.lp_cash } else { p.lp_sol };
    other
        + m.orders[..m.tickets as usize]
            .iter()
            .filter(|t| t.owner == id && t.status == STAGED && t.side == asset)
            .map(|t| hold(t.side, t.quantity, t.price))
            .sum::<u64>()
}
pub(crate) fn free(m: &Market, id: u8, asset: u8) -> u64 {
    let p = &m.players[id as usize - 1];
    let balance = if asset == 0 { p.cash } else { p.sol };
    balance - held(m, id, asset)
}
fn phase(m: &Market, now: u64) -> u8 {
    if m.phase == 1 && m.round > 0 && now >= m.end_ns {
        2
    } else {
        m.phase
    }
}
fn kind(op: u8) -> u8 {
    match op {
        MARKET => 1,
        FOK => 2,
        POST => 3,
        _ => 0,
    }
}
fn check_receipt(m: &Market, id: u8, a: &Action) -> Result<(), u8> {
    if a.key == 0 {
        return Err(5);
    }
    for t in &m.orders[..m.tickets as usize] {
        if (t.owner, t.key) == (id, a.key) {
            return Err(
                if matches!(a.op, PLACE | MARKET | FOK | POST)
                    && kind(a.op) == t.kind
                    && (t.side, t.quantity, t.price, t.deadline_ns)
                        == (a.side, a.amount, a.price, a.extra)
                {
                    REPLAY
                } else {
                    10
                },
            );
        }
    }
    for f in &m.flows[..m.movements as usize] {
        if (f.owner, f.key) == (id, a.key) {
            return Err(if (f.op, f.asset, f.amount) == (a.op, a.side, a.amount) {
                REPLAY
            } else {
                10
            });
        }
    }
    Ok(())
}
fn movement(m: &mut Market, id: u8, a: &Action) -> Result<(), u8> {
    if a.side > 1 || a.amount == 0 {
        return Err(5);
    }
    if m.movements as usize == FLOWS {
        return Err(7);
    }
    if a.op == DEPOSIT {
        if a.mode != OPEN {
            return Err(11);
        }
        if a.side == 1 && a.amount > MAX_SOL {
            return Err(12);
        }
        let cost = if a.side == 0 {
            a.amount
        } else {
            ceiling(a.amount, m.mark)
        };
        credit(m, id, a.side, a.amount, cost)?;
    } else {
        if a.mode == RANKED && a.side != 0 {
            return Err(11);
        }
        if a.amount > free(m, id, a.side) {
            return Err(6);
        }
        let p = &mut m.players[id as usize - 1];
        if a.side == 0 {
            p.cash -= a.amount;
            if a.mode == RANKED {
                p.retired += a.amount
            } else {
                p.flow_cash -= a.amount as i64
            }
        } else {
            p.sol -= a.amount;
            p.flow_sol -= a.amount as i64;
        }
    }
    m.flows[m.movements as usize] = Movement {
        owner: id,
        key: a.key,
        op: a.op,
        asset: a.side,
        amount: a.amount,
    };
    m.movements += 1;
    Ok(())
}
fn place(m: &mut Market, id: u8, a: &Action, additional_stages: usize) -> Result<(), u8> {
    if a.side > 1 || a.amount == 0 || a.amount > MAX_SOL || a.price == 0 || a.price > CAP {
        return Err(5);
    }
    let delta = a.price.abs_diff(m.mark) * 100;
    let valid = if matches!(a.op, PLACE | POST) {
        delta <= m.mark * 5
    } else {
        (m.mark..=m.mark * 25).contains(&delta) && crosses(a.side, a.price, m.mark)
    };
    if !valid || ceiling(a.amount, a.price) < 10 * UNIT || (a.extra != 0 && a.extra <= a.now) {
        return Err(5);
    }
    if m.tickets as usize == ORDERS
        || additional_stages
            + m.orders[..m.tickets as usize]
                .iter()
                .filter(|t| t.owner == id && t.status == STAGED)
                .count()
            >= 32
    {
        return Err(7);
    }
    if free(m, id, a.side) < hold(a.side, a.amount, a.price) {
        return Err(6);
    }
    m.orders[m.tickets as usize] = Ticket {
        kind: kind(a.op),
        owner: id,
        key: a.key,
        side: a.side,
        quantity: a.amount,
        price: a.price,
        filled: 0,
        fee: 0,
        status: STAGED,
        created_ns: a.now,
        deadline_ns: a.extra,
    };
    m.tickets += 1;
    Ok(())
}
fn cancel(m: &mut Market, id: u8, a: &Action) -> Result<(), u8> {
    if a.key == 0 || a.key > m.tickets as u64 {
        return Err(8);
    }
    let t = &mut m.orders[a.key as usize - 1];
    if t.owner != id {
        return Err(8);
    }
    match t.status {
        STAGED if t.kind != 3 && a.now.saturating_sub(t.created_ns) < 3 * SECOND && !expired(t, a.now) => Err(9),
        STAGED | RESTING => {
            t.status = if expired(t, a.now) { EXPIRED } else { CANCELED };
            Ok(())
        }
        FILLED => Err(16),
        _ => Err(REPLAY),
    }
}
fn expired(t: &Ticket, now: u64) -> bool {
    t.deadline_ns != 0 && now >= t.deadline_ns
}
fn close_orders(m: &mut Market, now: u64, all: bool) {
    for t in &mut m.orders[..m.tickets as usize] {
        if matches!(t.status, STAGED | RESTING) {
            if expired(t, now) {
                t.status = EXPIRED
            } else if all {
                t.status = CANCELED
            }
        }
    }
}

fn fee(m: &Market, id: u8, maker: bool, gross: u64) -> u64 {
    if id == 0 {
        return 0;
    }
    let level = if m.round == 0 {
        m.players[id as usize - 1].level
    } else {
        0
    };
    (gross as u128 * rate(level, maker) as u128 / 100_000) as u64
}
fn crosses(side: u8, limit: u64, price: u64) -> bool {
    if side == 0 {
        price <= limit
    } else {
        price >= limit
    }
}
fn best(m: &Market, side: u8, limit: u64) -> Option<usize> {
    m.orders[..m.tickets as usize]
        .iter()
        .enumerate()
        .filter(|(_, t)| t.status == RESTING && t.side != side && crosses(side, limit, t.price))
        .min_by_key(|(i, t)| {
            (
                if side == 0 {
                    t.price
                } else {
                    u64::MAX - t.price
                },
                t.created_ns,
                *i,
            )
        })
        .map(|(i, _)| i)
}
fn update_ticket(m: &mut Market, i: usize, qty: u64, charge: u64, volume: u64) {
    let t = &mut m.orders[i];
    t.filled += qty;
    t.fee += charge;
    if t.filled == t.quantity {
        t.status = FILLED
    }
    m.players[t.owner as usize - 1].volume[0] += volume;
}
// A zero dealer balance means no liquidity on that side. The same dealer lot
// cannot be sold twice in a single pass, even after an offsetting purchase.
fn match_ticket(m: &mut Market, i: usize, depth: &mut [u64; 2], swept: bool) {
    while m.orders[i].status == RESTING {
        let t = m.orders[i];
        let side = t.side as usize;
        let remain = t.quantity - t.filled;
        let mut maker = best(m, t.side, t.price);
        if maker.is_some_and(|j| m.orders[j].owner == t.owner) {
            m.orders[maker.unwrap()].status = CANCELED;
            continue;
        }
        let inventory = if side == 0 {
            m.dealer_sol
        } else {
            (m.dealer_cash as u128 * UNIT as u128 / m.mark as u128) as u64
        };
        let dealer = depth[side].min(inventory).min(remain);
        if dealer > 0
            && crosses(t.side, t.price, m.mark)
            && product(dealer, m.mark) > 0
            && maker.is_none_or(|j| !crosses(t.side, m.mark, m.orders[j].price))
        {
            maker = None
        } else if maker.is_none() {
            break;
        }
        // Old post-only quotes may be swept against the dealer as a maker.
        // Leave user-against-user execution to a separate incoming taker.
        if swept && t.kind == 3 && maker.is_some() {
            break;
        }
        let (other, price, q) = if let Some(j) = maker {
            let u = m.orders[j];
            (u.owner, u.price, remain.min(u.quantity - u.filled))
        } else {
            (0, m.mark, dealer)
        };
        let gross = product(q, price);
        if gross == 0 {
            // A dust maker cannot block the next executable price.
            if let Some(j) = maker.filter(|&j| m.orders[j].quantity - m.orders[j].filled <= remain)
            {
                m.orders[j].status = CANCELED;
                continue;
            }
            m.orders[i].status = CANCELED;
            break;
        }
        let passive = swept && other == 0;
        let own_fee = fee(m, t.owner, passive, gross);
        let other_fee = fee(m, other, true, gross);
        if let Some(j) = maker {
            let required = if side == 0 { q } else { gross + other_fee };
            if free(m, other, 1 - t.side) < required {
                m.orders[j].status = CANCELED;
                continue;
            }
        }
        if free(m, t.owner, t.side) < if side == 0 { gross + own_fee } else { q } {
            m.orders[i].status = CANCELED;
            break;
        }
        let (buyer, seller, buy_fee, sell_fee) = if side == 0 {
            (t.owner, other, own_fee, other_fee)
        } else {
            (other, t.owner, other_fee, own_fee)
        };
        if buyer == 0 {
            m.dealer_cash -= gross;
            m.dealer_sol += q
        } else {
            let p = &mut m.players[buyer as usize - 1];
            p.cash -= gross + buy_fee;
            p.sol += q
        }
        if seller == 0 {
            m.dealer_cash += gross;
            m.dealer_sol -= q
        } else {
            let p = &mut m.players[seller as usize - 1];
            p.sol -= q;
            p.cash += gross - sell_fee
        }
        let fees = buy_fee + sell_fee;
        m.vault += fees / 2;
        m.treasury += fees - fees / 2;
        m.volume[0] += gross;
        update_ticket(m, i, q, own_fee, if passive { 2 * gross } else { gross });
        if let Some(j) = maker {
            update_ticket(m, j, q, other_fee, 2 * gross)
        } else {
            depth[side] -= q
        }
        let k = m.fills as usize % TAPE;
        m.fills += 1;
        m.trades[k] = Trade {
            id: m.fills,
            price,
            quantity: q,
            buyer,
            seller,
        };
    }
}
fn release(m: &mut Market, now: u64, dispatch: u64) {
    close_orders(m, now, false);
    let mut depth = [UNIT; 2];
    let mut fresh = Vec::new();
    let mut old = Vec::new();
    for (i, t) in m.orders[..m.tickets as usize].iter().enumerate() {
        if t.status == STAGED && dispatch > t.created_ns {
            let level = m.players[t.owner as usize - 1].level;
            let priority = if m.round != 0 || level == 0 {
                0
            } else if level <= 2 {
                1
            } else {
                2
            };
            fresh.push((2 - priority, i));
        } else if t.status == RESTING {
            old.push((
                t.side,
                if t.side == 1 {
                    t.price
                } else {
                    u64::MAX - t.price
                },
                t.created_ns,
                i,
            ));
        }
    }
    fresh.sort_unstable();
    old.sort_unstable();
    for (_, i) in fresh {
        // Release only this ticket. Other tickets' reservations stay excluded.
        m.orders[i].status = RESTING;
        match m.orders[i].kind {
            0 => match_ticket(m, i, &mut depth, false),
            3 => market::post(m, i, &mut depth),
            _ => market::take(m, i, &mut depth),
        }
    }
    for (_, _, _, i) in old {
        match_ticket(m, i, &mut depth, true)
    }
}
fn rotate(m: &mut Market, now: u64) {
    let bucket = now / PERIOD;
    if bucket <= m.bucket {
        return;
    }
    let shift = |v: &mut [u64; 2]| *v = [0, if bucket - m.bucket == 1 { v[0] } else { 0 }];
    shift(&mut m.volume);
    for p in &mut m.players[..m.count as usize] {
        shift(&mut p.volume)
    }
    m.bucket = bucket;
}
fn quoting(m: &Market, id: u8) -> bool {
    let mut left = [free(m, id, 0), free(m, id, 1)];
    let mut depth = [0u64; 2];
    for t in &m.orders[..m.tickets as usize] {
        if t.status != RESTING || t.owner != id || t.price.abs_diff(m.mark) * 100 > m.mark {
            continue;
        }
        let side = t.side as usize;
        let q = t.quantity - t.filled;
        let cost = if side == 0 { product(q, t.price) } else { q };
        let used = cost.min(left[side]);
        left[side] -= used;
        depth[side] += if side == 0 {
            used
        } else {
            product(used, t.price)
        };
    }
    depth.into_iter().all(|v| v >= 500 * UNIT)
}
fn levels(m: &mut Market, now: u64) {
    let minute = now / (60 * SECOND);
    let scale = ((m.volume[0] as u128 + m.volume[1] as u128) * 10000 / (100_000_000 * UNIT as u128))
        .clamp(100, 10000) as u64;
    for id in 1..=m.count {
        let pass = minute > m.last_minute && quoting(m, id);
        let active = m.orders[..m.tickets as usize]
            .iter()
            .any(|t| t.owner == id && t.status == RESTING);
        let p = &mut m.players[id as usize - 1];
        if minute > m.last_minute && (p.samples > 0 || active) {
            p.samples += 1;
            p.passes += u8::from(pass);
            if p.samples >= 60 {
                p.samples /= 2;
                p.passes /= 2
            }
            if p.samples >= 20 && p.passes == 0 {
                p.samples = 0
            }
        }
        let w = p.volume[0] + p.volume[1];
        p.level = [20_000, 200_000, 2_000_000, 10_000_000u64]
            .iter()
            .filter(|&&threshold| w >= (threshold * UNIT * scale).div_ceil(10_000))
            .count() as u8;
        if p.level == 4 && (p.samples < 20 || p.passes * 2 < p.samples) {
            p.level = 3
        }
    }
    m.last_minute = minute;
}
pub(crate) fn tick(d: &mut Data, mode: u8, now: u64, dispatch: u64, price: u64) -> Result<(), u8> {
    let m = &mut d.markets[mode as usize];
    if phase(m, now) != 1 {
        return Err(3);
    }
    if !(UNIT..=CAP).contains(&price) || dispatch > now || dispatch <= m.last_tick_ns {
        return Err(5);
    }
    m.mark = price;
    m.last_tick_ns = now;
    if mode == OPEN {
        rotate(m, now)
    }
    release(m, now, dispatch);
    if mode == OPEN {
        crate::swap::on_tick(d, dispatch)?;
        crate::margin::on_tick(d, now, dispatch)?;
        crate::insurance::settle_margin(d)?;
        crate::insurance::settle(d)?;
        crate::vault::on_tick(d, dispatch)?;
        levels(&mut d.markets[0], now);
    }
    Ok(())
}
fn active(m: &Market, id: u8) -> bool {
    m.round != 0 || m.players[id as usize - 1].used != 0
}
pub(crate) fn staged(d: &Data, id: u8) -> usize {
    let m = &d.markets[0];
    m.orders[..m.tickets as usize]
        .iter()
        .filter(|t| t.owner == id && t.status == STAGED)
        .count()
        + (crate::swap::staged(d, id) + crate::margin::staged(d, id))
}
fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    if a.who == Principal::anonymous() {
        return Err(1);
    }
    if a.mode > RANKED || d.markets[a.mode as usize].round != a.round {
        return Err(2);
    }
    if a.op >= 30 {
        if a.mode != OPEN {
            return Err(2);
        }
        if !matches!(a.op,70..=79|83|90..=94)
            && !seat(&d.markets[0], a.who).is_some_and(|id| active(&d.markets[0], id))
        {
            return Err(4);
        }
        return match a.op {
            30..=39 => crate::vault::apply(d, a),
            40..=49 => crate::insurance::apply(d, a),
            50..=69 => crate::margin::apply(d, a),
            70..=79 => crate::funding::apply(d, a),
            80..=89 => crate::swap::apply(d, a),
            90..=99 => crate::oracle::apply(d, a),
            _ => Err(5),
        };
    }
    let extras = if a.mode == OPEN && matches!(a.op, PLACE | MARKET | FOK | POST) {
        seat(&d.markets[0], a.who).map_or(0, |id| {
            crate::swap::staged(d, id) + crate::margin::staged(d, id)
        })
    } else {
        0
    };
    if a.mode==OPEN && a.op==CANCEL && a.key>0 && a.key<=d.markets[0].tickets as u64 {
        let open=&d.markets[0];
        let t=&open.orders[a.key as usize-1];
        if t.status==STAGED && t.kind != 3 && seat(open,a.who)==Some(t.owner) && !expired(t,a.now)
            && a.now.saturating_sub(t.created_ns)<15*SECOND && crate::oracle::in_flight(d,t.created_ns,a.now) {
            return Err(9);
        }
    }
    let m = &mut d.markets[a.mode as usize];
    let at = phase(m, a.now);
    let owner = seat(m, a.who);
    match a.op {
        GRANT if a.mode == OPEN => {
            if let Some(id)=owner {
                return Err(if m.players[id as usize-1].granted==1{REPLAY}else{13});
            }
            let id = register(m, a.who)?;
            m.players[id as usize-1].granted=1;
            credit(m, id, 0, GRANT_SIZE, GRANT_SIZE)
        }
        JOIN if a.mode == RANKED => {
            if owner.is_some() {
                return Err(REPLAY);
            }
            if at != 0 {
                return Err(3);
            }
            register(m, a.who).map(|_| ())
        }
        START if a.mode == RANKED => {
            if at != 0 {
                return Err(3);
            }
            if m.count == 0 {
                return Err(15);
            }
            if !(30..=86400).contains(&a.amount) {
                return Err(5);
            }
            m.end_ns = a.now.checked_add(a.amount * SECOND).ok_or(5u8)?;
            m.phase = 1;
            m.last_tick_ns = a.now;
            for p in &mut m.players[..m.count as usize] {
                p.cash = GRANT_SIZE
            }
            Ok(())
        }
        TICK => tick(d, a.mode, a.now, a.now, a.price),
        FINALIZE if a.mode == RANKED => {
            if at == 3 && a.price == m.mark {
                return Err(REPLAY);
            }
            if at != 2 {
                return Err(3);
            }
            if a.price == 0 || a.price != m.mark || m.last_tick_ns == 0 {
                return Err(17);
            }
            close_orders(m, a.now, true);
            m.phase = 3;
            Ok(())
        }
        NEXT if a.mode == RANKED => {
            if at != 3 {
                return Err(3);
            }
            let rows = standings(d, RANKED);
            d.previous.fill(ResultRow::default());
            for (prev, r) in d.previous.iter_mut().zip(rows) {
                *prev = ResultRow {
                    player: r.player,
                    rank: r.rank,
                    score: r.score,
                };
            }
            d.markets[1] = fresh(a.round.checked_add(1).ok_or(7u8)?);
            Ok(())
        }
        DEPOSIT | WITHDRAW | PLACE | MARKET | FOK | POST | CANCEL => {
            let id = owner.filter(|&id| active(m, id)).ok_or(4u8)?;
            if a.op != CANCEL {
                check_receipt(m, id, a)?
            }
            if at != 1 {
                return Err(3);
            }
            match a.op {
                CANCEL => cancel(m, id, a),
                PLACE | MARKET | FOK | POST => place(m, id, a, extras),
                _ => movement(m, id, a),
            }
        }
        _ => Err(5),
    }
}
pub(crate) fn decide(d: &Data, a: &Action) -> Result<Box<Data>, u8> {
    let mut next = Box::new(*d);
    apply(&mut next, a)?;
    Ok(next)
}
fn score(d: &Data, mode: u8, id: u8) -> i64 {
    let m = &d.markets[mode as usize];
    if m.phase == 0 {
        return 0;
    }
    let p = &m.players[id as usize - 1];
    let value = p.cash as i128 + p.retired as i128 + product(p.sol, m.mark) as i128;
    let net = if mode == RANKED {
        value - GRANT_SIZE as i128
    } else {
        value
            + crate::margin::value(d, id) as i128
            + crate::insurance::value(d, id) as i128
            + crate::vault::value(d, id) as i128
            + crate::swap::value(d, id) as i128
            - crate::funding::benchmark(d, id) as i128
            - p.flow_cash as i128
            - p.flow_sol as i128 * m.mark as i128 / UNIT as i128
    };
    i64::try_from(net).expect("bounded play holdings")
}
fn standings(d: &Data, mode: u8) -> Vec<Row> {
    let m = &d.markets[mode as usize];
    let mut rows: Vec<_> = (1..=m.count)
        .filter(|&id| active(m, id))
        .map(|id| Row {
            player: id.into(),
            rank: 0,
            score: score(d, mode, id),
        })
        .collect();
    rows.sort_by(|x, y| y.score.cmp(&x.score).then(x.player.cmp(&y.player)));
    if m.phase != 0 {
        for i in 0..rows.len() {
            rows[i].rank = if mode == RANKED && i > 0 && rows[i - 1].score == rows[i].score {
                rows[i - 1].rank
            } else {
                i as u32 + 1
            };
        }
    }
    rows
}
pub(crate) fn snapshot(d: &Data, mode: u8, who: Principal, now: u64) -> Snapshot {
    let m = &d.markets[mode as usize];
    let id = seat(m, who).filter(|&id| active(m, id)).unwrap_or(0);
    let p = seat(m, who)
        .map(|id| m.players[id as usize - 1])
        .unwrap_or_default();
    let mut orders = vec![];
    let mut book = vec![];
    for (i, t) in m.orders[..m.tickets as usize].iter().enumerate() {
        let remaining = t.quantity - t.filled;
        if id == t.owner {
            orders.push(Order {
                kind: t.kind,
                id: i as u64 + 1,
                key: t.key,
                side: t.side,
                quantity: t.quantity,
                price: t.price,
                filled: t.filled,
                remaining,
                fee: t.fee,
                status: t.status,
                created: t.created_ns / SECOND,
                deadline_ns: t.deadline_ns,
            })
        }
        if t.status == RESTING && !expired(t, now) {
            book.push(Quote {
                side: t.side,
                quantity: remaining,
                price: t.price,
            })
        }
    }
    let trades = (m.fills.saturating_sub(TAPE as u64)..m.fills)
        .rev()
        .map(|n| {
            let f = m.trades[n as usize % TAPE];
            Fill {
                id: f.id,
                quantity: f.quantity,
                price: f.price,
                buyer: f.buyer.into(),
                seller: f.seller.into(),
            }
        })
        .collect();
    Snapshot {
        mode,
        round: m.round,
        phase: phase(m, now),
        now: now / SECOND,
        end: m.end_ns / SECOND,
        mark: m.mark,
        member: id != 0,
        player: id.into(),
        cash: p.cash,
        sol: p.sol,
        held_cash: if id == 0 { 0 } else { held(m, id, 0) },
        held_sol: if id == 0 { 0 } else { held(m, id, 1) },
        retired: p.retired,
        allowance: if mode == OPEN {
            CAP - p.used - p.pending_cost
        } else {
            0
        },
        maker_bps10: rate(p.level, true),
        taker_bps10: rate(p.level, false),
        level: p.level,
        score: if id == 0 { 0 } else { score(d, mode, id) },
        orders,
        book,
        standings: standings(d, mode),
        trades,
    }
}

#[cfg(test)]
mod differential;
mod market;

//! Price history has its own Store owner. A successful decision touches at
//! most one diagnostic row and one market, regardless of earlier traffic.
use super::{Market, Open, Round, SECOND, breaker, math, memory::current::Data};
use cdk_rsx::Principal;

pub(super) const WINDOW: u64 = 120;
pub(super) const TIMEOUT: u64 = 8 * SECOND;

#[derive(Clone, Copy)]
pub(super) enum Op {
    Begin(u64),
    Report {
        round: u64,
        slot: u8,
        price: u128,
        who: Principal,
    },
    Anchor {
        sequence: u64,
        rate: u64,
        decimals: u32,
        priced_seconds: u64,
        who: Principal,
    },
    Finish(u64),
    // Only the local Reactor driver can finish a long-expired active row.
    Timer(u64),
}

pub(super) struct Command {
    pub asset: u8,
    pub epoch: u64,
    pub now: u64,
    pub op: Op,
}

pub(super) fn configure(d: &Data, a: &(u64, [Principal; 9])) -> Result<bool, u8> {
    let (epoch, publishers) = a;
    if *epoch == 0
        || publishers
            .iter()
            .enumerate()
            .any(|(i, p)| !crate::engine::personal(*p) || publishers[..i].contains(p))
    {
        return Err(5);
    }
    if d.epoch == *epoch && d.publishers == *publishers {
        return Ok(false);
    }
    if d.epoch.checked_add(1) != Some(*epoch) {
        return Err(10);
    }
    Ok(true)
}

pub(super) fn key(asset: u8, id: u64) -> (u8, u8) {
    (asset, (id % WINDOW) as u8)
}

pub(super) fn market(d: &Data, asset: u8, epoch: u64) -> Result<&Market, u8> {
    if !(1..=4).contains(&asset) {
        return Err(2);
    }
    if epoch == 0 {
        return Err(5);
    }
    if epoch != d.epoch {
        return Err(10);
    }
    Ok(&d.markets[asset as usize - 1])
}

pub(super) fn sample(d: &Data, asset: u8, id: u64, now: u64) -> Result<Round, u8> {
    if id == 0 {
        return Err(5);
    }
    d.rounds
        .get(&key(asset, id))
        .copied()
        .filter(|r| {
            r.id == id
                && r.epoch == d.epoch
                && r.dispatch_ns <= now
                && now - r.dispatch_ns < WINDOW * SECOND
        })
        .ok_or(8)
}

fn close(m: &mut Market, r: &mut Round, now: u64, reason: u8, gate: Option<math::Gate>) {
    r.reason = reason;
    r.decision_mask = r.mask;
    r.closed_ns = now;
    r.observed_ns = (0..8)
        .filter(|&i| r.prices[i] > 0)
        .map(|i| r.arrivals[i])
        .min()
        .unwrap_or(now);
    if reason == 4 {
        r.outcome = 6;
    } else {
        let gate = gate.unwrap_or_else(|| math::gate(&r.prices));
        breaker::judge(m, r, gate.quality.then_some(gate.price));
    }
    let i = m
        .active
        .iter()
        .position(|o| o.id == r.id)
        .expect("active price round");
    if i == 0 {
        m.active[0] = m.active[1];
    }
    m.active[1] = Open::default();
}

fn due(m: &mut Market, r: &mut Round, now: u64) {
    if r.closed_ns != 0 {
        return;
    }
    let age = now - r.dispatch_ns;
    if age >= TIMEOUT {
        close(m, r, now, if age >= 2 * TIMEOUT { 4 } else { 3 }, None);
    }
}

fn receive(m: &mut Market, r: &mut Round, slot: usize, price: u128, now: u64) {
    // At equality the decision precedes the new sample. A diagnostic
    // update must never enter a sealed mask or change publication clocks.
    due(m, r, now);
    r.arrivals[slot] = now;
    r.prices[slot] = price;
    r.mask |= 1 << slot;
    if r.closed_ns != 0 {
        return;
    }
    if r.mask == u8::MAX {
        close(m, r, now, 2, None);
    } else if price > 0 && r.mask.count_ones() >= 5 {
        let q = math::gate(&r.prices);
        if q.survivors >= 5 && q.quality {
            close(m, r, now, 1, Some(q));
        }
    }
}

pub(super) struct Change {
    asset: u8,
    market: Market,
    row: Option<Round>,
}

pub(super) fn decide(d: &Data, a: &Command) -> Result<Option<Change>, u8> {
    let Command {
        asset,
        epoch,
        now,
        op,
    } = *a;
    let mut m = *market(d, asset, epoch)?;
    if now == 0 {
        return Err(5);
    }
    let row = match op {
        Op::Begin(id) => {
            if id == 0 {
                return Err(5);
            }
            if id <= m.latest {
                sample(d, asset, id, now)?;
                return Ok(None);
            }
            if m.latest.checked_add(1) != Some(id) {
                return Err(10);
            }
            if now.checked_add(2 * TIMEOUT).is_none() {
                return Err(5);
            }
            if m.latest != 0 && now.saturating_sub(m.started_ns) < SECOND {
                return Err(7);
            }
            // A stalled driver can leave #1 active while the second slot
            // admits and closes #2 through #120. At +120 s the first row
            // is no longer observable. Remove its active reference before
            // #121 can reuse the physical slot. Forgetting never publishes.
            if m.active[0].id != 0 && now.saturating_sub(m.active[0].dispatch_ns) >= WINDOW * SECOND
            {
                let later = m.active[1];
                m.active = [Open::default(); 2];
                if later.id != 0 && now.saturating_sub(later.dispatch_ns) < WINDOW * SECOND {
                    m.active[0] = later;
                }
            }
            let free = m.active.iter_mut().find(|o| o.id == 0).ok_or(7u8)?;
            *free = Open {
                id,
                dispatch_ns: now,
            };
            m.latest = id;
            m.started_ns = now;
            Some(Round {
                epoch,
                id,
                dispatch_ns: now,
                ..Default::default()
            })
        }
        Op::Report {
            round,
            slot,
            price,
            who,
        } => {
            if slot >= 8 || price >= math::SOURCE_LIMIT {
                return Err(5);
            }
            if d.publishers[slot as usize] != who {
                return Err(1);
            }
            let mut r = sample(d, asset, round, now)?;
            if r.mask & (1 << slot) != 0 {
                return if r.prices[slot as usize] == price {
                    Ok(None)
                } else {
                    Err(10)
                };
            }
            receive(&mut m, &mut r, slot as usize, price, now);
            Some(r)
        }
        Op::Finish(id) | Op::Timer(id) => {
            let mut r = if matches!(op, Op::Timer(_)) {
                d.rounds
                    .get(&key(asset, id))
                    .copied()
                    .filter(|r| r.id == id && r.epoch == epoch && r.dispatch_ns <= now)
                    .ok_or(8u8)?
            } else {
                sample(d, asset, id, now)?
            };
            if r.closed_ns != 0 {
                return Ok(None);
            }
            if now - r.dispatch_ns < TIMEOUT {
                return Err(12);
            }
            due(&mut m, &mut r, now);
            Some(r)
        }
        Op::Anchor {
            who,
            sequence,
            rate,
            decimals,
            priced_seconds,
        } => {
            if d.publishers[8] != who {
                return Err(1);
            }
            if sequence == 0 || priced_seconds % 60 != 0 {
                return Err(5);
            }
            let priced = priced_seconds.checked_mul(SECOND).ok_or(5u8)?;
            if sequence == m.sequence
                && (m.rate, m.decimals, m.priced_seconds) == (rate, decimals, priced_seconds)
            {
                return Ok(None);
            }
            if m.sequence.checked_add(1) != Some(sequence) {
                return Err(10);
            }
            m.sequence = sequence;
            m.rate = rate;
            m.decimals = decimals;
            m.priced_seconds = priced_seconds;
            let at = if priced == 0 { now } else { priced.min(now) };
            // A future pricing minute can be clamped to two different receipt
            // times. Advancing the sequence must not refresh that same evidence.
            if at > m.anchor_ns
                && (priced_seconds == 0 || priced_seconds > m.last_known_minute)
                && let Some(value) = math::anchor_e8(rate, decimals)
            {
                m.anchor = value;
                m.anchor_ns = at;
                m.last_known_minute = m.last_known_minute.max(priced_seconds);
            }
            None
        }
    };
    Ok(Some(Change {
        asset,
        market: m,
        row,
    }))
}

pub(super) fn apply(d: &mut Data, change: Option<Change>) {
    if let Some(Change { asset, market, row }) = change {
        if let Some(row) = row {
            d.rounds.insert(key(asset, row.id), row);
        }
        d.markets[asset as usize - 1] = market;
    }
}

pub(super) fn rotate(
    d: &Data,
    a: &(u64, [Principal; 9]),
) -> Result<Option<(u64, [Principal; 9])>, u8> {
    Ok(configure(d, a)?.then_some(*a))
}
pub(super) fn install(d: &mut Data, change: Option<(u64, [Principal; 9])>) {
    if let Some((epoch, publishers)) = change {
        d.epoch = epoch;
        d.publishers = publishers;
        d.markets = [Market::default(); 4];
    }
}

/// Validate publisher membership, immutable decision masks and the exact
/// rows used to rearm the scheduler. No time, writes or peer lookups here.
pub(super) fn consistent(d: &Data) -> bool {
    if d.rounds.len() > 4 * WINDOW as usize {
        return false;
    }
    if d.epoch == 0 {
        return d.publishers == [Principal::anonymous(); 9]
            && d.rounds.is_empty()
            && d.markets
                .iter()
                .all(|m| m.latest == 0 && m.sequence == 0 && m.active.iter().all(|o| o.id == 0));
    }
    if configure(d, &(d.epoch, d.publishers)) != Ok(false) {
        return false;
    }
    for (i, m) in d.markets.iter().enumerate() {
        let asset = i as u8 + 1;
        if m.source > 2
            || m.published > m.latest
            || m.accepted > m.latest
            || m.fallbacks > m.accepted
            || (m.source == 0) != (m.price == 0)
            || (m.source == 0) != (m.published == 0)
            || (m.source == 0) != (m.accepted == 0)
            || m.dispatch_ns > m.applied_ns
            || m.observed_ns > m.applied_ns
            || (m.source == 1 && m.observed_ns < m.dispatch_ns)
            || (m.anchor == 0) != (m.anchor_ns == 0)
            || m.last_known_minute % 60 != 0
            || (m.last_known_minute != 0 && m.anchor == 0)
            || (m.pending == 0) != (m.first_ns == 0)
            || (m.pending == 0) != (m.latest_ns == 0)
            || m.first_ns > m.latest_ns
            || (m.pending > 0 && m.first_ns <= m.observed_ns)
            || m.active[1].id != 0 && (m.active[0].id == 0 || m.active[0].id >= m.active[1].id)
        {
            return false;
        }
        if m.latest != 0
            && !d.rounds.get(&key(asset, m.latest)).is_some_and(|r| {
                r.id == m.latest && r.epoch == d.epoch && r.dispatch_ns == m.started_ns
            })
        {
            return false;
        }
        for open in m.active.iter().filter(|o| o.id != 0) {
            if open.id > m.latest
                || !d.rounds.get(&key(asset, open.id)).is_some_and(|r| {
                    r.epoch == d.epoch
                        && r.id == open.id
                        && r.dispatch_ns == open.dispatch_ns
                        && r.closed_ns == 0
                })
            {
                return false;
            }
        }
    }
    d.rounds.iter().all(|(&(asset, index), r)| {
        if !(1..=4).contains(&asset)
            || r.id == 0
            || r.epoch == 0
            || r.epoch > d.epoch
            || key(asset, r.id).1 != index
            || r.dispatch_ns == 0
            || r.decision_mask & !r.mask != 0
        {
            return false;
        }
        if r.epoch != d.epoch {
            return true;
        }
        let m = &d.markets[asset as usize - 1];
        if r.id > m.latest
            || r.dispatch_ns > m.started_ns
            || (0..8).any(|i| {
                let at = r.arrivals[i];
                (at == 0) != (r.mask & (1 << i) == 0)
                    || (at == 0 && r.prices[i] != 0)
                    || r.prices[i] >= math::SOURCE_LIMIT
                    || (at != 0 && at < r.dispatch_ns)
                    || (r.decision_mask & (1 << i) != 0 && at > r.closed_ns)
            })
        {
            return false;
        }
        if r.closed_ns == 0 {
            return r.reason == 0
                && r.outcome == 0
                && r.observed_ns == 0
                && r.decision_mask == 0
                && (m.active.iter().any(|o| o.id == r.id)
                    || m.started_ns - r.dispatch_ns >= WINDOW * SECOND);
        }
        let oldest = (0..8)
            .filter(|i| r.decision_mask & (1 << i) != 0 && r.prices[*i] > 0)
            .map(|i| r.arrivals[i])
            .min()
            .unwrap_or(r.closed_ns);
        r.closed_ns >= r.dispatch_ns
            && oldest == r.observed_ns
            && (1..=4).contains(&r.reason)
            && (1..=6).contains(&r.outcome)
            && (r.reason == 4) == (r.outcome == 6)
            && (r.candidate > 0) == (r.outcome <= 3)
            && (r.candidate_ns > 0) == (r.outcome <= 3)
    })
}

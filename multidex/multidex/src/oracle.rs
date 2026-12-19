//! Recorded simulator for the open SOL feed. Every arrival and sweep is a
//! controller action at IC time. There is no network call or automatic
//! heartbeat here. Feed IDs are sequential within a persisted epoch.
mod math;

use crate::{
    Action,
    engine::{OPEN, REPLAY, SECOND, UNIT, tick},
    venue::memory::v1::Data,
};
use cdk_rsx_engine_nyxus::NyxusData;
use math::aggregate;

const BEGIN: u8 = 90;
const REPORT: u8 = 91;
const SWEEP: u8 = 92;
const ANCHOR: u8 = 93;
const ROLL: u8 = 94;
const MAX_SOURCE: u64 = 1_000_000 * UNIT;
const MAX_MARK: u64 = 100_000 * UNIT;
const DEADLINE: u64 = 8 * SECOND;
const ABANDON: u64 = 2 * DEADLINE;
const HISTORY: usize = 120;
const RETAIN: u64 = HISTORY as u64 * SECOND;

// Why the decision was made.
const COLLECTING: u8 = 0;
const QUORUM: u8 = 1;
const COMPLETE: u8 = 2;
const TIMEOUT: u8 = 3;
const ABANDONED: u8 = 4;
// What changed. A decision and a successful price application are distinct.
const PRIMARY: u8 = 1;
const FALLBACK: u8 = 2;
const PENDING: u8 = 3;
const WEAK: u8 = 4;
const STALE: u8 = 5;
const OUT_OF_RANGE: u8 = 6;

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Flight {
    dispatch: u64,
    oldest: u64,
    prices: [u64; 8],
    replies: u8,
    decision: u8,
    reason: u8,
    outcome: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Feed {
    epoch: u64,
    fetch: u64,
    anchor_id: u64,
    anchor: u64,
    priced_secs: u64,
    anchor_at: u64,
    jump: u64,
    jump_at: u64,
    jump_base_tick: u64,
    alarm_at: u64,
    alarm_bps: u64,
    finalized: u64,
    accepted: u64,
    fallbacks: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Default, NyxusData)]
struct Publication {
    epoch: u64,
    fetch: u64,
    source: u8,
    dispatch: u64,
    observed: u64,
    applied: u64,
}

#[repr(C)]
#[derive(Clone, Copy, NyxusData)]
pub(crate) struct State {
    feed: Feed,
    last: Publication,
    flights: [Flight; HISTORY],
}

impl Default for State {
    fn default() -> Self {
        Self {
            feed: Feed {
                epoch: 1,
                ..Feed::default()
            },
            last: Publication::default(),
            flights: [Flight::default(); HISTORY],
        }
    }
}

fn index(id: u64) -> usize {
    (id % HISTORY as u64) as usize
}

// One dispatch per second, so no slot can be reused before 120 seconds.
// A stale callback can never address its successor even across a rollover.
fn retained(s: &State, id: u64, now: u64) -> bool {
    id != 0
        && id <= s.feed.fetch
        && s.feed.fetch - id < HISTORY as u64
        && now.saturating_sub(s.flights[index(id)].dispatch) < RETAIN
}

pub(crate) fn in_flight(d: &Data, created: u64, now: u64) -> bool {
    let s = &d.oracle;
    let f = &s.flights[index(s.feed.fetch)];
    s.feed.fetch != 0
        && f.reason == COLLECTING
        && created < f.dispatch
        && now.saturating_sub(f.dispatch) < ABANDON
}

pub(crate) fn observed(d: &Data) -> u64 {
    // A direct manual tick is a separate simulator action, with no delay.
    // Oracle publications install their observation BEFORE the release pass.
    if d.markets[0].last_tick_ns > d.oracle.last.applied {
        d.markets[0].last_tick_ns
    } else {
        d.oracle.last.observed
    }
}

pub(crate) fn pending(d: &Data) -> bool {
    d.oracle.feed.jump != 0 && d.oracle.feed.jump_base_tick == d.markets[0].last_tick_ns
}

fn within(price: u64, base: u64, bps: u64) -> bool {
    price.abs_diff(base) * 10_000 <= base * bps
}

impl Feed {
    fn fresh_anchor(&self, now: u64) -> bool {
        self.anchor != 0 && self.anchor_at <= now && now - self.anchor_at <= 180 * SECOND
    }

    fn accepts(&mut self, price: u64, sample: u64, base: u64, base_tick: u64) -> bool {
        if base == 0 || within(price, base, 250) {
            self.jump = 0;
            self.jump_at = 0;
            return true;
        }
        let age = sample.saturating_sub(self.jump_at);
        if self.jump == 0 || self.jump_base_tick != base_tick || age > 300 * SECOND {
            self.jump = price;
            self.jump_at = sample;
            self.jump_base_tick = base_tick;
            return false;
        }
        if within(price, self.jump, 50) {
            if age < 30 * SECOND {
                return false;
            }
            self.jump = 0;
            self.jump_at = 0;
            return true;
        }
        if (price > base) != (self.jump > base) {
            self.jump_at = sample;
        }
        self.jump = price;
        false
    }
}

fn settle(d: &mut Data, flight: &Flight, now: u64) -> Result<u8, u8> {
    let sample = if flight.oldest == 0 {
        now
    } else {
        flight.oldest
    };
    let standing = observed(d);
    let market = &d.markets[0];
    if sample <= standing || flight.dispatch <= market.last_tick_ns {
        return Ok(STALE);
    }
    let agg = aggregate(&flight.prices, flight.decision);
    let feed = &mut d.oracle.feed;
    let (price, observation, source) = if agg.quality {
        if !(UNIT..=MAX_MARK).contains(&agg.price) {
            return Ok(OUT_OF_RANGE);
        }
        if feed.fresh_anchor(now) {
            let bps = (agg.price.abs_diff(feed.anchor) * 10_000).div_ceil(feed.anchor);
            (feed.alarm_at, feed.alarm_bps) = if bps > 300 { (now, bps) } else { (0, 0) };
        }
        (agg.price, sample, PRIMARY)
    } else {
        if !feed.fresh_anchor(now) {
            return Ok(WEAK);
        }
        if feed.anchor_at <= standing {
            return Ok(STALE);
        }
        (feed.anchor, feed.anchor_at, FALLBACK)
    };
    if !feed.accepts(price, observation, market.mark, market.last_tick_ns) {
        return Ok(PENDING);
    }
    feed.accepted += 1;
    feed.fallbacks += u64::from(source == FALLBACK);
    d.oracle.last = Publication {
        epoch: feed.epoch,
        fetch: feed.fetch,
        source,
        dispatch: flight.dispatch,
        observed: observation,
        applied: now,
    };
    // Mark, immutable publication clocks and downstream fills commit together.
    tick(d, OPEN, now, flight.dispatch, price)?;
    Ok(source)
}

fn finish(d: &mut Data, now: u64, reason: u8) -> Result<(), u8> {
    let idx = index(d.oracle.feed.fetch);
    let f = &mut d.oracle.flights[idx];
    if f.reason != COLLECTING {
        return Err(REPLAY);
    }
    f.reason = reason;
    f.decision = f.replies;
    d.oracle.feed.finalized += 1;
    if reason != ABANDONED {
        let flight = *f;
        d.oracle.flights[idx].outcome = settle(d, &flight, now)?;
    }
    Ok(())
}

fn begin(d: &mut Data, id: u64, now: u64) -> Result<(), u8> {
    let last = d.oracle.feed.fetch;
    if id <= last {
        return Err(if retained(&d.oracle, id, now) {
            REPLAY
        } else {
            13
        });
    }
    if last.checked_add(1) != Some(id) {
        return Err(5);
    }
    if last != 0 {
        let prior = &d.oracle.flights[index(last)];
        let age = now.saturating_sub(prior.dispatch);
        if age < SECOND {
            return Err(3);
        }
        if prior.reason == COLLECTING {
            if age < ABANDON {
                return Err(3);
            }
            finish(d, now, ABANDONED)?;
        }
    }
    d.oracle.feed.fetch = id;
    d.oracle.flights[index(id)] = Flight {
        dispatch: now,
        ..Flight::default()
    };
    Ok(())
}

fn report(d: &mut Data, a: &Action) -> Result<(), u8> {
    if a.side >= 8 || a.price > MAX_SOURCE {
        return Err(5);
    }
    if !retained(&d.oracle, a.key, a.now) {
        return Err(8);
    }
    let idx = index(a.key);
    let f = &d.oracle.flights[idx];
    let bit = 1_u8 << a.side;
    if f.replies & bit != 0 {
        return Err(if f.prices[a.side as usize] == a.price {
            REPLAY
        } else {
            10
        });
    }
    if f.reason == COLLECTING && a.now.saturating_sub(f.dispatch) >= ABANDON {
        finish(d, a.now, ABANDONED)?;
    }
    let f = &mut d.oracle.flights[idx];
    f.replies |= bit;
    f.prices[a.side as usize] = a.price;
    if f.reason != COLLECTING {
        // Preserve decision mask and sample clock even on late successes.
        return Ok(());
    }
    if a.price != 0 && f.oldest == 0 {
        f.oldest = a.now;
    }
    if f.replies == u8::MAX {
        return finish(d, a.now, COMPLETE);
    }
    if f.replies.count_ones() >= 5 {
        let agg = aggregate(&f.prices, f.replies);
        if agg.quality && agg.survivors >= 5 {
            return finish(d, a.now, QUORUM);
        }
    }
    Ok(())
}

fn anchor(feed: &mut Feed, a: &Action) -> Result<(), u8> {
    if a.key == feed.anchor_id {
        return Err(if (a.price, a.amount) == (feed.anchor, feed.priced_secs) {
            REPLAY
        } else {
            10
        });
    }
    if a.key < feed.anchor_id {
        return Err(13);
    }
    if feed.anchor_id.checked_add(1) != Some(a.key) || !(UNIT..=MAX_MARK).contains(&a.price) {
        return Err(5);
    }
    feed.anchor_id = a.key;
    feed.anchor = a.price;
    feed.priced_secs = a.amount;
    feed.anchor_at = if a.amount == 0 {
        a.now
    } else {
        a.amount.saturating_mul(SECOND).min(a.now)
    };
    Ok(())
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    if a.extra != d.oracle.feed.epoch {
        if a.op == ROLL && a.extra > 0 && a.extra.checked_add(1) == Some(d.oracle.feed.epoch) {
            return Err(REPLAY);
        }
        return Err(2);
    }
    if a.key == 0 && a.op != ROLL {
        return Err(5);
    }
    match a.op {
        BEGIN => begin(d, a.key, a.now),
        REPORT => report(d, a),
        SWEEP => {
            if !retained(&d.oracle, a.key, a.now) {
                return Err(8);
            }
            let f = &d.oracle.flights[index(a.key)];
            if f.reason != COLLECTING {
                return Err(REPLAY);
            }
            let age = a.now.saturating_sub(f.dispatch);
            if age < DEADLINE {
                return Err(3);
            }
            finish(d, a.now, if age >= ABANDON { ABANDONED } else { TIMEOUT })
        }
        ANCHOR => anchor(&mut d.oracle.feed, a),
        ROLL => {
            // Previous slots become inaccessible and each new ID initializes
            // its slot. Preserve the standing mark and its actual clocks.
            d.oracle.feed = Feed {
                epoch: a.extra.checked_add(1).ok_or(5u8)?,
                ..Feed::default()
            };
            Ok(())
        }
        _ => Err(5),
    }
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn oracle_begin(epoch: u64, fetch: u64) -> u8 {
    crate::extended_request(BEGIN, OPEN, 0, fetch, 0, 0, 0, epoch)
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn oracle_report(epoch: u64, fetch: u64, source: u8, price: u64) -> u8 {
    crate::extended_request(REPORT, OPEN, 0, fetch, source, 0, price, epoch)
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn oracle_sweep(epoch: u64, fetch: u64) -> u8 {
    crate::extended_request(SWEEP, OPEN, 0, fetch, 0, 0, 0, epoch)
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn oracle_anchor(epoch: u64, id: u64, price: u64, priced_secs: u64) -> u8 {
    crate::extended_request(ANCHOR, OPEN, 0, id, 0, priced_secs, price, epoch)
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn oracle_roll(epoch: u64) -> u8 {
    crate::extended_request(ROLL, OPEN, 0, 0, 0, 0, 0, epoch)
}

#[cdk_rsx::dto]
pub struct Sample {
    pub available: bool,
    pub dispatch_ns: u64,
    pub first_reading_ns: u64,
    pub prices: Vec<u64>,
    pub replies: u8,
    pub decision: u8,
    pub late: u8,
    pub reason: u8,
    pub outcome: u8,
    pub decision_price: u64,
    pub latest_price: u64,
    pub survivors: u8,
    pub dispersion_bps: u64,
    pub quality: bool,
    pub usd_count: u8,
    pub usdt_count: u8,
    pub gap_bps: u64,
    pub diverged: bool,
}

#[cdk_rsx::dto]
pub struct OracleView {
    pub now_ns: u64,
    pub epoch: u64,
    pub fetch: u64,
    pub mark: u64,
    pub mark_epoch: u64,
    pub mark_fetch: u64,
    pub mark_source: u8,
    pub dispatched_ns: u64,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub pending_price: u64,
    pub pending_since_ns: u64,
    pub anchor_id: u64,
    pub anchor: u64,
    pub anchor_ns: u64,
    pub anchor_fresh: bool,
    pub alarm_ns: u64,
    pub alarm_bps: u64,
    pub finalized: u64,
    pub accepted: u64,
    pub fallbacks: u64,
    pub sample: Sample,
}

fn sample(s: &State, epoch: u64, id: u64, now: u64) -> Sample {
    let available = epoch == s.feed.epoch && retained(s, id, now);
    let f = if available {
        s.flights[index(id)]
    } else {
        Flight::default()
    };
    let latest = aggregate(&f.prices, f.replies);
    let decided = aggregate(&f.prices, f.decision);
    Sample {
        available,
        dispatch_ns: f.dispatch,
        first_reading_ns: f.oldest,
        prices: f.prices.to_vec(),
        replies: f.replies,
        decision: f.decision,
        late: if f.reason == COLLECTING {
            0
        } else {
            (f.replies & !f.decision).count_ones() as u8
        },
        reason: f.reason,
        outcome: f.outcome,
        decision_price: decided.price,
        latest_price: latest.price,
        survivors: latest.survivors,
        dispersion_bps: latest.dispersion_bps,
        quality: latest.quality,
        usd_count: latest.usd_count,
        usdt_count: latest.usdt_count,
        gap_bps: latest.gap_bps,
        diverged: latest.gap_bps > 100,
    }
}

fn view(d: &Data, now: u64) -> OracleView {
    let feed = &d.oracle.feed;
    let last = &d.oracle.last;
    let m = &d.markets[0];
    let manual = m.last_tick_ns > last.applied;
    OracleView {
        now_ns: now,
        epoch: feed.epoch,
        fetch: feed.fetch,
        mark: m.mark,
        mark_epoch: if manual { 0 } else { last.epoch },
        mark_fetch: if manual { 0 } else { last.fetch },
        mark_source: if manual { 0 } else { last.source },
        dispatched_ns: if manual {
            m.last_tick_ns
        } else {
            last.dispatch
        },
        observed_ns: observed(d),
        applied_ns: m.last_tick_ns,
        pending_price: if pending(d) { feed.jump } else { 0 },
        pending_since_ns: if pending(d) { feed.jump_at } else { 0 },
        anchor_id: feed.anchor_id,
        anchor: feed.anchor,
        anchor_ns: feed.anchor_at,
        anchor_fresh: feed.fresh_anchor(now),
        alarm_ns: feed.alarm_at,
        alarm_bps: feed.alarm_bps,
        finalized: feed.finalized,
        accepted: feed.accepted,
        fallbacks: feed.fallbacks,
        sample: sample(&d.oracle, feed.epoch, feed.fetch, now),
    }
}

#[cdk_rsx::query]
fn oracle_state() -> OracleView {
    let now = cdk_rsx::api::time();
    crate::runtime::inspect(|d| view(d, now))
}

#[cdk_rsx::query]
fn oracle_fetch(epoch: u64, fetch: u64) -> Sample {
    let now = cdk_rsx::api::time();
    crate::runtime::inspect(|d| sample(&d.oracle, epoch, fetch, now))
}

#[cfg(test)]
mod tests;

//! Local USD reference data, independent of the customer book, ICRC
//! custody and the bounded economic journal. No public method in this
//! owner receives a spending capability or a user-controlled clock.
mod breaker;
mod math;
pub mod memory;
mod reducer;
#[cfg(test)]
mod tests;
pub(crate) mod timer;

use crate::{root, state::SECOND};
use cdk_rsx::{Principal, api};
use cdk_rsx_reactor::{WorkPriority, scheduler::Lease};
use cdk_rsx_store::{
    Access, Result, Scope,
    reducer::{dispatch, pure},
};
use memory::current::{self as Mem, Market, Open, Round};
use reducer::{Command, Op};
use std::cell::OnceCell;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Prices {
    price_wake: OnceCell<Lease<WorkPriority>>,
    pub(crate) venue: OnceCell<std::rc::Weak<crate::venue::Venue>>,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct Mark {
    pub code: u8,
    pub asset: u8,
    pub epoch: u64,
    pub now_ns: u64,
    pub latest: u64,
    pub active: Vec<u64>,
    pub published: u64,
    pub price: u128,
    pub source: u8,
    pub dispatch_ns: u64,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub accepted: u64,
    pub fallbacks: u64,
    pub pending: u128,
    pub first_ns: u64,
    pub latest_ns: u64,
    pub anchor: u128,
    pub anchor_ns: u64,
    pub sequence: u64,
    pub warning_bps: u128,
    pub warning_ns: u64,
    pub publishers: Vec<Principal>,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct Sample {
    pub code: u8,
    pub asset: u8,
    pub epoch: u64,
    pub round: u64,
    pub dispatch_ns: u64,
    pub closed_ns: u64,
    pub reason: u8,
    pub outcome: u8,
    pub mask: u8,
    pub decision_mask: u8,
    pub prices: Vec<u128>,
    pub arrivals: Vec<u64>,
    pub observed_ns: u64,
    pub candidate: u128,
    pub candidate_ns: u64,
    pub current: Stats,
    pub sealed: Stats,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct Stats {
    pub price: u128,
    pub survivors: u8,
    pub survivor_mask: u8,
    pub dispersion_bps: u128,
    pub quality: bool,
    pub usd_count: u8,
    pub usdt_count: u8,
    pub gap_bps: u64,
}

impl From<math::Aggregate> for Stats {
    fn from(a: math::Aggregate) -> Self {
        Self {
            price: a.price,
            survivors: a.survivors,
            survivor_mask: a.survivor_mask,
            dispersion_bps: a.dispersion_bps,
            quality: a.quality,
            usd_count: a.usd_count,
            usdt_count: a.usdt_count,
            gap_bps: a.gap_bps,
        }
    }
}

impl<A: Access> View<'_, A> {
    pub(crate) fn references(&self) -> Result<(u64, [Market; 4])> {
        let data = self.memory.read()?;
        Ok((data.epoch, data.markets))
    }

    fn notify(&self) -> Result<()> {
        if let Some(venue) = self.service.venue.get().and_then(std::rc::Weak::upgrade) {
            venue.view(self.access()).price_changed()?;
        }
        Ok(())
    }

    pub(crate) fn check(&self) -> Result<bool> {
        let data = self.memory.read()?;
        Ok(reducer::consistent(&data))
    }

    fn deadline(&self) -> Result<Option<u64>> {
        let d = self.memory.read()?;
        Ok(d.markets
            .iter()
            .flat_map(|m| m.active)
            .filter(|o| o.id != 0)
            .map(|o| o.dispatch_ns.saturating_add(reducer::TIMEOUT))
            .min())
    }

    pub(crate) fn mark(&self, asset: u8, now: u64) -> Result<Mark> {
        let d = self.memory.read()?;
        if !(1..=4).contains(&asset) {
            return Ok(Mark {
                code: 2,
                ..Default::default()
            });
        }
        let m = &d.markets[asset as usize - 1];
        Ok(Mark {
            code: 0,
            asset,
            epoch: d.epoch,
            now_ns: now,
            active: m
                .active
                .iter()
                .map(|o| o.id)
                .filter(|id| *id != 0)
                .collect(),
            publishers: if d.epoch == 0 {
                Vec::new()
            } else {
                d.publishers.to_vec()
            },
            latest: m.latest,
            published: m.published,
            price: m.price,
            source: m.source,
            dispatch_ns: m.dispatch_ns,
            observed_ns: m.observed_ns,
            applied_ns: m.applied_ns,
            accepted: m.accepted,
            fallbacks: m.fallbacks,
            pending: m.pending,
            first_ns: m.first_ns,
            latest_ns: m.latest_ns,
            anchor: m.anchor,
            anchor_ns: m.anchor_ns,
            sequence: m.sequence,
            warning_bps: m.warning_bps,
            warning_ns: m.warning_ns,
        })
    }

    fn sample(&self, asset: u8, epoch: u64, round: u64, now: u64) -> Result<Sample> {
        let d = self.memory.read()?;
        let r = match reducer::market(&d, asset, epoch)
            .and_then(|_| reducer::sample(&d, asset, round, now))
        {
            Ok(row) => row,
            Err(code) => {
                return Ok(Sample {
                    code,
                    ..Default::default()
                });
            }
        };
        let current = math::aggregate(&r.prices);
        let sealed = if r.decision_mask == r.mask {
            current
        } else if r.decision_mask == 0 {
            math::Aggregate::default()
        } else {
            let at_close = std::array::from_fn(|i| {
                if (1 << i) & r.decision_mask != 0 {
                    r.prices[i]
                } else {
                    0
                }
            });
            math::aggregate(&at_close)
        };
        Ok(Sample {
            code: 0,
            asset,
            epoch,
            round,
            current: current.into(),
            sealed: sealed.into(),
            prices: r.prices.to_vec(),
            arrivals: r.arrivals.to_vec(),
            dispatch_ns: r.dispatch_ns,
            closed_ns: r.closed_ns,
            reason: r.reason,
            outcome: r.outcome,
            mask: r.mask,
            decision_mask: r.decision_mask,
            observed_ns: r.observed_ns,
            candidate: r.candidate,
            candidate_ns: r.candidate_ns,
        })
    }
}

impl View<'_, Scope<'_>> {
    /// Drive the real price owner from a native, clock-controlled venue test.
    /// The fifth agreeing report closes the round one second after observation.
    #[cfg(test)]
    pub(crate) fn test_publish(
        &self,
        asset: u8,
        epoch: u64,
        round: u64,
        price: u128,
        at: u64,
    ) -> Result<()> {
        assert_eq!(self.command(asset, epoch, at, Op::Begin(round))?, 0);
        let publishers = self.memory.read()?.publishers;
        for slot in 0..5 {
            let report = Op::Report {
                round,
                slot,
                price,
                who: publishers[slot as usize],
            };
            let now = at + u64::from(slot) * (SECOND / 4);
            assert_eq!(self.command(asset, epoch, now, report)?, 0);
        }
        Ok(())
    }

    pub(crate) fn configure(&self, epoch: u64, publishers: [Principal; 9]) -> Result<u8> {
        let old = self.memory.read()?.epoch;
        let handler = pure(self.memory, reducer::rotate, reducer::install);
        let code = dispatch(&(epoch, publishers), &handler)?.err().unwrap_or(0);
        if code == 0 && old != epoch {
            self.notify()?
        }
        Ok(code)
    }

    fn command(&self, asset: u8, epoch: u64, now: u64, op: Op) -> Result<u8> {
        let begin = matches!(op, Op::Begin(_));
        let before = if begin { self.deadline()? } else { None };
        let publication = || -> Result<Option<u64>> {
            Ok(self
                .memory
                .read()?
                .markets
                .get(asset.wrapping_sub(1) as usize)
                .map(|m| m.published))
        };
        let old = publication()?;
        let decision = dispatch(
            &Command {
                asset,
                epoch,
                now,
                op,
            },
            &pure(self.memory, reducer::decide, reducer::apply),
        )?;
        if let Err(code) = decision {
            return Ok(code);
        }
        if old != publication()? {
            self.notify()?
        }
        // A report, completion or rotation can only postpone or remove
        // a wake. Let the previous alarm re-check the live deadlines.
        if begin
            && let Some(next) = self.deadline()?
            && before.is_none_or(|old| old <= now || next < old)
            && let Some(lease) = self.service.price_wake.get()
        {
            lease.changed();
        }
        Ok(0)
    }

    fn sweep(&self, now: u64) -> Result<()> {
        // Detach the eight small entries before dispatching any reducer.
        // Market order and then increasing dispatch order break ties.
        let (epoch, active) = {
            let d = self.memory.read()?;
            (d.epoch, d.markets.map(|m| m.active))
        };
        for (i, rounds) in active.into_iter().enumerate() {
            for round in rounds {
                if round.id != 0
                    && round.dispatch_ns.saturating_add(reducer::TIMEOUT) <= now
                    && self.command(i as u8 + 1, epoch, now, Op::Timer(round.id))? != 0
                {
                    return Err(cdk_rsx_store::Error::Conversion);
                }
            }
        }
        Ok(())
    }
}

#[cdk_rsx::query]
fn market_mark(asset: u8) -> Mark {
    let now = api::time();
    root::read(|app| Ok(app.prices().mark(asset, now)?))
}

#[cdk_rsx::query]
fn price_sample(asset: u8, epoch: u64, round: u64) -> Sample {
    let now = api::time();
    root::read(|app| Ok(app.prices().sample(asset, epoch, round, now)?))
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn configure_prices(epoch: u64, publishers: Vec<Principal>) -> u8 {
    let Ok(slots) = <[Principal; 9]>::try_from(publishers) else {
        return 5;
    };
    if slots.iter().any(|p| !crate::allowed(*p)) {
        return 5;
    }
    root::with(|app| Ok(app.prices().configure(epoch, slots)?))
}

fn submit(asset: u8, epoch: u64, op: Op) -> u8 {
    let now = api::time();
    root::with(|app| Ok(app.prices().command(asset, epoch, now, op)?))
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn begin_prices(asset: u8, epoch: u64, round: u64) -> u8 {
    submit(asset, epoch, Op::Begin(round))
}

#[cdk_rsx::update]
fn finish_prices(asset: u8, epoch: u64, round: u64) -> u8 {
    submit(asset, epoch, Op::Finish(round))
}

#[cdk_rsx::update]
fn report_price(asset: u8, epoch: u64, round: u64, slot: u8, price: u128) -> u8 {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return 1;
    }
    submit(
        asset,
        epoch,
        Op::Report {
            round,
            slot,
            price,
            who,
        },
    )
}

#[cdk_rsx::update]
fn report_anchor(
    asset: u8,
    epoch: u64,
    sequence: u64,
    rate: u64,
    decimals: u32,
    priced_seconds: u64,
) -> u8 {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return 1;
    }
    submit(
        asset,
        epoch,
        Op::Anchor {
            who,
            sequence,
            rate,
            decimals,
            priced_seconds,
        },
    )
}

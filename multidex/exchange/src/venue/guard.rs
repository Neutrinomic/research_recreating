//! Test-only USD/ckUSDC conversion. The price owner supplies the last
//! accepted publication, never a candidate or a merely open round.
//! No await is allowed between capturing these facts and recording them.
pub(crate) mod api;
mod math;
pub(super) mod orders;

use super::{Action, Mem, Principal, View, engine, stall};
use crate::prices::memory::current::Market;
use Mem::GuardReceipt;
use cdk_rsx_store::Access;

pub(super) const ENABLE: u8 = 46;
const RULE: u8 = 2;
const STALE: u8 = 22;
const REVIEW: u8 = 23;

fn valid(r: &GuardReceipt, now: u64) -> bool {
    r.epoch != 0
        && r.round != 0
        && r.mark != 0
        && matches!(r.source, 1 | 2)
        && r.observed_ns != 0
        && r.observed_ns <= r.applied_ns
        && r.applied_ns <= now
        && now - r.observed_ns <= stall::AGE
}

fn publication(epoch: u64, m: &Market, now: u64) -> Result<GuardReceipt, u8> {
    let r = GuardReceipt {
        epoch,
        round: m.published,
        mark: m.price,
        source: m.source,
        observed_ns: m.observed_ns,
        applied_ns: m.applied_ns,
        touch: 0,
    };
    valid(&r, now).then_some(r).ok_or(STALE)
}

fn snapshot(
    d: &Mem::Data,
    epoch: u64,
    markets: &[Market; 4],
    asset: u8,
    side: u8,
    now: u64,
    mask: u64,
) -> Result<GuardReceipt, u8> {
    if side > 1 {
        return Err(5);
    }
    let i = usize::from(asset).checked_sub(1).ok_or(2u8)?;
    let mut r = publication(epoch, markets.get(i).ok_or(2u8)?, now)?;
    r.touch = d.economy.guard_touch(asset, side, now, mask)?;
    Ok(r)
}

// A controller action records the epoch in which all four publications
// were fresh. Changing publishers never changes the venue's chosen policy.
fn activation(a: &Action) -> bool {
    a.op == ENABLE
        && a.index != 0
        && a.when != 0
        && engine::personal(a.who)
        && a.profile == crate::state::PROFILE
        && a.key == 0
        && a.asset == 0
        && a.side == 0
        && a.price == 0
        && a.amount == 0
        && a.target_amount == 0
        && a.target_price == 0
        && a.extra == 0
        && a.peer == Principal::anonymous()
        && a.minter == Principal::anonymous()
}
pub(super) fn enable(d: &Mem::Data, a: &Action) -> Result<u64, u8> {
    if !activation(a) {
        return Err(5);
    }
    if d.guard_revision != 0 {
        return Err(engine::REPLAY);
    }
    d.economy.revision.checked_add(1).ok_or(7)
}

fn reviewed(a: &Action) -> bool {
    if a.op == 41 {
        a.target_price == u128::from(RULE)
    } else {
        a.target_amount >> 64 == u128::from(RULE)
    }
}
fn epoch(a: &Action) -> u64 {
    if a.op == 41 {
        a.target_amount as u64
    } else {
        a.target_price as u64
    }
}

// Like the op 28 minimum, these fixed-size fields in the frozen V1
// action carry bytes, never identities. Only the thunk adds source and
// times. The recorded reducer and KEEP need no live price service.
fn write(a: &mut Action, r: &GuardReceipt) {
    let mut p = [0u8; 29];
    p[0] = RULE;
    p[1..17].copy_from_slice(&r.mark.to_be_bytes());
    p[17..25].copy_from_slice(&r.round.to_be_bytes());
    let time = r.observed_ns.to_be_bytes();
    p[25..].copy_from_slice(&time[..4]);
    let mut q = [0u8; 29];
    q[0] = r.source;
    q[1..17].copy_from_slice(&r.touch.to_be_bytes());
    q[17..25].copy_from_slice(&r.applied_ns.to_be_bytes());
    q[25..].copy_from_slice(&time[4..]);
    a.peer = Principal::from_slice(&p);
    a.minter = Principal::from_slice(&q);
}

pub(super) fn approve(a: &mut Action, epoch: u64, round: u64, mark: u128, touch: u128) {
    if a.op == 41 {
        a.target_price = u128::from(RULE);
        a.target_amount = u128::from(epoch);
    } else {
        a.target_amount = (u128::from(RULE) << 64) | u128::from(a.target_amount as u64);
        a.target_price = u128::from(epoch);
    }
    write(
        a,
        &GuardReceipt {
            epoch,
            round,
            mark,
            touch,
            observed_ns: 0,
            applied_ns: 0,
            source: 0,
        },
    );
}

fn read(a: &Action) -> Option<GuardReceipt> {
    let p = a.peer.as_slice();
    let q = a.minter.as_slice();
    if p.len() != 29 || q.len() != 29 || p[0] != RULE || !reviewed(a) {
        return None;
    }
    let mut time = [0u8; 8];
    time[..4].copy_from_slice(&p[25..]);
    time[4..].copy_from_slice(&q[25..]);
    Some(GuardReceipt {
        epoch: epoch(a),
        source: q[0],
        observed_ns: u64::from_be_bytes(time),
        round: u64::from_be_bytes(p[17..25].try_into().ok()?),
        mark: u128::from_be_bytes(p[1..17].try_into().ok()?),
        applied_ns: u64::from_be_bytes(q[17..25].try_into().ok()?),
        touch: u128::from_be_bytes(q[1..17].try_into().ok()?),
    })
}
pub(super) fn envelope(a: &Action) -> bool {
    if !reviewed(a) {
        return a.peer == Principal::anonymous() && a.minter == Principal::anonymous();
    }
    read(a).is_some_and(|r| {
        (r.source == 0 && r.observed_ns == 0 && r.applied_ns == 0) || valid(&r, a.when)
    })
}
fn same(r: &GuardReceipt, s: &GuardReceipt) -> bool {
    (r.epoch, r.round, r.mark, r.touch) == (s.epoch, s.round, s.mark, s.touch)
}
pub(super) fn agrees(d: &Mem::Data, owner: u8, a: &Action) -> bool {
    match d.guard_receipts.get(&(owner, a.key)) {
        None => !reviewed(a),
        Some(r) => read(a).is_some_and(|s| same(r, &s)),
    }
}
pub(super) fn evidence(d: &Mem::Data, a: &Action) -> Result<Option<GuardReceipt>, u8> {
    if d.guard_revision == 0 {
        return if reviewed(a) { Err(REVIEW) } else { Ok(None) };
    }
    let r = read(a).ok_or(REVIEW)?;
    if !valid(&r, a.when) {
        return Err(STALE);
    }
    if (a.op != 41 || a.extra != 0) && a.when >= a.extra {
        return Err(12);
    }
    if r.touch != d.economy.guard_touch(a.asset, a.side, a.when, 0)? {
        return Err(REVIEW);
    }
    Ok(Some(r))
}
pub(super) fn admit(a: &Action) -> Result<(), u8> {
    if !reviewed(a) {
        return Ok(());
    }
    let r = read(a).ok_or(REVIEW)?;
    if a.amount == 0 {
        return Err(5);
    }
    let code = math::band(a.side, a.price, r.mark, r.touch);
    if code == 0 { Ok(()) } else { Err(code) }
}

impl<A: Access> View<'_, A> {
    pub(super) fn guard_enable(&self, a: &Action) -> super::Result<u8> {
        if self.memory.read()?.guard_revision != 0 {
            return Ok(engine::REPLAY);
        }
        let (epoch, markets) = self.references()?;
        if a.index != epoch
            || markets
                .iter()
                .any(|m| publication(epoch, m, a.when).is_err())
        {
            return Ok(STALE);
        }
        Ok(0)
    }
    pub(super) fn guard_price(&self, a: &mut Action, mask: u64) -> super::Result<u8> {
        if !matches!(a.op, 41..=45) && !orders::explicit(a) {
            return Ok(0);
        }
        let d = self.memory.read()?;
        if d.guard_revision == 0 {
            return Ok(if matches!(a.op, 41..=45) && reviewed(a) {
                REVIEW
            } else {
                0
            });
        }
        if orders::explicit(a) {
            if orders::retry(&d, a) {
                return Ok(0);
            }
            let (epoch, markets) = self.references()?;
            return Ok(orders::capture(&d, a, epoch, &markets, mask)
                .err()
                .unwrap_or(0));
        }
        let Some(signed) = read(a) else {
            return Ok(REVIEW);
        };
        let (epoch, markets) = self.references()?;
        let r = match snapshot(&d, epoch, &markets, a.asset, a.side, a.when, mask) {
            Err(code) => return Ok(code),
            Ok(r) => r,
        };
        if !same(&signed, &r) {
            return Ok(REVIEW);
        }
        write(a, &r);
        Ok(0)
    }
}

pub(super) fn matches_record(d: &Mem::Data, a: &Action, revision: u64) -> bool {
    if a.op == ENABLE || revision == d.guard_revision {
        return revision == d.guard_revision && activation(a);
    }
    let active = d.guard_revision != 0 && revision > d.guard_revision;
    if orders::explicit(a) {
        return orders::recorded(a, active);
    }
    if !matches!(a.op, 41..=45) {
        return true;
    }
    if !active {
        return !reviewed(a);
    }
    let Some(owner) = d.economy.seat(a.who) else {
        return false;
    };
    read(a).is_some_and(|r| valid(&r, a.when) && d.guard_receipts.get(&(owner, a.key)) == Some(&r))
}

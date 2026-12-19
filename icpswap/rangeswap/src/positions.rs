//! Pool-local LP positions. The book reducer applies a command to its scratch
//! market and portfolio and commits both together with the returned debits,
//! inventory changes and reservations. No ledger or clock reads occur here.

use crate::amm::{self, Market};
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use serde::{Deserialize, Serialize};

pub(crate) const SLOTS: usize = 64;
const INVALID: u8 = 1;
const CONFLICT: u8 = 2;
const BUSY: u8 = 4;
const POLICY: u8 = 6;
const SLIPPAGE: u8 = 7;
pub(crate) const NOT_FOUND: u8 = 8;
pub(crate) const MATH: u8 = 9;
pub(crate) const LOCKED: u8 = 10;

pub const MINT: u8 = 1;
pub const INCREASE: u8 = 2;
pub const CLAIM: u8 = 3;
pub const REDUCE: u8 = 4;
pub const APPROVE: u8 = 5;
pub const TRANSFER: u8 = 6;
pub const PLACE: u8 = 7;
pub const CANCEL: u8 = 8;
pub const EXECUTE: u8 = 9;
pub const DISCHARGE: u8 = 10;

pub const RESTING: u8 = 1;
pub const SELECTED: u8 = 2;
pub const FILLED: u8 = 3;
pub const CANCELED: u8 = 4;
pub const EXECUTING: u8 = 5;
pub const FAILED: u8 = 6;
pub const DISABLED: u8 = 7;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Serialize, Deserialize)]
pub struct Command {
    pub op: u8,
    pub id: u64,
    pub lower: i32,
    pub upper: i32,
    pub desired: [u64; 2],
    /// Minimum minted, exact burned, or EXECUTE ticket generation.
    pub liquidity: u128,
    /// Minimum gross receipts on a claim, reduction or cancellation.
    pub minimum: [u64; 2],
    pub other: Principal,
    pub limit: i32,
    /// Position order ID. TRANSFER uses the expected approval version.
    pub order: u64,
}
impl Default for Command {
    fn default() -> Self {
        Self {
            op: 0,
            id: 0,
            lower: 0,
            upper: 0,
            desired: [0; 2],
            liquidity: 0,
            minimum: [0; 2],
            other: Principal::anonymous(),
            limit: 0,
            order: 0,
        }
    }
}

impl Command {
    pub(crate) fn validate(self) -> Result<(), u8> {
        let mut allowed = Self {
            op: self.op,
            ..Self::default()
        };
        if !matches!(self.op, MINT | DISCHARGE) {
            if self.id == 0 {
                return Err(INVALID);
            }
            allowed.id = self.id;
        }
        match self.op {
            MINT | INCREASE => {
                if self.desired == [0; 2] {
                    return Err(INVALID);
                }
                allowed.lower = self.lower;
                allowed.upper = self.upper;
                allowed.desired = self.desired;
                allowed.liquidity = self.liquidity;
            }
            CLAIM => allowed.minimum = self.minimum,
            REDUCE => {
                if self.liquidity == 0 {
                    return Err(INVALID);
                }
                allowed.liquidity = self.liquidity;
                allowed.minimum = self.minimum;
            }
            APPROVE | DISCHARGE => allowed.other = self.other,
            TRANSFER => {
                allowed.order = self.order;
                allowed.other = self.other;
            }
            PLACE => allowed.limit = self.limit,
            CANCEL | EXECUTE => {
                if self.order == 0 {
                    return Err(INVALID);
                }
                allowed.order = self.order;
                if self.op == EXECUTE {
                    allowed.liquidity = self.liquidity
                } else {
                    allowed.minimum = self.minimum
                }
            }
            _ => return Err(INVALID),
        }
        if self != allowed {
            return Err(INVALID);
        }
        Ok(())
    }
}

type Growth = [[u64; 4]; 2];

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
pub struct Position {
    pub id: u64,
    pub owner: Principal,
    pub approved: Principal,
    pub approval_version: u64,
    pub lower: i32,
    pub upper: i32,
    pub liquidity: u128,
    /// LP's share after protocol deduction on earlier increases.
    pub owed: [u64; 2],
    last: Growth,
    pub order: u64,
    pub state: u8,
    pub limit: i32,
    pub upper_order: bool,
    pub placed: u64,
    pub generation: u64,
    pub attempts: u8,
    pub retry_at: u64,
    // At most SLOTS entries can be selected at once.
    rank: u8,
}
impl Default for Position {
    fn default() -> Self {
        Self {
            id: 0,
            owner: Principal::anonymous(),
            approved: Principal::anonymous(),
            approval_version: 0,
            lower: 0,
            upper: 0,
            liquidity: 0,
            owed: [0; 2],
            last: [[0; 4]; 2],
            order: 0,
            state: 0,
            limit: 0,
            upper_order: false,
            placed: 0,
            generation: 0,
            attempts: 0,
            retry_at: 0,
            rank: 0,
        }
    }
}

impl Position {
    pub fn locked(&self) -> bool {
        matches!(self.state, RESTING | SELECTED | EXECUTING)
    }

    fn converted(&self, tick: i32) -> bool {
        if self.upper_order {
            tick >= self.upper
        } else {
            tick < self.lower
        }
    }

    fn release_worker(&mut self, state: u8) {
        self.state = state;
        self.rank = 0;
        self.retry_at = 0;
        self.generation = 0;
        self.attempts = 0;
    }

    fn authorize(&mut self, spender: Principal) -> Result<(), u8> {
        self.approval_version = self.approval_version.checked_add(1).ok_or(BUSY)?;
        self.approved = spender;
        Ok(())
    }

    fn ticket(&self) -> Ticket {
        Ticket {
            id: self.id,
            order: self.order,
            generation: self.generation,
            owner: self.owner,
        }
    }
}

/// One aggregate for all IDs sharing a range. Only unallocated fees remain
/// in this balance. Once an ID realizes its share, the LP and protocol own
/// those atoms independently. Principal never passes through this counter.
#[repr(C)]
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
struct Range {
    lower: i32,
    upper: i32,
    liquidity: u128,
    last: Growth,
    unallocated: [u64; 2],
    fractional: [u128; 2],
}

// Reject an impossible inside delta by replacing the previous snapshot
// with the current one. After the global accumulator wraps, the wrapped
// residue no longer bounds a real difference across the wrap.
fn growth_start(m: &Market, i: usize, old: [u64; 4], now: [u64; 4]) -> [u64; 4] {
    if m.wraps[i] != 0 {
        return old;
    }
    let mut delta = [0; 4];
    let mut borrow = false;
    for j in 0..4 {
        let (part, b0) = now[j].overflowing_sub(old[j]);
        let (result, b1) = part.overflowing_sub(u64::from(borrow));
        delta[j] = result;
        borrow = b0 || b1;
    }
    let global = if i == 0 { m.growth0 } else { m.growth1 };
    if delta.iter().rev().gt(global.iter().rev()) {
        now
    } else {
        old
    }
}

impl Range {
    fn accrue(&mut self, m: &Market, now: Growth) -> Result<(), u8> {
        for (i, growth) in now.iter().enumerate() {
            let previous = growth_start(m, i, self.last[i], *growth);
            let whole = amm::earned(previous, *growth, self.liquidity).ok_or(MATH)?;
            // Preserve the aggregate's Q128 remainder. Frequent claims
            // against one ID cannot round away another ID's entitlement.
            let low = |a: [u64; 4]| (u128::from(a[1]) << 64) | u128::from(a[0]);
            let remainder = low(*growth)
                .wrapping_sub(low(previous))
                .wrapping_mul(self.liquidity);
            let (fraction, carry) = self.fractional[i].overflowing_add(remainder);
            self.fractional[i] = fraction;
            self.unallocated[i] = self.unallocated[i]
                .checked_add(whole)
                .and_then(|v| v.checked_add(u64::from(carry)))
                .ok_or(MATH)?;
        }
        self.last = now;
        Ok(())
    }

    fn realize(&mut self, m: &Market, p: &mut Position, protocol: &mut [u64; 2]) -> Result<(), u8> {
        for (i, due) in protocol.iter_mut().enumerate() {
            let previous = growth_start(m, i, p.last[i], self.last[i]);
            let gross = amm::earned(previous, self.last[i], p.liquidity).ok_or(MATH)?;
            // Refuse the entire change rather than close an ID with an
            // unpaid claim if aggregate accounting ever disagrees.
            self.unallocated[i] = self.unallocated[i].checked_sub(gross).ok_or(MATH)?;
            let cut = gross / 5;
            *due = due.checked_add(cut).ok_or(MATH)?;
            p.owed[i] = p.owed[i].checked_add(gross - cut).ok_or(MATH)?;
        }
        p.last = self.last;
        Ok(())
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData, Serialize, Deserialize)]
pub struct Ticket {
    pub id: u64,
    pub order: u64,
    pub owner: Principal,
    pub generation: u64,
}
impl Default for Ticket {
    fn default() -> Self {
        Self {
            id: 0,
            order: 0,
            owner: Principal::anonymous(),
            generation: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Effects {
    pub beneficiary: Principal,
    pub debit: [u64; 2],
    pub inventory_in: [u64; 2],
    pub inventory_out: [u64; 2],
    pub payouts: [u64; 2],
    pub id: u64,
    pub order: u64,
    pub state: u8,
}

impl Effects {
    fn new(beneficiary: Principal, id: u64) -> Self {
        Self {
            beneficiary,
            id,
            debit: [0; 2],
            inventory_in: [0; 2],
            inventory_out: [0; 2],
            payouts: [0; 2],
            order: 0,
            state: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Preview {
    pub principal: [u64; 2],
    pub income: [u64; 2],
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Income {
    pub totals: [u64; 2],
    pub rows: Vec<(u64, [u64; 2])>,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
pub struct Portfolio {
    positions: [Position; SLOTS],
    ranges: [Range; SLOTS],
    highest_id: u64,
    highest_order: u64,
    highest_generation: u64,
    pub protocol: [u64; 2],
    pub orders_enabled: bool,
}

fn allowed(who: Principal, blocked: &impl Fn(Principal) -> bool) -> Result<(), u8> {
    if who == Principal::anonymous() || who.as_slice().is_empty() || blocked(who) {
        return Err(POLICY);
    }
    Ok(())
}

impl Portfolio {
    pub fn empty() -> Self {
        Self {
            positions: [Position::default(); SLOTS],
            ranges: [Range::default(); SLOTS],
            highest_id: 0,
            highest_order: 0,
            highest_generation: 0,
            protocol: [0; 2],
            orders_enabled: true,
        }
    }

    fn index(&self, id: u64) -> Result<usize, u8> {
        if id == 0 {
            return Err(NOT_FOUND);
        }
        self.positions
            .iter()
            .position(|p| p.id == id)
            .ok_or(NOT_FOUND)
    }

    pub(crate) fn owned_count(&self, owner: Principal) -> usize {
        self.positions
            .iter()
            .filter(|p| p.id != 0 && p.owner == owner)
            .count()
    }

    pub(crate) fn live_count(&self) -> usize {
        self.positions.iter().filter(|p| p.id != 0).count()
    }

    pub fn get(&self, id: u64) -> Option<Position> {
        Some(self.positions[self.index(id).ok()?])
    }

    /// The cursor is an exclusive position ID and never a recycled slot.
    pub fn page(&self, owner: Option<Principal>, after: u64, limit: u8) -> Vec<Position> {
        let mut matches: Vec<_> = self
            .positions
            .iter()
            .filter(|p| p.id > after && owner.is_none_or(|o| o == p.owner))
            .collect();
        matches.sort_unstable_by_key(|p| p.id);
        matches
            .into_iter()
            .take(usize::from(limit.min(32)))
            .copied()
            .collect()
    }

    fn range(&self, lower: i32, upper: i32) -> Option<usize> {
        self.ranges
            .iter()
            .position(|r| r.liquidity != 0 && r.lower == lower && r.upper == upper)
    }

    fn accrued(
        &self,
        m: &Market,
        p: &mut Position,
        protocol: &mut [u64; 2],
    ) -> Result<(usize, Range), u8> {
        let slot = self.range(p.lower, p.upper).ok_or(MATH)?;
        let mut range = self.ranges[slot];
        if p.liquidity == 0 || p.liquidity > range.liquidity {
            return Err(MATH);
        }
        range.accrue(m, amm::inside(m, p.lower, p.upper).ok_or(MATH)?)?;
        range.realize(m, p, protocol)?;
        Ok((slot, range))
    }

    pub fn preview(&self, m: &Market, id: u64) -> Result<Preview, u8> {
        let mut p = self.get(id).ok_or(NOT_FOUND)?;
        let mut protocol = self.protocol;
        self.accrued(m, &mut p, &mut protocol)?;
        let principal = amm::amounts(m, p.lower, p.upper, p.liquidity, false).ok_or(MATH)?;
        Ok(Preview {
            principal,
            income: p.owed,
        })
    }

    /// Keep first-occurrence order. Closed or unknown IDs contribute
    /// zero without hiding an accounting failure on a live position.
    pub fn batch_income(&self, m: &Market, ids: &[u64]) -> Result<Income, u8> {
        if ids.len() > SLOTS {
            return Err(INVALID);
        }
        let mut result = Income::default();
        for (index, &id) in ids.iter().enumerate() {
            if ids[..index].contains(&id) {
                continue;
            }
            let income = if let Some(mut p) = self.get(id) {
                let mut protocol = self.protocol;
                self.accrued(m, &mut p, &mut protocol)?;
                p.owed
            } else {
                [0; 2]
            };
            for (total, amount) in result.totals.iter_mut().zip(income) {
                *total = total.checked_add(amount).ok_or(MATH)?;
            }
            result.rows.push((id, income));
        }
        Ok(result)
    }

    /// Caller must authorize privileged commands (DISCHARGE and worker
    /// execution) at the service boundary and bind the fee recipient.
    pub fn apply(
        &mut self,
        m: &mut Market,
        owner: Principal,
        cmd: Command,
        now: u64,
        blocked: impl Fn(Principal) -> bool,
    ) -> Result<Effects, u8> {
        cmd.validate()?;
        allowed(owner, &blocked)?;
        if cmd.op == DISCHARGE {
            allowed(cmd.other, &blocked)?;
            let mut effect = Effects::new(cmd.other, 0);
            effect.inventory_out = self.protocol;
            effect.payouts = self.protocol;
            self.protocol = [0; 2];
            return Ok(effect);
        }
        let (index, mut p) = if cmd.op == MINT {
            let index = self.positions.iter().position(|p| p.id == 0).ok_or(BUSY)?;
            (
                index,
                Position {
                    id: self.highest_id.checked_add(1).ok_or(BUSY)?,
                    owner,
                    lower: cmd.lower,
                    upper: cmd.upper,
                    ..Position::default()
                },
            )
        } else {
            let index = self.index(cmd.id)?;
            let p = self.positions[index];
            if owner != p.owner && !(cmd.op == TRANSFER && owner == p.approved) {
                return Err(POLICY);
            }
            allowed(p.owner, &blocked)?;
            (index, p)
        };
        let mut effect = Effects::new(p.owner, p.id);
        match cmd.op {
            MINT | INCREASE => {
                if p.locked() {
                    return Err(LOCKED);
                }
                if cmd.op == INCREASE
                    && (cmd.lower, cmd.upper) != (0, 0)
                    && (p.lower, p.upper) != (cmd.lower, cmd.upper)
                {
                    return Err(CONFLICT);
                }
                self.add(m, &mut p, cmd, &mut effect)?;
                if cmd.op == MINT {
                    self.highest_id = p.id;
                }
            }
            REDUCE | CLAIM | CANCEL | EXECUTE => {
                if cmd.op == REDUCE && p.locked() {
                    return Err(LOCKED);
                }
                if cmd.op == CANCEL && (p.state != RESTING || p.order != cmd.order) {
                    return Err(LOCKED);
                }
                if cmd.op == EXECUTE {
                    if !self.orders_enabled
                        || !matches!(p.state, SELECTED | EXECUTING)
                        || self.next_order() != Some((p.id, cmd.order))
                        || cmd.liquidity != u128::from(p.generation)
                    {
                        return Err(CONFLICT);
                    }
                    if !p.converted(m.tick) {
                        p.release_worker(RESTING);
                        self.positions[index] = p;
                        effect.order = p.order;
                        effect.state = p.state;
                        return Ok(effect);
                    }
                }
                let burn = match cmd.op {
                    CLAIM => 0,
                    REDUCE => cmd.liquidity,
                    _ => p.liquidity,
                };
                if burn > p.liquidity {
                    return Err(INVALID);
                }
                self.collect(m, &mut p, burn, cmd.minimum, &mut effect)?;
                if cmd.op == CANCEL {
                    p.state = CANCELED
                }
                if cmd.op == EXECUTE {
                    p.state = FILLED
                }
            }
            APPROVE => {
                if cmd.other != Principal::anonymous() {
                    allowed(cmd.other, &blocked)?;
                }
                p.authorize(cmd.other)?;
            }
            TRANSFER => {
                if p.locked() {
                    return Err(LOCKED);
                }
                if (owner != p.owner || cmd.order != 0) && cmd.order != p.approval_version {
                    return Err(CONFLICT);
                }
                allowed(cmd.other, &blocked)?;
                p.authorize(Principal::anonymous())?;
                p.owner = cmd.other;
                effect.beneficiary = p.owner;
            }
            PLACE => {
                if !self.orders_enabled {
                    return Err(POLICY);
                }
                if p.locked() {
                    return Err(LOCKED);
                }
                p.upper_order = if m.tick < p.lower && p.lower < cmd.limit && cmd.limit <= p.upper {
                    true
                } else if m.tick > p.upper && p.lower <= cmd.limit && cmd.limit < p.upper {
                    false
                } else {
                    return Err(INVALID);
                };
                p.order = self.highest_order.checked_add(1).ok_or(BUSY)?;
                self.highest_order = p.order;
                p.limit = cmd.limit;
                p.placed = now;
                p.release_worker(RESTING);
            }
            _ => return Err(INVALID),
        }
        effect.order = p.order;
        effect.state = p.state;
        self.positions[index] = if p.liquidity == 0 {
            Position::default()
        } else {
            p
        };
        Ok(effect)
    }

    fn add(
        &mut self,
        m: &mut Market,
        p: &mut Position,
        cmd: Command,
        effect: &mut Effects,
    ) -> Result<(), u8> {
        let (lo, hi) = (p.lower, p.upper);
        if lo >= hi || m.spacing <= 0 || lo % m.spacing != 0 || hi % m.spacing != 0 {
            return Err(INVALID);
        }
        let amount = amm::liquidity(m, lo, hi, cmd.desired)
            .filter(|x| *x != 0)
            .ok_or(INVALID)?;
        if amount < cmd.liquidity {
            return Err(SLIPPAGE);
        }
        effect.debit = cmd.desired;
        effect.inventory_in = amm::amounts(m, lo, hi, amount, true).ok_or(MATH)?;
        for i in 0..2 {
            effect.payouts[i] = cmd.desired[i]
                .checked_sub(effect.inventory_in[i])
                .ok_or(MATH)?;
        }
        let mut protocol = self.protocol;
        let (slot, mut range) = if cmd.op == INCREASE {
            self.accrued(m, p, &mut protocol)?
        } else if let Some(slot) = self.range(lo, hi) {
            let mut r = self.ranges[slot];
            r.accrue(m, amm::inside(m, lo, hi).ok_or(MATH)?)?;
            (slot, r)
        } else {
            let slot = self
                .ranges
                .iter()
                .position(|r| r.liquidity == 0)
                .ok_or(BUSY)?;
            (
                slot,
                Range {
                    lower: lo,
                    upper: hi,
                    ..Range::default()
                },
            )
        };
        range.liquidity = range.liquidity.checked_add(amount).ok_or(MATH)?;
        p.liquidity = p.liquidity.checked_add(amount).ok_or(MATH)?;
        let mut next = *m;
        amm::change(&mut next, lo, hi, amount, true).ok_or(MATH)?;
        // New boundaries are initialized with all lifetime growth below.
        // Snapshot only after the tick changes have succeeded.
        p.last = amm::inside(&next, lo, hi).ok_or(MATH)?;
        range.last = p.last;
        *m = next;
        self.protocol = protocol;
        self.ranges[slot] = range;
        Ok(())
    }

    fn collect(
        &mut self,
        m: &mut Market,
        p: &mut Position,
        burn: u128,
        minimum: [u64; 2],
        effect: &mut Effects,
    ) -> Result<(), u8> {
        let mut protocol = self.protocol;
        let (slot, mut range) = self.accrued(m, p, &mut protocol)?;
        let principal = if burn == 0 {
            [0; 2]
        } else {
            amm::amounts(m, p.lower, p.upper, burn, false).ok_or(MATH)?
        };
        for i in 0..2 {
            let gross = principal[i].checked_add(p.owed[i]).ok_or(MATH)?;
            if gross < minimum[i] {
                return Err(SLIPPAGE);
            }
            effect.inventory_out[i] = gross;
            effect.payouts[i] = gross;
        }
        p.owed = [0; 2];
        if burn != 0 {
            let mut next = *m;
            amm::change(&mut next, p.lower, p.upper, burn, false).ok_or(MATH)?;
            range.liquidity -= burn;
            p.liquidity -= burn;
            *m = next;
        }
        self.ranges[slot] = if range.liquidity == 0 {
            Range::default()
        } else {
            range
        };
        self.protocol = protocol;
        Ok(())
    }
}

mod orders;
#[cfg(test)]
mod tests;

// Read-only projections. Do not expose mutable access to slots or pricing snapshots.
impl Portfolio {
    pub(crate) fn next_position_id(&self) -> u64 {
        self.highest_id
            .checked_add(1)
            .expect("bounded request count")
    }

    pub(crate) fn live(&self) -> impl Iterator<Item = &Position> {
        self.positions.iter().filter(|p| p.id != 0)
    }

    pub(crate) fn range_snapshots(
        &self,
    ) -> impl Iterator<Item = (i32, i32, u128, Growth, [u64; 2])> {
        self.ranges
            .iter()
            .filter(|r| r.liquidity != 0)
            .map(|r| (r.lower, r.upper, r.liquidity, r.last, r.unallocated))
    }
}

impl Position {
    pub(crate) fn stack_rank(&self) -> u8 {
        self.rank
    }

    pub(crate) fn last_growth(&self) -> Growth {
        self.last
    }
}

mod indexed;
pub(crate) use indexed::{Indexed, LIVE_CAP};

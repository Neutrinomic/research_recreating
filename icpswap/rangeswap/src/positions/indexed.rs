//! Indexed LP storage for the successor owner. A command mutates a C9
//! scratch window containing exactly its own position and range. All
//! financial checks and rounding therefore use the existing reducer.
use super::*;
use cdk_rsx_collections::nyxus::Map;
use std::ops::Bound::{Excluded, Included, Unbounded};

pub(crate) const LIVE_CAP: usize = 10_000;

#[derive(Debug, PartialEq, Eq, NyxusData)]
#[repr(C)]
pub(crate) struct Indexed {
    positions: Map<u64, Position>,
    owners: Map<Principal, Map<u64, u8>>,
    ranges: Map<u64, Range>,
    locked: Map<u64, u8>,
    priority: Map<u128, u64>,
    failed: Map<Principal, Map<u64, u64>>,
    highest_id: u64,
    highest_order: u64,
    highest_generation: u64,
    pub protocol: [u64; 2],
    orders_enabled: bool,
}

// Signed tick order is unsigned order with the sign bit inverted.
fn key((lo, hi): (i32, i32)) -> u64 {
    let order = |t: i32| u64::from(t as u32 ^ (1 << 31));
    (order(lo) << 32) | order(hi)
}

// Include the ID so changing several ranks in one commit cannot
// overwrite an entry whose old rank has not been removed yet.
fn priority(p: Position) -> Option<u128> {
    matches!(p.state, SELECTED | EXECUTING).then(|| {
        (u128::from(p.state == EXECUTING) << 72) | (u128::from(p.rank) << 64) | u128::from(p.id)
    })
}

impl Indexed {
    pub(crate) fn empty() -> Self {
        Self {
            positions: Map::new(),
            owners: Map::new(),
            ranges: Map::new(),
            locked: Map::new(),
            priority: Map::new(),
            failed: Map::new(),
            highest_id: 0,
            highest_order: 0,
            highest_generation: 0,
            protocol: [0; 2],
            orders_enabled: true,
        }
    }

    pub(crate) fn from_c9(
        old: &Portfolio,
        market: &amm::Indexed,
        work: Ticket,
        fixture: bool,
    ) -> Option<Self> {
        // The source is frozen and has at most 64 rows. Rebuild and compare
        // gross, net and range aggregates before accepting any index.
        let mut new = Self::empty();
        new.save_header(old);
        let mut expected = amm::empty(market.sqrt, market.spacing, market.fee_ppm)?;
        expected.tick = market.tick;
        if fixture {
            amm::change(&mut expected, -60, 60, 1_000_000, true)?;
        }
        let mut sums = std::collections::BTreeMap::<u64, u128>::new();
        let mut pending = Ticket::default();
        for p in old.live() {
            if p.id > old.highest_id
                || p.order > old.highest_order
                || p.generation > old.highest_generation
                || p.liquidity == 0
                || new.positions.contains_key(&p.id)
                || (p.locked() && (!old.orders_enabled || p.order == 0))
            {
                return None;
            }
            if p.state == EXECUTING {
                if pending.generation != 0 || p.generation == 0 {
                    return None;
                }
                pending = p.ticket();
            }
            amm::change(&mut expected, p.lower, p.upper, p.liquidity, true)?;
            let sum = sums.entry(key((p.lower, p.upper))).or_default();
            *sum = sum.checked_add(p.liquidity)?;
            new.save(p.id, *p);
        }
        if pending != work && (pending.generation != 0 || work.generation != 0) {
            return None;
        }
        for r in old.ranges.iter().filter(|r| r.liquidity != 0) {
            let k = key((r.lower, r.upper));
            if sums.remove(&k) != Some(r.liquidity) {
                return None;
            }
            new.ranges.insert(k, *r);
        }
        if !sums.is_empty()
            || expected.active != market.active
            || expected.ticks().len() != market.len()
        {
            return None;
        }
        for t in expected.ticks() {
            let actual = market.tick_at(t.id)?;
            if (t.gross, t.net) != (actual.gross, actual.net) {
                return None;
            }
        }
        Some(new)
    }

    fn header(&self) -> Portfolio {
        Portfolio {
            highest_id: self.highest_id,
            highest_order: self.highest_order,
            highest_generation: self.highest_generation,
            protocol: self.protocol,
            orders_enabled: self.orders_enabled,
            ..Portfolio::empty()
        }
    }

    fn save_header(&mut self, p: &Portfolio) {
        self.highest_id = p.highest_id;
        self.highest_order = p.highest_order;
        self.highest_generation = p.highest_generation;
        self.protocol = p.protocol;
        self.orders_enabled = p.orders_enabled;
    }

    fn save(&mut self, id: u64, next: Position) {
        let old = self.get(id);
        if old == Some(next) {
            return;
        }
        if let Some(p) = old {
            if next.id == 0 || p.owner != next.owner {
                let rows = self.owners.get_mut(&p.owner).expect("owner index");
                assert!(rows.remove(&id).is_some());
                if rows.is_empty() {
                    self.owners.remove(&p.owner);
                }
            }
            if let Some(k) = priority(p) {
                assert_eq!(self.priority.remove(&k), Some(p.order));
            }
            if p.locked() && !next.locked() {
                self.locked.remove(&id);
            }
            if p.state == FAILED {
                let failures = self.failed.get_mut(&p.owner).expect("failure index");
                assert_eq!(failures.remove(&p.order), Some(id));
                if failures.is_empty() {
                    self.failed.remove(&p.owner);
                }
            }
        }
        if next.id == 0 {
            assert!(self.positions.remove(&id).is_some());
            return;
        }
        assert_eq!(id, next.id);
        if old.is_none_or(|p| p.owner != next.owner) {
            assert!(
                self.owners
                    .entry(next.owner)
                    .or_default()
                    .insert(id, 0)
                    .is_none()
            );
        }
        if let Some(k) = priority(next) {
            assert!(self.priority.insert(k, next.order).is_none());
        }
        if next.locked() {
            self.locked.insert(id, 0);
            assert!(self.locked.len() <= SLOTS);
        }
        if next.state == FAILED {
            assert!(
                self.failed
                    .entry(next.owner)
                    .or_default()
                    .insert(next.order, id)
                    .is_none()
            );
        }
        self.positions.insert(id, next);
        assert!(self.positions.len() <= LIVE_CAP);
    }

    pub(crate) fn get(&self, id: u64) -> Option<Position> {
        self.positions.get(&id).copied()
    }
    pub(crate) fn live_count(&self) -> usize {
        self.positions.len()
    }
    pub(crate) fn owned_count(&self, owner: Principal) -> usize {
        self.owners.get(&owner).map_or(0, |ids| ids.len())
    }
    pub(crate) fn next_position_id(&self) -> u64 {
        self.highest_id
            .checked_add(1)
            .expect("bounded request count")
    }
    pub(crate) fn page(&self, owner: Option<Principal>, after: u64, limit: u8) -> Vec<Position> {
        let count = usize::from(limit.min(32));
        let bounds = (Excluded(after), Unbounded);
        if let Some(who) = owner {
            self.owners
                .get(&who)
                .into_iter()
                .flat_map(|ids| ids.range(bounds))
                .take(count)
                .map(|(id, _)| self.positions[id])
                .collect()
        } else {
            self.positions
                .range(bounds)
                .take(count)
                .map(|(_, p)| *p)
                .collect()
        }
    }
    pub(crate) fn live(&self) -> impl Iterator<Item = &Position> {
        self.positions.values()
    }
    pub(crate) fn locked(&self) -> impl Iterator<Item = &Position> {
        self.locked.keys().map(|id| &self.positions[id])
    }
    pub(crate) fn failed(&self, owner: Principal) -> impl Iterator<Item = &Position> {
        self.failed
            .get(&owner)
            .into_iter()
            .flat_map(|rows| rows.values())
            .map(|id| &self.positions[id])
    }
    pub(crate) fn range_snapshots(
        &self,
        after: Option<(i32, i32)>,
        at: Option<(i32, i32)>,
    ) -> impl Iterator<Item = (i32, i32, u128, Growth, [u64; 2])> + '_ {
        let bounds = if let Some(one) = at {
            (Included(key(one)), Included(key(one)))
        } else {
            (after.map_or(Unbounded, |k| Excluded(key(k))), Unbounded)
        };
        self.ranges
            .range(bounds)
            .map(|(_, r)| (r.lower, r.upper, r.liquidity, r.last, r.unallocated))
    }

    pub(crate) fn window(&self, cmd: Command) -> Result<(Portfolio, Option<(i32, i32)>), u8> {
        cmd.validate()?;
        let mut p = self.header();
        let edges = match cmd.op {
            DISCHARGE => return Ok((p, None)),
            MINT => {
                if self.live_count() >= LIVE_CAP {
                    return Err(BUSY);
                }
                (cmd.lower, cmd.upper)
            }
            _ => {
                let row = self.get(cmd.id).ok_or(NOT_FOUND)?;
                // Restrict the single-position scratch view to the actual
                // top ticket. A narrowed window alone cannot prove priority.
                if cmd.op == EXECUTE && self.next_order() != Some((cmd.id, cmd.order)) {
                    return Err(CONFLICT);
                }
                if cmd.op == PLACE && !row.locked() && self.locked.len() >= SLOTS {
                    return Err(BUSY);
                }
                p.positions[0] = row;
                (row.lower, row.upper)
            }
        };
        if let Some(r) = self.ranges.get(&key(edges)) {
            p.ranges[0] = *r;
        }
        Ok((p, Some(edges)))
    }

    pub(crate) fn publish(&mut self, p: &Portfolio, edges: Option<(i32, i32)>, id: u64) {
        self.save_header(p);
        if let Some(edges) = edges {
            self.save(id, p.positions[0]);
            let k = key(edges);
            let r = p.ranges[0];
            if r.liquidity == 0 {
                self.ranges.remove(&k);
            } else {
                self.ranges.insert(k, r);
            }
        }
    }

    pub(crate) fn preview(&self, m: &amm::Indexed, id: u64) -> Result<Preview, u8> {
        let (p, _) = self.window(Command {
            op: CLAIM,
            id,
            ..Default::default()
        })?;
        let row = p.positions[0];
        p.preview(&m.window(row.lower, row.upper), id)
    }

    pub(crate) fn batch_income(&self, m: &amm::Indexed, ids: &[u64]) -> Result<Income, u8> {
        if ids.len() > SLOTS {
            return Err(INVALID);
        }
        let mut view = self.header();
        let mut market = m.head();
        let mut count = 0;
        for (i, &id) in ids.iter().enumerate() {
            if ids[..i].contains(&id) {
                continue;
            }
            let Some(p) = self.get(id) else {
                continue;
            };
            view.positions[count] = p;
            let edges = (p.lower, p.upper);
            let r = self.ranges.get(&key(edges)).ok_or(MATH)?;
            if view.range(p.lower, p.upper).is_none() {
                view.ranges[count] = *r;
            }
            m.append_edges(&mut market, edges)?;
            count += 1;
        }
        view.batch_income(&market, ids)
    }

    pub(crate) fn orders(&self) -> Portfolio {
        let mut p = self.header();
        for (slot, active) in p.positions.iter_mut().zip(self.locked()) {
            *slot = *active;
        }
        p
    }
    pub(crate) fn publish_orders(&mut self, p: &Portfolio) {
        self.save_header(p);
        for row in p.live() {
            self.save(row.id, *row);
        }
    }
    pub(crate) fn next_order(&self) -> Option<(u64, u64)> {
        // Reactor readiness checks may run on unrelated timer turns.
        // Look up only the highest-priority entry, even with 64 orders.
        self.priority
            .last_key_value()
            .map(|(&k, &order)| (k as u64, order))
    }
    pub(crate) fn active_orders(&self) -> usize {
        self.locked.len()
    }
    pub(crate) fn after_trade(&mut self, tick: i32, blocked: impl Fn(Principal) -> bool) {
        if self.locked.is_empty() {
            return;
        }
        let mut p = self.orders();
        p.after_trade(tick, blocked);
        self.publish_orders(&p);
    }
}

#[test]
fn report_fixed_array_cost() {
    use std::mem::size_of;
    let per = size_of::<Position>() + size_of::<Range>() + 2 * size_of::<amm::Tick>();
    println!(
        "fixed image native Position={} Range={} Tick={} C9Portfolio={} C9Market={} C10Indexed={} C10Market={} fixed10000={}",
        size_of::<Position>(),
        size_of::<Range>(),
        size_of::<amm::Tick>(),
        size_of::<Portfolio>(),
        size_of::<Market>(),
        size_of::<Indexed>(),
        size_of::<amm::Indexed>(),
        size_of::<Portfolio>() + size_of::<Market>() + (LIVE_CAP - SLOTS) * per
    );
}

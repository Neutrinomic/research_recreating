pub mod memory;

use crate::{
    Display, Item, Token, Totals,
    peers::{FillRecord, PositionDetail},
    valid,
};
pub(crate) use Mem::{Data, Feed, Observation, Pool, Row, Snapshot, Source, Volume};
use Mem::{Label, Preference};
use cdk_rsx::Principal;
use cdk_rsx_store::{Access, Detached, Result, Scope};
use memory::current as Mem;

#[cdk_rsx::service(memory=Mem,view=View)]
pub(crate) struct Directory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Data::default())
}
impl<A: Access> View<'_, A> {
    pub fn inspect<R>(&self, f: impl FnOnce(&Data) -> R) -> Result<R> {
        Ok(f(&*self.memory.read()?))
    }
}
impl View<'_, Scope<'_>> {
    pub fn apply<R>(&self, f: impl FnOnce(&mut Data) -> R) -> Result<R> {
        Ok(f(&mut *self.memory.write()?))
    }
}

// Cover every registry generation, including each retired predecessor.
const POOLS: usize = 128;
const PAGE: u8 = 64;
const PREFERENCES: usize = 65_536;
const POSITIONS: usize = 10_000;
// Protect all previous allocations, even for retired pools or future
// registrations. Only rows after that prefix spend the common extension.
const PREFIX: u64 = 32_768;
pub const FILLS: u64 = 1_000_000;
const SHARED: u64 = FILLS - PREFIX;
const TOTAL: u64 = POOLS as u64 * PREFIX + SHARED;
const SHOWN: u8 = 1;
const HIDDEN: u8 = 2;
const WAIT: u64 = 60_000_000_000;

impl Source {
    pub fn matches(self, a: Principal, b: Principal, tier: u32) -> bool {
        self.fee_ppm == tier
            && ((self.ledger0, self.ledger1) == (a, b) || (self.ledger0, self.ledger1) == (b, a))
    }
}
impl From<Token> for Label {
    fn from(t: Token) -> Self {
        Self {
            name: t.name.as_str().into(),
            symbol: t.symbol.as_str().into(),
            decimals: t.decimals,
        }
    }
}
impl Label {
    fn describe(&self, id: Principal) -> Token {
        Token {
            id,
            name: self.name.to_string(),
            symbol: self.symbol.to_string(),
            decimals: self.decimals,
        }
    }
}
impl From<PositionDetail> for Row {
    fn from(p: PositionDetail) -> Self {
        Self {
            id: p.id,
            owner: p.owner,
            lower: p.lower,
            upper: p.upper,
            liquidity_low: p.liquidity[0],
            liquidity_high: p.liquidity[1],
            principal0: p.principal0,
            principal1: p.principal1,
            income0: p.income0,
            income1: p.income1,
            order: p.order,
            state: p.state,
        }
    }
}
impl Data {
    pub fn get(&self, id: Principal) -> Option<&Pool> {
        self.pools.get(&id)
    }
    pub fn get_mut(&mut self, id: Principal) -> Option<&mut Pool> {
        self.pools.get_mut(&id)
    }
    // Scan at most 64 map lengths. Deriving usage from retained rows also
    // covers the original already-populated owner without a migration counter.
    pub fn capacity(&self, pool: Principal) -> Option<crate::FillCapacity> {
        let f = &self.get(pool)?.feed;
        let mut total = 0u64;
        let mut shared_remaining = SHARED;
        for row in self.pools.values() {
            let count = row.feed.count();
            total = total.checked_add(count)?;
            shared_remaining = shared_remaining.checked_sub(count.saturating_sub(PREFIX))?;
        }
        let count = f.count();
        let own = PREFIX.saturating_sub(count);
        Some(crate::FillCapacity {
            count,
            observed_count: f.observed_count,
            observed_at: f.observed_at,
            observed_backlog: f.observed_count.checked_sub(count)?,
            pool_limit: FILLS,
            reserved_prefix: PREFIX,
            reserved_remaining: own,
            shared_limit: SHARED,
            shared_remaining,
            remaining: own + shared_remaining,
            catalog_limit: TOTAL,
            catalog_count: total,
        })
    }
    // A competing response may have spent the final shared row since our
    // first check. Refuse the whole page, then retry with a shorter limit.
    pub fn import_page(
        &mut self,
        pool: Principal,
        base: u64,
        observed: u64,
        now: u64,
        revision: u64,
        items: Vec<Item>,
    ) -> bool {
        let Some(space) = self.capacity(pool) else {
            return false;
        };
        if items.len() as u64 > space.remaining
            || items.len() > usize::from(crate::BATCH)
            || (base < observed && items.is_empty())
        {
            return false;
        }
        self.get_mut(pool).is_some_and(|p| {
            if !p.feed.append(base, observed, now, items) {
                return false;
            }
            p.high_water = p.high_water.max(revision);
            true
        })
    }
    pub fn resolve(&self, a: Principal, b: Principal, tier: u32) -> Option<&Pool> {
        self.pools
            .values()
            .find(|p| !p.latest.retired && p.latest.source.matches(a, b, tier))
    }
    fn after(&self, cursor: Option<Principal>) -> impl Iterator<Item = (&Principal, &Pool)> {
        use std::ops::Bound::{Excluded, Unbounded};
        self.pools
            .range((cursor.map_or(Unbounded, Excluded), Unbounded))
    }
    pub fn list(&self, after: Option<Principal>, limit: u8) -> Vec<Principal> {
        self.after(after)
            .take(usize::from(limit.min(PAGE)))
            .map(|(&id, _)| id)
            .collect()
    }
    pub fn has_slot_for(&self, pool: Principal) -> bool {
        self.pools.len() < POOLS && !self.pools.contains_key(&pool)
    }
    pub fn register(&mut self, latest: Observation, a: Token, b: Token) -> bool {
        let source = latest.source;
        // Recheck after peer calls. Another admission may have used the last slot.
        if !self.has_slot_for(source.pool)
            || latest.retired
            || self.resolve(a.id, b.id, source.fee_ppm).is_some()
            || (a.id, b.id) != (source.ledger0, source.ledger1)
        {
            return false;
        }
        self.pools.insert(
            source.pool,
            Pool {
                latest,
                high_water: latest.records,
                labels_at: latest.observed_at,
                token0: a.into(),
                token1: b.into(),
                snapshot: Default::default(),
                feed: Default::default(),
            },
        );
        true
    }
    fn preference(&self, owner: Principal, pool: Principal) -> Preference {
        self.preferences
            .get(&(owner, pool))
            .copied()
            .unwrap_or_default()
    }
    fn visible(&self, owner: Principal, pool: Principal, p: &Pool) -> bool {
        let pref = self.preference(owner, pool);
        match pref.kind {
            SHOWN => true,
            HIDDEN => false,
            _ => p.snapshot.revision().is_some_and(|r| {
                (pref.removed_through == 0 || r > pref.removed_through)
                    && p.snapshot
                        .visible
                        .range((owner, 0)..=(owner, u64::MAX))
                        .next()
                        .is_some()
            }),
        }
    }
    pub fn user_pools(&self, owner: Principal) -> Vec<Principal> {
        self.pools
            .iter()
            .filter_map(|(&id, p)| self.visible(owner, id, p).then_some(id))
            .collect()
    }
    pub fn owner_page(
        &self,
        owner: Principal,
        after: Option<Principal>,
        limit: u8,
    ) -> Option<crate::OwnerPage> {
        if !valid(owner) || after.is_some_and(|p| !valid(p)) || !(1..=PAGE).contains(&limit) {
            return None;
        }
        let mut entries = self.after(after);
        let mut pools = Vec::new();
        let mut examined = 0;
        let mut next = None;
        // Bound the number of visibility checks even for a sparse portfolio.
        // Hidden entries advance the cursor as well.
        for (&id, pool) in entries.by_ref().take(usize::from(limit)) {
            examined += 1;
            next = Some(id);
            if self.visible(owner, id, pool) {
                pools.push(id);
            }
        }
        if entries.next().is_none() {
            next = None;
        }
        Some(crate::OwnerPage {
            owner,
            pools,
            examined,
            next,
        })
    }
    fn can_edit(&self, owner: Principal, pool: Principal) -> bool {
        valid(owner)
            && self.pools.contains_key(&pool)
            && (self.preferences.len() < PREFERENCES
                || self.preferences.contains_key(&(owner, pool)))
            && self.preference(owner, pool).version < u64::MAX
    }
    // Both the signed update and its preview use the same local eligibility
    // check. A preview never allocates a preference or reserves a peer read.
    pub(crate) fn review_preference(
        &self,
        owner: Principal,
        pool: Principal,
        removal: bool,
        now: u64,
    ) -> Option<(Source, Option<bool>)> {
        let p = self.get(pool)?;
        if owner == Principal::anonymous() && !removal {
            return Some((p.latest.source, None));
        }
        if !self.can_edit(owner, pool) {
            return None;
        }
        let visible = self.visible(owner, pool, p);
        if removal && (!visible || now < self.preference(owner, pool).check_after) {
            return None;
        }
        Some((p.latest.source, Some(visible)))
    }
    fn preference_mut(&mut self, owner: Principal, pool: Principal) -> Option<&mut Preference> {
        if !self.can_edit(owner, pool) {
            return None;
        }
        Some(self.preferences.entry((owner, pool)).or_default())
    }
    pub fn follow(&mut self, owner: Principal, pool: Principal, show: bool) -> bool {
        let Some(pref) = self.preference_mut(owner, pool) else {
            return false;
        };
        let Some(next) = pref.version.checked_add(1) else {
            return false;
        };
        pref.version = next;
        pref.kind = if show { SHOWN } else { HIDDEN };
        true
    }
    // Reserve a rate-limited check. A lost reply leaves a finite cooldown.
    pub fn begin_remove(
        &mut self,
        owner: Principal,
        pool: Principal,
        now: u64,
    ) -> Option<(Source, u64)> {
        let (source, _) = self.review_preference(owner, pool, true, now)?;
        let pref = self.preference_mut(owner, pool)?;
        pref.version = pref.version.checked_add(1)?;
        pref.check_after = now.saturating_add(WAIT);
        Some((source, pref.version))
    }
    pub fn remove(
        &mut self,
        owner: Principal,
        pool: Principal,
        version: u64,
        records: u64,
    ) -> bool {
        let Some(p) = self.get_mut(pool) else {
            return false;
        };
        if p.high_water > records {
            return false;
        }
        p.high_water = records;
        let Some(pref) = self.preferences.get_mut(&(owner, pool)) else {
            return false;
        };
        if version != pref.version {
            return false;
        }
        pref.kind = 0;
        pref.removed_through = records;
        true
    }
}

impl Pool {
    pub fn display(&self) -> Display {
        let m = self.latest;
        let s = m.source;
        let state = &self.snapshot;
        Display {
            pool: s.pool,
            registry: s.registry,
            creation: s.creation,
            creator: s.creator,
            token0: self.token0.describe(s.ledger0),
            token1: self.token1.describe(s.ledger1),
            fee_ppm: s.fee_ppm,
            spacing: s.spacing,
            tick: m.tick,
            sqrt: m.sqrt.to_vec(),
            active: m.active.to_vec(),
            fee0: m.fee0,
            fee1: m.fee1,
            mode: m.mode,
            orders: m.orders,
            retired: m.retired,
            records: m.records,
            high_water: self.high_water,
            labels_at: self.labels_at,
            observed_at: m.observed_at,
            published: state.revision(),
            published_at: state.published_at,
            positions: state.visible.len() as u64,
            cursor: state.cursor,
            dirty: state.revision() != Some(self.high_water),
        }
    }
    pub fn commit_page(
        &mut self,
        generation: u64,
        latest: Observation,
        after: u64,
        rows: Vec<Row>,
        last: bool,
    ) -> bool {
        let snapshot = &mut self.snapshot;
        let Some(next) = generation.checked_add(1) else {
            return false;
        };
        let restart = self.latest.records != latest.records;
        let expected = if restart { 0 } else { snapshot.cursor };
        if generation != snapshot.generation
            || self.latest.source != latest.source
            || self.high_water > latest.records
            || self.latest.retired && !latest.retired
            || expected != after
            || rows.first().is_some_and(|r| r.id <= after)
            || rows.windows(2).any(|p| p[0].id >= p[1].id)
            || (!last && rows.is_empty())
            || rows.len() + (if restart { 0 } else { snapshot.pending.len() }) > POSITIONS
        {
            return false;
        }
        if restart {
            snapshot.pending.clear();
        }
        for row in rows {
            snapshot.cursor = row.id;
            snapshot.pending.insert((row.owner, row.id), row);
        }
        if last {
            snapshot.visible = std::mem::take(&mut snapshot.pending);
            snapshot.cursor = 0;
            snapshot.ready = true;
            snapshot.published = latest.records;
            snapshot.published_at = latest.observed_at;
        }
        self.high_water = latest.records;
        self.latest = latest;
        snapshot.generation = next;
        true
    }
}
impl Snapshot {
    fn revision(&self) -> Option<u64> {
        self.ready.then_some(self.published)
    }
    pub fn page(&self, owner: Principal, revision: u64, after: u64, limit: u8) -> Option<Vec<Row>> {
        if !valid(owner) || self.revision() != Some(revision) {
            return None;
        }
        let Some(start) = after.checked_add(1) else {
            return Some(vec![]);
        };
        Some(
            self.visible
                .range((owner, start)..=(owner, u64::MAX))
                .take(usize::from(limit.min(32)))
                .map(|(_, r)| *r)
                .collect(),
        )
    }
}

impl Volume {
    fn with_fill(mut self, fill: FillRecord) -> Option<Self> {
        if fill.gross == 0
            || fill.gross < fill.minimum
            || fill.effective <= fill.swap_fee
            || fill.effective.checked_add(fill.residual) != Some(fill.requested)
        {
            return None;
        }
        let i = usize::from(!fill.zero_for_one);
        self.input[i] = self.input[i].checked_add(u128::from(fill.effective))?;
        self.fees[i] = self.fees[i].checked_add(u128::from(fill.swap_fee))?;
        self.output[1 - i] = self.output[1 - i].checked_add(u128::from(fill.gross))?;
        Some(self)
    }
}
fn limbs(v: u128) -> Vec<u64> {
    vec![v as u64, (v >> 64) as u64]
}
impl Feed {
    pub fn count(&self) -> u64 {
        self.records.len() as u64
    }
    pub fn matches_boundary(&self, base: u64, record: Option<FillRecord>) -> bool {
        self.count() == base && self.records.get(&base).copied() == record
    }
    pub fn totals(&self) -> Totals {
        let v = self.totals;
        Totals {
            count: self.count(),
            observed_count: self.observed_count,
            observed_at: self.observed_at,
            saved: self.saved,
            input0: limbs(v.input[0]),
            input1: limbs(v.input[1]),
            output0: limbs(v.output[0]),
            output1: limbs(v.output[1]),
            fees0: limbs(v.fees[0]),
            fees1: limbs(v.fees[1]),
        }
    }
    fn append(&mut self, base: u64, observed: u64, now: u64, items: Vec<Item>) -> bool {
        if self.count() != base
            || observed < self.observed_count
            || observed > FILLS
            || base + items.len() as u64 > observed
            || now < self.observed_at
        {
            return false;
        }
        let mut totals = self.totals;
        for (i, item) in items.iter().enumerate() {
            if item.sequence != base + i as u64 + 1 {
                return false;
            }
            let Some(sum) = totals.with_fill(item.fill) else {
                return false;
            };
            totals = sum;
        }
        for item in items {
            self.records.insert(item.sequence, item.fill);
        }
        self.totals = totals;
        self.observed_at = now;
        self.observed_count = observed;
        true
    }
    pub fn page(&self, after: u64, limit: u8) -> Vec<Item> {
        let Some(start) = after.checked_add(1) else {
            return vec![];
        };
        self.records
            .range(start..)
            .take(usize::from(limit.min(100)))
            .map(|(&sequence, &fill)| Item { sequence, fill })
            .collect()
    }
    pub fn acknowledge(&mut self, sequence: u64) -> bool {
        if sequence == 0 || sequence > self.count() || sequence > self.saved + 1 {
            return false;
        }
        self.saved = self.saved.max(sequence);
        true
    }
}

#[cfg(test)]
mod tests;

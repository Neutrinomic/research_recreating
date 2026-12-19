//! V2 stores each initialized tick once. A C9 Market is only a constant
//! size scratch window. Its table is empty when kept in the retained head.
use super::*;
use cdk_rsx_collections::nyxus::Map;
use std::ops::Bound::{Excluded, Unbounded};

pub(crate) const TICK_CAP: usize = 2 * crate::positions::LIVE_CAP;

#[derive(Debug, PartialEq, Eq, NyxusData)]
#[repr(C)]
pub(crate) struct Indexed {
    head: Market,
    ticks: Map<i32, Tick>,
    words: Map<i32, [u64; 4]>,
}

impl std::ops::Deref for Indexed {
    type Target = Market;
    fn deref(&self) -> &Market {
        &self.head
    }
}

pub(crate) struct Move {
    pub fill: Fill,
    pub crossed: Vec<Tick>,
}

impl Indexed {
    pub(crate) fn from_c9(mut m: Market) -> Option<Self> {
        if m.count as usize > MAX_TICKS || !settings(m.spacing, m.fee_ppm) {
            return None;
        }
        let mut ticks = Map::new();
        let mut words = Map::new();
        let mut active = 0u128;
        let mut all = 0u128;
        let mut prior = None;
        for &t in m.ticks() {
            if prior.is_some_and(|id| id >= t.id)
                || !(MIN_TICK..=MAX_TICK).contains(&t.id)
                || t.id % m.spacing != 0
                || t.gross == 0
                || t.gross > m.max_per_tick()?
                || t.net.unsigned_abs() > t.gross
            {
                return None;
            }
            all = all.checked_add_signed(t.net)?;
            if t.id <= m.tick {
                active = all;
            }
            prior = Some(t.id);
            ticks.insert(t.id, t);
            Self::bitmap(&mut words, t.id, m.spacing, true);
        }
        if all != 0 || active != m.active {
            return None;
        }
        m.count = 0;
        m.table = [Tick::default(); MAX_TICKS];
        Some(Self {
            head: m,
            ticks,
            words,
        })
    }

    fn bitmap(words: &mut Map<i32, [u64; 4]>, id: i32, spacing: i32, set: bool) {
        let c = id.div_euclid(spacing);
        let word = c.div_euclid(256);
        let bit = c.rem_euclid(256) as usize;
        let mask = 1u64 << (bit % 64);
        let row = words.entry(word).or_default();
        if set {
            row[bit / 64] |= mask;
        } else {
            row[bit / 64] &= !mask;
            if *row == [0; 4] {
                words.remove(&word);
            }
        }
    }

    pub(crate) fn head(&self) -> Market {
        self.head
    }
    pub(crate) fn len(&self) -> usize {
        self.ticks.len()
    }
    pub(crate) fn words(&self) -> impl Iterator<Item = (i32, [u64; 4])> + '_ {
        self.words.iter().map(|(&w, &bits)| (w, bits))
    }
    pub(crate) fn page(&self, after: i32) -> impl Iterator<Item = &Tick> {
        self.ticks
            .range((Excluded(after), Unbounded))
            .map(|(_, t)| t)
    }
    pub(crate) fn tick_at(&self, id: i32) -> Option<Tick> {
        self.ticks.get(&id).copied()
    }
    pub(crate) fn window(&self, lo: i32, hi: i32) -> Market {
        let mut m = self.head;
        for id in [lo, hi] {
            if let Some(t) = self.tick_at(id) {
                m.apply_tick(t);
            }
        }
        m
    }
    pub(crate) fn publish(&mut self, mut m: Market, edges: (i32, i32)) {
        let spacing = self.head.spacing;
        for id in [edges.0, edges.1] {
            if let Ok(i) = m.index(id) {
                if self.ticks.insert(id, m.table[i]).is_none() {
                    Self::bitmap(&mut self.words, id, spacing, true);
                }
            } else if self.ticks.remove(&id).is_some() {
                Self::bitmap(&mut self.words, id, spacing, false);
            }
        }
        for i in 0..m.count as usize {
            m.table[i] = Tick::default();
        }
        m.count = 0;
        self.head = m;
        // A local, permanent simulation seed may add two extra edges.
        assert!(self.len() <= TICK_CAP + 2);
    }

    pub(crate) fn quote(&self, left: bool, amount: u64) -> Option<Move> {
        let mut crossed = Vec::new();
        let mut fill = simulate(
            self.head,
            left,
            amount,
            self.ticks.len(),
            |m, left| {
                // In one directional fill every initialized edge is crossed
                // at most once. Already staged rows cannot be visited again.
                let next = if left {
                    self.ticks.range(..=m.tick).next_back()
                } else {
                    self.ticks.range((Excluded(m.tick), Unbounded)).next()
                };
                m.count = u16::from(next.is_some());
                if let Some((_, t)) = next {
                    m.table[0] = *t;
                }
            },
            |t| crossed.push(t),
        )?;
        fill.next.count = 0;
        fill.next.table[0] = Tick::default();
        Some(Move { fill, crossed })
    }

    pub(crate) fn commit(&mut self, delta: Move) {
        self.head = delta.fill.next;
        for t in delta.crossed {
            *self.ticks.get_mut(&t.id).expect("crossed initialized tick") = t;
        }
    }
}

impl Indexed {
    // At most the two edges of each of the 64 requested IDs.
    pub(crate) fn append_edges(&self, dst: &mut Market, edges: (i32, i32)) -> Result<(), u8> {
        for id in [edges.0, edges.1] {
            let t = self.tick_at(id).ok_or(crate::positions::MATH)?;
            if dst.index(id).is_err() && dst.ticks().len() >= MAX_TICKS {
                return Err(crate::positions::MATH);
            }
            dst.apply_tick(t);
        }
        Ok(())
    }
}

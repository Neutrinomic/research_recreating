//! The frozen book is a bounded working set. Physical slot numbers are
//! never used as permanent identities after a slot has been recycled.
use super::*;
use crate::{
    engine::REPLAY,
    venue::memory::current::{Archive, Closed, Print},
};

impl Archive {
    pub(crate) fn closed(&self, d: &Data, who: Principal, key: u64) -> Option<&Closed> {
        self.tickets.get(&(d.seat(who)?, key))
    }

    /// Convert a public cancellation fence locally, without rewriting the
    /// command retained in Rechain. Resting slots are in acceptance order.
    pub(crate) fn local_cutoff(&self, d: &Data, through: u64) -> Result<u64, u8> {
        if through > self.head {
            return Err(5);
        }
        Ok(self.ids[..d.books.count as usize].partition_point(|id| *id <= through) as u64)
    }

    pub(crate) fn check_shape(&self, d: &Data) -> bool {
        let n = d.books.count as usize;
        if n > ORDERS
            || d.books.fills as usize > n
            || self.through > self.head
            || self.head > 2 * crate::history::MAX_RECORDS
            || self.head != self.tickets.len() as u64 + n as u64
            || self.tickets.len() != self.by_id.len()
            || self.fills.len() as u64 != self.through
            || self.owned.len() != 2 * self.fills.len()
            || self.tapes.len() != self.fills.len()
            || self.ids[n..].iter().any(|id| *id != 0)
        {
            return false;
        }
        let mut last = 0;
        for (i, t) in d.books.orders().iter().enumerate() {
            let id = self.ids[i];
            if id <= last
                || id > self.head
                || t.owner == 0
                || t.owner > d.count
                || t.key == 0
                || self.tickets.contains_key(&(t.owner, t.key))
                || self.by_id.contains_key(&(t.owner, id))
            {
                return false;
            }
            last = id;
        }
        let live = d
            .books
            .orders()
            .iter()
            .filter(|t| t.status == RESTING)
            .count();
        let fills = d.books.fills as usize;
        live + fills <= n
            && d.books.trades[..fills].iter().all(|e| {
                let (m, t) = (e.maker as usize, e.taker as usize);
                m < t
                    && t < n
                    && d.books.orders[m].owner != d.books.orders[t].owner
                    && d.books.orders[m].asset == d.books.orders[t].asset
            })
    }

    /// Check old decisions before looking at capacity, price or deadline.
    /// Both sides of a route are terminal together and retire in one turn.
    pub(crate) fn rolls(&self, d: &Data, a: &Action) -> Result<bool, u8> {
        if !matches!(a.op, 3 | 4 | 9..=14 | 16 | 18 | 27 | 28) {
            return Ok(false);
        }
        let Some(owner) = d.seat(a.who) else {
            return Ok(false);
        };
        let old = self.tickets.get(&(owner, a.key));
        if matches!(a.op, 18 | 28) {
            let other = self.tickets.get(&(owner, a.index));
            if old.is_some() || other.is_some() {
                let (Some(s), Some(b)) = (old, other) else {
                    return Err(10);
                };
                let same = a.op == 18
                    && s.kind == FOK
                    && b.kind == FOK
                    && s.side == SELL
                    && b.side == BUY
                    && s.route_peer == a.index
                    && b.route_peer == a.key
                    && (s.asset, s.amount, s.price) == (a.asset, a.amount, a.price)
                    && (b.asset, b.amount, b.price) == (a.side, a.target_amount, a.target_price)
                    && s.deadline_ns == a.extra
                    && b.deadline_ns == a.extra;
                return Err(if same { REPLAY } else { 10 });
            }
            if d.books.lookup(owner, a.index).is_some() {
                return Ok(false);
            }
        }
        if let Some(t) = old {
            let kind = match a.op {
                11 => {
                    return Err(if matches!(t.status, CANCELLED | EXPIRED) {
                        REPLAY
                    } else {
                        13
                    });
                }
                10 => LIMIT,
                12 => IOC,
                13 => FOK,
                14 => POST,
                _ => return Err(10),
            };
            let same = t.route_peer == 0
                && (a.index == 0 || a.index == t.parent)
                && (t.asset, t.side, t.kind, t.amount, t.price, t.deadline_ns)
                    == (a.asset, a.side, kind, a.amount, a.price, a.extra);
            return Err(if same { REPLAY } else { 10 });
        }
        let added = match a.op {
            10 | 12..=14 | 27 => 1,
            18 | 28 => 2,
            _ => return Ok(false),
        };
        Ok(d.books.count as usize + added > ORDERS && d.books.lookup(owner, a.key).is_none())
    }
    /// Capture both fill participants before either slot moves.
    pub(crate) fn retire(&mut self, d: &Data, parents: &mut [u64; ORDERS]) {
        for e in &d.books.trades[..d.books.fills as usize] {
            let maker = &d.books.orders[e.maker as usize];
            let taker = &d.books.orders[e.taker as usize];
            self.through += 1;
            let id = self.through;
            let print = Print {
                asset: maker.asset,
                maker: maker.owner,
                taker: taker.owner,
                maker_key: maker.key,
                taker_key: taker.key,
                maker_side: maker.side,
                amount: e.amount,
                price: e.price,
                gross: e.gross,
                at_ns: e.at_ns,
            };
            assert!(self.fills.insert(id, print).is_none());
            assert!(self.owned.insert((maker.owner, id)));
            assert!(self.owned.insert((taker.owner, id)));
            assert!(self.tapes.insert((maker.asset, id)));
        }
        let mut kept = 0;
        for (i, t) in d.books.orders().iter().enumerate() {
            let id = self.ids[i];
            if t.status == RESTING {
                self.ids[kept] = id;
                parents[kept] = parents[i];
                kept += 1;
            } else {
                assert!(matches!(t.status, FILLED | CANCELLED | EXPIRED | KILLED) && t.held == 0);
                let closed = Closed {
                    id,
                    parent: parents[i],
                    asset: t.asset,
                    side: t.side,
                    kind: t.kind,
                    status: t.status,
                    key: t.key,
                    route_peer: t.route_peer,
                    amount: t.amount,
                    price: t.price,
                    filled: t.filled,
                    gross: t.gross,
                    fee: t.fee,
                    created_ns: t.created_ns,
                    deadline_ns: t.deadline_ns,
                };
                assert!(self.tickets.insert((t.owner, t.key), closed).is_none());
                assert!(self.by_id.insert((t.owner, id), t.key).is_none());
            }
        }
        self.ids[kept..].fill(0);
        parents[kept..].fill(0);
    }
}

impl Data {
    /// Planning compacts a private bounded copy. No index node is written
    /// before all reducers accept and the journal has space for this command.
    pub(crate) fn packed(&self) -> Box<Data> {
        let mut data = Box::new(*self);
        let mut count = 0;
        for t in self.books.orders().iter().filter(|t| t.status == RESTING) {
            data.books.orders[count] = *t;
            count += 1;
        }
        data.books.count = count as u16;
        data.books.fills = 0;
        data.books.orders[count..].fill(Ticket::default());
        data.books.trades.fill(Execution::default());
        data
    }
}

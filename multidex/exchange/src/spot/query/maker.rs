use super::*;
use crate::root;

#[path = "archive.rs"]
pub(super) mod archive;
#[path = "stage_views.rs"]
mod stage_views;

impl Data {
    pub(crate) fn books_expire(&mut self, a: &Action) -> Result<(), u8> {
        let mut closed = false;
        for i in 0..self.books.count as usize {
            let t = self.books.orders[i];
            if t.status == RESTING && (t.past(a.when) || a.index & (1 << (t.owner - 1)) != 0) {
                close(self, i, EXPIRED)?;
                closed = true;
            }
        }
        // A fired lease can be empty, but an empty poll cannot use history.
        if !closed && a.index == 0 {
            return Err(REPLAY);
        }
        Ok(())
    }

    fn selected(&self, a: &Action) -> Result<Vec<usize>, u8> {
        let owner = self.seat(a.who).ok_or(4u8)?;
        if a.asset as usize >= ASSETS {
            return Err(2);
        }
        if a.index > u64::from(self.books.count) {
            return Err(5);
        }
        Ok(self
            .books
            .orders()
            .iter()
            .take(a.index as usize)
            .enumerate()
            .filter(|(_, t)| {
                t.owner == owner && t.status == RESTING && (a.asset == 0 || t.asset == a.asset)
            })
            .map(|(i, _)| i)
            .collect())
    }

    pub(crate) fn cancel_through(&mut self, a: &Action) -> Result<(), u8> {
        let targets = self.selected(a)?;
        if targets.is_empty() {
            return Err(REPLAY);
        }
        for i in targets {
            close(self, i, CANCELLED)?;
        }
        Ok(())
    }
}

impl Data {
    pub(crate) fn head_order(&self) -> u64 {
        self.books.count.into()
    }

    pub(crate) fn previous_replacement(&self, a: &Action, keys: &[u64; 128]) -> Result<bool, u8> {
        let Some(id) = self.seat(a.who) else {
            return Ok(false);
        };
        let Some(i) = self.books.lookup(id, a.key) else {
            return Ok(false);
        };
        if a.index == 0 || keys[i] != a.index {
            return Ok(false);
        }
        let t = self.books.orders[i];
        if (t.amount, t.price, t.deadline_ns) != (a.amount, a.price, a.extra) {
            return Err(10);
        }
        Ok(true)
    }

    pub(crate) fn valid_parent(&self, a: &Action) -> bool {
        let Some(owner) = self.seat(a.who) else {
            return false;
        };
        let Some(i) = self.books.lookup(owner, a.index) else {
            return false;
        };
        let t = self.books.orders[i];
        t.status == CANCELLED && t.route_peer == 0 && (t.asset, t.side) == (a.asset, a.side)
    }

    pub(crate) fn replacement(&self, who: Principal, old: u64, new: u64) -> Result<(u8, u8), u8> {
        let id = self.seat(who).ok_or(4u8)?;
        let slot = self.books.lookup(id, old).ok_or(8u8)?;
        let ticket = self.books.orders[slot];
        if ticket.status != RESTING || ticket.route_peer != 0 {
            return Err(13);
        }
        if new == 0 || self.books.lookup(id, new).is_some() || self.transfer(who, new).is_some() {
            return Err(10);
        }
        Ok((ticket.asset, ticket.side))
    }

    pub(crate) fn cancel_count(&self, a: &Action) -> Result<u16, u8> {
        self.selected(a).map(|indices| indices.len() as u16)
    }
}

#[cdk_rsx::dto]
#[derive(Clone)]
pub struct MyOrder {
    pub asset: u8,
    pub order: Order,
}

#[cdk_rsx::dto]
pub struct MyFill {
    pub asset: u8,
    pub fill: Fill,
}

// These are caller projections, including closed tickets, in a single read
// of the committed prefix. A key alone discloses no foreign order.
#[cdk_rsx::query]
fn order_status(keys: Vec<u64>) -> Vec<Option<MyOrder>> {
    if keys.len() > ORDERS {
        return vec![];
    }
    let who = api::msg_caller();
    let now = api::time();
    root::read(|app| {
        let v = app.venue();
        let mask = v.due(now)?;
        v.inspect_archive(|d, h| archive::statuses(d, h, who, &keys, now, mask))
    })
}

#[cdk_rsx::query]
fn my_fills(after: u64, limit: u16) -> Vec<MyFill> {
    let who = api::msg_caller();
    root::read(|app| {
        app.venue()
            .inspect_archive(|d, h| archive::fill_page(d, h, who, after, 0, limit.min(200)).fills)
    })
}

// Resolve the same immutable identity on either side of a compaction.
// Used during KEEP to verify the parent, side and original successor terms.
impl Data {
    pub(crate) fn replacement_ticket(
        &self,
        archive: &crate::venue::memory::current::Archive,
        parents: &[u64; 128],
        owner: u8,
        key: u64,
    ) -> Option<crate::venue::memory::current::Closed> {
        if let Some(t) = archive.tickets.get(&(owner, key)) {
            return Some(*t);
        }
        let i = self.books.lookup(owner, key)?;
        let t = self.books.orders[i];
        Some(crate::venue::memory::current::Closed {
            id: archive.ids[i],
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
        })
    }
}

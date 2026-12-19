//! Consult the committed ticket status, not a time-adjusted query view.
//! A due ticket with a live hold still needs the ordinary expiry reducer.
use super::*;
use crate::venue::memory::current::Archive;

impl Archive {
    pub(crate) fn resolve_limit(
        &self,
        d: &Data,
        owner: u8,
        id: u64,
        receipt: impl FnOnce(u64) -> Result<StageReceipt, u8>,
    ) -> Result<Option<u64>, u8> {
        let ids = self.ids.get(..d.books.count as usize).ok_or(251u8)?;
        if ids.windows(2).any(|p| p[0] >= p[1]) || ids.last().is_some_and(|last| *last > self.head)
        {
            return Err(251);
        }
        let retired = self.by_id.get(&(owner, id));
        let mine = if let Ok(i) = ids.binary_search(&id) {
            let t = &d.books.orders[i];
            if t.owner != owner {
                return Err(8);
            }
            if retired.is_some()
                || self.tickets.contains_key(&(owner, t.key))
                || t.filled > t.amount
                || d.books.lookup(owner, t.key) != Some(i)
            {
                return Err(251);
            }
            let mut order = order_row(i, t, t.status);
            order.id = id;
            MyOrder {
                asset: t.asset,
                order,
            }
        } else {
            let &key = retired.ok_or(8u8)?;
            let t = self.tickets.get(&(owner, key)).ok_or(251u8)?;
            if t.key != key
                || t.id != id
                || t.status == RESTING
                || t.filled > t.amount
                || d.books.lookup(owner, key).is_some()
            {
                return Err(251);
            }
            archive::closed(t)
        };
        let t = &mine.order;
        let r = receipt(t.key)?;
        if id > self.head || t.key == 0 || !mine.matches_release(&r) {
            return Err(251);
        }
        let spent = if t.side == BUY {
            t.gross.checked_add(t.fee).ok_or(251u8)?
        } else {
            t.filled
        };
        if spent.checked_add(t.held).is_none_or(|v| v > r.reserved) {
            return Err(251);
        }
        let asset = if t.side == BUY {
            0
        } else {
            mine.asset as usize
        };
        match t.status {
            RESTING
                if t.remaining > 0
                    && hold(mine.asset, t.side, t.remaining, t.price) == Ok(t.held)
                    && d.user(owner).held[asset] >= t.held =>
            {
                Ok(Some(t.key))
            }
            CANCELLED | EXPIRED if t.remaining > 0 && t.held == 0 => Ok(None),
            FILLED if t.remaining == 0 && t.held == 0 => Err(13),
            _ => Err(251),
        }
    }
}

//! Keep the only sizing and matching implementation inside the original book.
use super::*;

impl Data {
    pub(crate) fn stage_reserve(&self, a: &Action) -> Result<u128, u8> {
        units::admit(a.asset, a.side, a.amount, a.price)
    }

    pub(crate) fn working_occupancy(&self) -> usize {
        self.books
            .orders()
            .iter()
            .filter(|t| t.status == RESTING)
            .count()
    }

    pub(crate) fn stage_outcome(&self, owner: u8, key: u64) -> Result<(u8, u128, u128), u8> {
        let t = self.books.orders().last().ok_or(251u8)?;
        if (t.owner, t.key, t.kind, t.held) != (owner, key, FOK, 0) {
            return Err(251);
        }
        let status = match t.status {
            FILLED if t.filled == t.amount => 2,
            KILLED if t.filled == 0 && t.gross == 0 && t.fee == 0 => 3,
            _ => return Err(251),
        };
        Ok((status, t.gross, t.fee))
    }

    pub(crate) fn add_order_holds(&self, totals: &mut [[u128; ASSETS]; SEATS]) -> Option<()> {
        for t in self.books.orders().iter().filter(|t| t.status == RESTING) {
            let slot = totals
                .get_mut(t.owner.checked_sub(1)? as usize)?
                .get_mut(t.input())?;
            *slot = slot.checked_add(t.held)?;
        }
        Some(())
    }
}

impl Data {
    /// Check the canonical planner's ticket against the original private
    /// authorization before committing the trade and all maker fills.
    pub(crate) fn limit_outcome(
        &self,
        s: &crate::venue::memory::current::Stage,
    ) -> Result<(u128, u128), u8> {
        let t = self.books.orders().last().ok_or(251u8)?;
        if (
            t.owner,
            t.key,
            t.kind,
            t.asset,
            t.side,
            t.amount,
            t.price,
            t.deadline_ns,
            t.created_ns,
        ) != (
            s.owner,
            s.key,
            LIMIT,
            s.asset,
            s.side,
            s.amount,
            crate::venue::stage_api::StageReceipt::from(s)
                .execution_price(s.final_ns)?
                .ok_or(251u8)?,
            s.deadline_ns,
            s.final_ns,
        ) || t.filled > t.amount
            || t.route_peer != 0
        {
            return Err(251);
        }
        let keep = match t.status {
            RESTING if t.filled < t.amount => hold(t.asset, t.side, t.remaining(), t.price)?,
            FILLED if t.filled == t.amount => 0,
            CANCELLED if t.filled < t.amount => 0, // unpayable tail
            _ => return Err(251),
        };
        let spent = if t.side == BUY {
            t.gross.checked_add(t.fee).ok_or(251u8)?
        } else {
            t.filled
        };
        if t.held != keep || spent.checked_add(keep).is_none_or(|n| n > s.reserved) {
            return Err(251);
        }
        Ok((t.gross, t.fee))
    }
}

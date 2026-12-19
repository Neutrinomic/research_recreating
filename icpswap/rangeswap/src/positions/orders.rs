//! A limit qualifies a position at placement. Conversion depends on the
//! opposite end of the range, including at the later execution turn.
use super::*;

impl Portfolio {
    /// Check every resting order, including after a blacklist removal.
    /// The original traverses lower prices descending, then upper ascending,
    /// and pops in reverse. Order IDs break ties within one timestamp.
    pub fn after_trade(&mut self, tick: i32, blocked: impl Fn(Principal) -> bool) {
        if !self.orders_enabled {
            return;
        }
        let mut selected = Vec::new();
        let mut new = Vec::new();
        for (i, p) in self.positions.iter_mut().enumerate() {
            if !p.locked() || p.state == EXECUTING {
                continue;
            }
            if blocked(p.owner) {
                if p.state == SELECTED {
                    p.release_worker(RESTING);
                }
            } else if p.state == SELECTED {
                selected.push(i);
            } else if p.converted(tick) {
                new.push(i);
            }
        }
        selected.sort_unstable_by_key(|i| self.positions[*i].rank);
        new.sort_unstable_by(|a, b| {
            let a = &self.positions[*a];
            let b = &self.positions[*b];
            let key = |p: &Position| (p.limit, p.placed, p.order);
            a.upper_order.cmp(&b.upper_order).then_with(|| {
                if a.upper_order {
                    key(a).cmp(&key(b))
                } else {
                    key(b).cmp(&key(a))
                }
            })
        });
        // Compact ranks to keep the top of stack bounded despite bounces.
        for (rank, i) in selected.into_iter().chain(new).enumerate() {
            self.positions[i].state = SELECTED;
            self.positions[i].rank = (rank + 1) as u8;
        }
    }

    pub fn next_order(&self) -> Option<(u64, u64)> {
        self.positions
            .iter()
            .filter(|p| matches!(p.state, SELECTED | EXECUTING))
            .max_by_key(|p| (p.state == EXECUTING, p.rank))
            .map(|p| (p.id, p.order))
    }

    /// Claim one selected exit for an asynchronous worker. Persist the
    /// generation before scheduling a worker. Timeout alone never burns
    /// liquidity. At the final timeout return generation zero to signal
    /// that the failure transition must be saved with no new dispatch.
    pub fn begin(&mut self, now: u64) -> Result<Ticket, u8> {
        let (id, _) = self.next_order().ok_or(NOT_FOUND)?;
        let slot = self.index(id)?;
        let p = &mut self.positions[slot];
        if p.state == EXECUTING && now < p.retry_at {
            return Err(BUSY);
        }
        if p.attempts >= 3 {
            let ticket = p.ticket();
            self.fail(ticket)?;
            return Ok(self.positions[slot].ticket());
        }
        // The source uses IC nanoseconds to jitter the nominal 10, 20
        // and 40 second intervals. Record the deadline for exact replay.
        let seconds = 10u64 << p.attempts;
        let width = seconds / 4;
        let delay = (seconds - width / 2 + now % width) * 1_000_000_000;
        let retry_at = now.checked_add(delay).ok_or(MATH)?;
        self.highest_generation = self.highest_generation.checked_add(1).ok_or(BUSY)?;
        p.state = EXECUTING;
        p.generation = self.highest_generation;
        p.attempts += 1;
        p.retry_at = retry_at;
        Ok(p.ticket())
    }

    fn worker(&mut self, ticket: Ticket) -> Result<&mut Position, u8> {
        let slot = self.index(ticket.id)?;
        let p = &mut self.positions[slot];
        if p.state != EXECUTING || p.ticket() != ticket {
            return Err(CONFLICT);
        }
        Ok(p)
    }

    /// The interrupted attempt never reached an exit verdict. Keep earlier
    /// watchdog losses for a still-converted order. A reversal starts a new
    /// wait at the original limit. The next worker receives a fresh generation.
    pub(crate) fn revoke_worker(&mut self, ticket: Ticket, tick: i32) -> Result<(), u8> {
        let p = self.worker(ticket)?;
        let prior = p.attempts.checked_sub(1).ok_or(CONFLICT)?;
        p.release_worker(RESTING);
        if p.converted(tick) {
            p.attempts = prior;
        }
        Ok(())
    }

    /// Only a confirmed exit failure or exhausted watchdog unlocks the ID.
    pub fn fail(&mut self, ticket: Ticket) -> Result<(), u8> {
        self.worker(ticket)?.release_worker(FAILED);
        Ok(())
    }

    pub(crate) fn release_exit(&mut self, id: u64, cancel: bool) -> Result<(), u8> {
        let slot = self.index(id)?;
        let p = &mut self.positions[slot];
        if p.locked() || matches!(p.state, FAILED | DISABLED) {
            p.release_worker(if cancel { RESTING } else { DISABLED });
        }
        Ok(())
    }

    pub fn set_orders_enabled(&mut self, enabled: bool) {
        if !enabled {
            for p in &mut self.positions {
                if p.locked() {
                    p.release_worker(DISABLED);
                }
            }
        }
        self.orders_enabled = enabled;
    }
}

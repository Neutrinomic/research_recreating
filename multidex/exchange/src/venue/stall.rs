//! Separate opt-in policy for a stalled price round. The existing receipt
//! retains the submitted cap, policy and reference. No journal replay, query
//! or cancellation needs to consult the current price to derive the ticket.
use super::{Mem, stage_api::StageReceipt};
use crate::state::SECOND;

pub(super) const EXTENDED: u8 = 32;
pub(super) const STALL: u64 = 15 * SECOND;
pub(super) const AGE: u64 = 180 * SECOND;
pub(super) const REFUND: u8 = 5;

pub(super) fn valid_window(status: u8, created: u64, deadline: u64) -> bool {
    let length = deadline.saturating_sub(created);
    if status & EXTENDED == 0 {
        (1..=STALL).contains(&length)
    } else {
        length > STALL && length <= 60 * SECOND
    }
}

// Only extended orders can remain open at the soft wake. In particular,
// nobody can convert an old customer's expiry into trade authorization.
pub(super) fn wake(created: u64, deadline: u64) -> u64 {
    deadline.min(created.saturating_add(STALL))
}

impl Mem::Data {
    pub(super) fn stage_wake(&self) -> Option<u64> {
        self.active()
            .iter()
            .map(|r| wake(r.created_ns, r.deadline_ns))
            .min()
    }
}

impl StageReceipt {
    pub(crate) fn released_limit(&self) -> bool {
        self.status & !EXTENDED == super::LIMIT_RELEASED
    }

    /// Check the exact timing facts from the recorded action. A timeout uses
    /// either the previous publication (3/4) or no price at all (5). A later
    /// publication (1/2) is an ordinary release even after the soft wake.
    pub(crate) fn execution_price(&self, now: u64) -> Result<Option<u128>, u8> {
        let age = now.checked_sub(self.created_ns).ok_or(12u8)?;
        let timeout = self.source >= 3;
        let limit = self.status & super::staging::LIMIT_POLICY != 0;
        if !valid_window(self.status, self.created_ns, self.deadline_ns)
            || now >= self.deadline_ns
            || timeout && (self.status & EXTENDED == 0 || age < STALL)
        {
            return Err(12);
        }
        if self.source == REFUND {
            return if self.round == 0
                && self.mark == 0
                && self.dispatch_ns == 0
                && self.observed_ns == 0
                && self.applied_ns == 0
            {
                Ok(None)
            } else {
                Err(12)
            };
        }
        if !(1..=4).contains(&self.source)
            || self.mark == 0
            || self.round == 0
            || self.dispatch_ns == 0
            || (self.dispatch_ns <= self.created_ns) != timeout
            || self.dispatch_ns > self.applied_ns
            || self.applied_ns > now
            || self.observed_ns == 0
            || self.observed_ns > self.applied_ns
            || matches!(self.source, 1 | 3) && self.observed_ns < self.dispatch_ns
            || self.source != 1 && now - self.observed_ns > AGE
            || timeout && !limit
        {
            return Err(12);
        }
        if !timeout {
            return Ok(Some(self.price));
        }
        // Integer E8, rounded towards the reference. The original maximum
        // bid or minimum ask always wins when it is more restrictive.
        let price = match self.side {
            0 => self
                .price
                .min(self.mark.checked_mul(102).ok_or(12u8)? / 100),
            1 => self
                .price
                .max(self.mark.checked_mul(98).ok_or(12u8)?.div_ceil(100)),
            _ => return Err(12),
        };
        Ok(Some(price))
    }
}

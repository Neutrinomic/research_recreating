//! Read the earliest absolute user deadline from the frozen v1 tickets.
//! Zero means all resting orders have indefinite lifetime.
use super::{Books, RESTING};
impl Books {
    pub(crate) fn hard_deadline(&self) -> u64 {
        self.orders()
            .iter()
            .filter(|t| t.status == RESTING && t.deadline_ns != 0)
            .map(|t| t.deadline_ns)
            .min()
            .unwrap_or(0)
    }
}

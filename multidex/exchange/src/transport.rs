//! A ledger call can still await its response after independent history
//! evidence has already retired the financial lock. These permits measure
//! live futures only. Durable unresolved instructions are capped in engine.
use crate::state::{MAX_PENDING, PAYOUT_LANES};
use std::cell::Cell;

thread_local! {
    static PAYMENTS: Cell<usize> = const { Cell::new(0) };
    static HISTORY: Cell<usize> = const { Cell::new(0) };
    static MAINTENANCE: Cell<usize> = const { Cell::new(0) };
}

#[must_use]
pub(crate) struct Permit(&'static std::thread::LocalKey<Cell<usize>>);
impl Permit {
    fn acquire(pool: &'static std::thread::LocalKey<Cell<usize>>, cap: usize) -> Option<Self> {
        pool.with(|n| {
            if n.get() >= cap {
                return None;
            }
            n.set(n.get() + 1);
            Some(Self(pool))
        })
    }
    pub fn payment(payout: bool) -> Option<Self> {
        Self::acquire(
            &PAYMENTS,
            if payout {
                MAX_PENDING
            } else {
                MAX_PENDING - PAYOUT_LANES
            },
        )
    }
    pub fn history() -> Option<Self> {
        Self::acquire(&HISTORY, 4)
    }
    pub fn maintenance() -> Option<Self> {
        Self::acquire(&MAINTENANCE, 2)
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.with(|n| n.set(n.get() - 1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_reconciliation_cannot_give_back_a_live_callback_slot() {
        let pulls: Vec<_> = (0..6).map(|_| Permit::payment(false).unwrap()).collect();
        assert!(Permit::payment(false).is_none());
        let first = Permit::payment(true).unwrap();
        let _second = Permit::payment(true).unwrap();
        let history: Vec<_> = (0..4).map(|_| Permit::history().unwrap()).collect();
        assert!(Permit::history().is_none());
        let _operator = Permit::maintenance().unwrap();
        drop(history);
        // Local posting may have happened. The peer callback is still live.
        assert!(Permit::payment(true).is_none());
        drop(first);
        assert!(Permit::payment(false).is_none());
        let _exit = Permit::payment(true).unwrap();
        drop(pulls);
        assert!(Permit::payment(false).is_some());
    }
}

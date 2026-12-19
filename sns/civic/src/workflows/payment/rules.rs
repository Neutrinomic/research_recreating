use super::memory::current::{Decision, Error, Receipt};
use crate::{
    funds::{Entry, REPLAY_WINDOW_NS},
    ledger::{Outcome, Payment},
};
use cdk_rsx_takt::{Evidence, ParticipantContract, Reply, Safety};

pub const LEDGER: ParticipantContract = ParticipantContract {
    id: "civic.payment.transfer.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};

pub(super) fn may_send(entry: &Entry, now_ns: u64) -> bool {
    let p = &entry.payment;
    p.block.is_none()
        && !p.failed
        && now_ns / 1_000_000_000 < entry.deadline
        && now_ns
            .checked_sub(p.created_at_time)
            .is_some_and(|age| age < REPLAY_WINDOW_NS)
}

impl Receipt {
    pub(super) fn recorded(payment: &Payment) -> Option<Self> {
        let decision = match (payment.block, payment.failed) {
            (Some(block), false) => Decision::Paid(block),
            (None, true) => Decision::Declined,
            _ => return None,
        };
        Some(Self {
            operation: payment.id,
            decision,
        })
    }

    pub(super) fn block(self) -> Option<u64> {
        match self.decision {
            Decision::Paid(block) => Some(block),
            Decision::Declined => None,
        }
    }
}

// Takt can still accept positive data after a logical timeout. Because a
// refusal also travels as progress to Account, never turn a late refusal
// into that progress. A controlled replay could already be in flight.
pub(super) fn classify(
    payment: &Payment,
    outcome: Outcome,
    before_timeout: bool,
) -> Reply<Receipt, Error> {
    let decision = match outcome {
        Outcome::Paid(block) => Decision::Paid(block),
        Outcome::Declined if payment.attempts == 1 && before_timeout => Decision::Declined,
        Outcome::Declined | Outcome::Unknown => return Reply::Unknown,
    };
    Reply::Ok(Receipt {
        operation: payment.id,
        decision,
    })
}

use super::memory::current::{Decision, Rejected, Result, Sent};
use cdk_rsx_takt::{Evidence, ParticipantContract, Safety};

// A timed-out inspection must also stop under the existing lock. A new
// status observation can resolve that task without resubmitting an install.
pub const STATUS: ParticipantContract = ParticipantContract {
    id: "civic.upgrade.status.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};
pub const PAUSE: ParticipantContract = ParticipantContract {
    id: "civic.upgrade.pause.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};
pub const INSTALL: ParticipantContract = ParticipantContract {
    id: "civic.upgrade.install.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};

pub fn permitted(input: &Decision) -> Option<Sent> {
    match input {
        Decision::Permit(sent) => Some(*sent),
        _ => None,
    }
}

pub fn denied(input: &Decision) -> Option<Rejected> {
    match input {
        Decision::Deny(rejected) => Some(*rejected),
        _ => None,
    }
}

pub fn applied(input: &Decision) -> Option<Result> {
    match input {
        Decision::Applied(result) => Some(*result),
        _ => None,
    }
}

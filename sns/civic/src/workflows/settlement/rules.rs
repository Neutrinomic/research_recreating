use cdk_rsx_takt::{Evidence, ParticipantContract, Safety};

// No automatic resend. A continuation must obtain a matching receipt or
// recheck the original hold and its deduplication window before any call.
pub const CIV: ParticipantContract = ParticipantContract {
    id: "civic.settlement.fund.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};

// Governance persists the original (owner, stake) -> neuron receipt.
// Manual retries remain in Takt's queue and use the exact same arguments.
pub const GOVERNANCE: ParticipantContract = ParticipantContract {
    id: "civic.settlement.register.v1",
    safety: Safety::Idempotent,
    evidence: Evidence::Receipt,
};

pub const ICP: ParticipantContract = ParticipantContract {
    id: "civic.settlement.sweep.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};

use super::memory::current::{Decision, Permit, Receipt, Request};
use crate::{types::AppOrigin, upgrades::custody_ic::Info};
use cdk_rsx::Principal;
use cdk_rsx_takt::{Evidence, ParticipantContract, Safety};

// A failed inspection, including a timeout, pauses this visit. A helper can
// resolve it from fresh replicated evidence for the same execution.
pub const STATUS: ParticipantContract = ParticipantContract {
    id: "civic.return_app.status.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};
pub const CONTROLLERS: ParticipantContract = ParticipantContract {
    id: "civic.return_app.controllers.v1",
    safety: Safety::Reconcile,
    evidence: Evidence::Reconcile,
};

pub fn permitted(input: &Decision) -> Option<Permit> {
    match input {
        Decision::Send(permit) => Some(*permit),
        _ => None,
    }
}

pub fn confirmed(input: &Decision) -> Option<Receipt> {
    match input {
        Decision::Confirm(receipt) => Some(*receipt),
        _ => None,
    }
}

pub fn recheck(input: &Decision) -> Option<Request> {
    match input {
        Decision::Recheck(request) => Some(*request),
        _ => None,
    }
}

// The management reply identifies its target through the call context.
// Both images must also match the most recent controller-change record.
// A later change away and back to the same set is a different history.
pub(super) fn observe(
    app: Principal,
    root: Principal,
    origin: &AppOrigin,
    secured_at: u64,
    info: &Info,
) -> Option<Decision> {
    let restored_at = secured_at.checked_add(1)?;
    if origin.app != app
        || origin.controllers.is_empty()
        || origin.controllers.contains(&root)
        || info.wasm_hash != origin.wasm_hash
        || info.last_controllers.as_ref() != Some(&info.controllers)
    {
        return None;
    }
    if info.changes == secured_at
        && info.controllers == [root]
        && origin.controllers.contains(&info.last_origin)
    {
        Some(Decision::Send(Permit { app, secured_at }))
    } else if info.changes == restored_at
        && info.controllers == origin.controllers
        && info.last_origin == root
    {
        Some(Decision::Confirm(Receipt { app, restored_at }))
    } else {
        None
    }
}

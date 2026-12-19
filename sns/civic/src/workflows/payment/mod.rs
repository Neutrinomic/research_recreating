//! One Takt execution per held debit. Only domain thunks can admit a payment.
//! Public continuations cannot select an account, change terms or supply a result.
pub mod memory;
pub mod operations;
mod recovery;
pub mod rules;
#[cfg(test)]
mod tests;

use crate::{
    audit::{FUNDS_EXIT_SLOTS, Record as _},
    funds::{Flow, Intent, Route as Key},
    ledger::Payment,
    root,
    workflows::Services,
};
use cdk_rsx::api;
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Phase, Problem, Snapshot, Status};
use memory::current::{Error, Progress, Receipt};
pub use operations::Operations;
pub(crate) use recovery::recovered;

cdk_rsx_takt::workflow!("payment");

pub(crate) struct Factory(pub(crate) Services);

impl cdk_rsx_takt::DefinitionFactory for Factory {
    type Data = Progress;
    type Error = Error;
    type View<'a, 's>
        = generated::Workflow<Operations<'a, 's>>
    where
        Self: 'a,
        's: 'a;

    fn view<'a, 's>(&'a self, scope: &'a Scope<'s>) -> Self::View<'a, 's> {
        generated::Workflow::new(Operations::new(&self.0, scope))
    }
}

/// The domain reserves its own hold in the same IC turn. A caller that has
/// already written that hold must trap if admission fails.
pub(crate) fn start(intent: Intent) -> Result<u64, String> {
    if matches!(intent.key, Key::Fund(_) | Key::Sweep(_)) {
        return Err("buyer transfers require a settlement".into());
    }
    let now = api::time();
    root::with(|app| {
        let funds = app.funds();
        if let Some(prior) = funds.lookup(intent.key)? {
            let Flow::Payment(id) = prior.flow else {
                return Ok(Err("different workflow owns this payment".into()));
            };
            if !prior.matches(&intent) {
                return Ok(Err("payment terms changed".into()));
            }
            // Only a conclusive refusal can allow a fresh authorization.
            if !prior.payment.failed {
                return Ok(Ok(id));
            }
        }
        let cfg = app.settings().config()?;
        if let Err(reason) = intent.validate(&cfg, api::canister_self(), now) {
            return Ok(Err(reason));
        }
        if matches!(intent.key, Key::Maturity(..))
            && !app
                .council()
                .select(|d| crate::council::parameters(d).enabled())?
        {
            return Ok(Err("maturity issuance disabled".into()));
        }
        // Keep space for every neuron's first orderly exit. A fee sweep
        // or a booked maturity request already owns its first payout pair.
        // Partial exits additionally protect the floor when quoted by Council.
        let slots = funds.required_slots(intent.key)?;
        let headroom = match intent.key {
            Key::Grant(_) | Key::Extra(..) | Key::ChildExtra(..) | Key::Split(..) => {
                FUNDS_EXIT_SLOTS
            }
            Key::Maturity(..) if slots > 0 => FUNDS_EXIT_SLOTS,
            _ => 0,
        };
        if !app
            .audit()
            .available(crate::funds::Command::ID, slots + headroom)?
        {
            return Ok(Err("insufficient payment history capacity".into()));
        }
        let operation = funds.next_id()?;
        let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
        // Zero budget prevents Authorize from observing a partial reservation.
        let id = match app
            .payments()
            .send(&workflow, Progress::Reserved(operation), now, 0)?
        {
            Ok(id) => id,
            Err(Problem::Busy) => return Ok(Err("payment queue full".into())),
            Err(Problem::PayloadTooLarge) => return Ok(Err("payment input too large".into())),
            Err(_) => return Ok(Err("payment admission unavailable".into())),
        };
        let reserved = funds
            .reserve(app.audit(), &cfg, intent, Flow::Payment(id), now)?
            .expect("payment admission requires its matching reservation");
        assert_eq!(reserved.payment.id, operation);
        Ok(Ok(id))
    })
}

#[cdk_rsx::dto]
pub struct PaymentStatus {
    pub id: u64,
    pub operation_id: u64,
    pub status: String,
    pub stage: String,
    pub block: Option<u64>,
}

// A verified ledger block may precede the Local accounting turn. Wait for
// completion while Takt still holds the execution. The funds journal retains
// the terminal receipt past the runtime's bounded result retention.
fn describe(
    p: &Payment,
    snapshot: Option<&Snapshot<Progress, Error>>,
) -> (&'static str, &'static str) {
    let terminal = Receipt::recorded(p);
    if let Some(s) = snapshot {
        if s.input != Progress::Reserved(p.id) {
            return ("Failed", "Unavailable");
        }
        match s.status {
            Status::Running => {
                let node = s.nodes.first();
                let stage = match node.map_or(s.input, |n| n.data) {
                    Progress::Reserved(_) => "Authorize",
                    Progress::Ready(_) => "Transfer",
                    Progress::Receipt(_) => "Account",
                    Progress::Final(_) => "Done",
                };
                let blocked = node.is_some_and(|n| matches!(n.phase, Phase::Blocked(_)));
                return (if blocked { "Blocked" } else { "Pending" }, stage);
            }
            Status::Succeeded(Progress::Final(r)) if Some(r) == terminal => (),
            _ => return ("Failed", "Unavailable"),
        }
    }
    match terminal {
        Some(_) if p.failed => ("Declined", "Done"),
        Some(_) => ("Confirmed", "Done"),
        None => ("Failed", "Unavailable"),
    }
}

#[cdk_rsx::query]
fn payment_status(id: u64) -> Option<PaymentStatus> {
    root::read(|app| {
        let Some(entry) = app.funds().by_execution(id)? else {
            return Ok(None);
        };
        let p = entry.payment;
        let (status, stage) = describe(&p, app.payments().snapshot(id)?.as_ref());
        Ok(Some(PaymentStatus {
            id,
            operation_id: p.id,
            status: status.into(),
            stage: stage.into(),
            block: p.block,
        }))
    })
}

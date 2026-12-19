//! Only locally submitted ledger evidence can schedule a settlement.
//! The shared scheduler drives Takt and Rechain. No Reactor peer routes exist.
use crate::{
    root,
    state::Data,
    workflows::settlement::{
        Operations, generated,
        memory::current::{Evidence, Progress},
        operations::post_refused,
    },
};
use cdk_rsx::{Principal, api};
use cdk_rsx_reactor::{
    Acknowledgement, Error, Exchange, Priority, Result,
    ic::{Host, PhysicalDisposition},
    wire::BatchRef,
};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Failure, Status};

pub(crate) struct LocalHost;

impl Host for LocalHost {
    fn receive(
        &self,
        _: &Scope<'_>,
        _: Principal,
        _: BatchRef<'_>,
        _: u64,
    ) -> Result<Acknowledgement> {
        Err(Error::InvalidInput("the exchange has no peer routes"))
    }

    fn process(&self, _: &Scope<'_>, _: Priority, _: u64) -> Result<bool> {
        Ok(false)
    }

    fn fanout(&self, _: &Scope<'_>, _: u64) -> Result<bool> {
        Ok(false)
    }

    fn prepare(&self, _: &Scope<'_>, _: Priority, _: u64) -> Result<Option<Exchange>> {
        Ok(None)
    }

    fn finish(
        &self,
        _: &Scope<'_>,
        _: &mut Exchange,
        _: Option<Acknowledgement>,
        _: PhysicalDisposition,
        _: u64,
    ) -> Result<()> {
        Err(Error::Corrupt("unexpected Reactor peer exchange"))
    }
}

#[cdk_rsx::update(raw, max_arg_bytes = cdk_rsx_reactor::wire::MAX_TURN_WIRE_BYTES, guard = reactor_self)]
fn reactor_turn(bytes: Vec<u8>) -> Vec<u8> {
    cdk_rsx_reactor::ic::turn_wire(&bytes)
}

fn reactor_self() -> std::result::Result<(), String> {
    if cdk_rsx::api::msg_caller() == cdk_rsx::api::canister_self() {
        Ok(())
    } else {
        Err("Reactor continuation is private".into())
    }
}

pub(crate) fn inspect<T>(f: impl FnOnce(&Data) -> T) -> T {
    root::read(|app| app.venue().inspect(f))
}

pub(crate) fn submit(action: &crate::Action) -> u8 {
    if matches!(action.op, 5 | 7 | 20 | 21) && queued(action.who, action.key).is_some() {
        // A contradictory first refusal must never unwind authenticated
        // payment evidence. Keep the deficit alarm on a current payout.
        // The reducer checks the original attempt and status again.
        if action.op == 7
            && action.price == 1
            && action.side == 1
            && inspect(|d| {
                d.transfer(action.who, action.key)
                    .is_some_and(|i| d.transfers[i].kind == 2)
            })
        {
            let alarm = crate::Action { op: 8, ..*action };
            let result = root::with(|app| app.venue().execute(app.history(), &alarm, alarm.when));
            if !matches!(result, 0 | crate::engine::REPLAY) {
                return result;
            }
        }
        // execute_transfer interprets a successful op 7 as a final refusal.
        return 9;
    }
    root::with(|app| app.venue().execute(app.history(), action, action.when))
}

/// Called only after the parent has authenticated the ledger evidence.
/// Success acknowledges admission. The caller must poll transfer_status
/// for the committed result. Block zero is a valid ledger index.
pub(crate) fn settle(who: Principal, key: u64, block: u64) -> u8 {
    if !crate::engine::personal(who) {
        return 1;
    }
    if key == 0 {
        return 5;
    }
    #[cfg(target_family = "wasm")]
    let now = api::time();
    #[cfg(not(target_family = "wasm"))]
    let now = 0;
    enqueue(Evidence { who, key, block }, now)
}

pub(crate) enum Posting {
    Running,
    DefinitionChanged,
    Refused,
}

// A retained failed post can outlive the last running execution. Inspect
// both pages (at most 128 pending and 128 results). Results can expire.
// The durable transfer and ledger history remain the authority for recovery.
pub(crate) fn queued(who: Principal, key: u64) -> Option<(u64, Posting)> {
    root::read(|app| {
        let settlements = app.settlements();
        let unresolved = || {
            app.venue().inspect(|d| {
                d.transfer(who, key)
                    .is_some_and(|i| matches!(d.transfers[i].status, 2 | 3))
            })
        };
        if settlements.pending()? == 0 && !unresolved()? {
            // Fresh sends and completed receipts cannot have an unresolved
            // posting. Avoid paging retained results on that common path.
            return Ok(None);
        }
        let mut cursor = None;
        let mut refused = None;
        loop {
            let page = settlements.execution_page(cursor, 128)?;
            for saved in page.entries {
                let Progress::Evidence(previous) = saved.input;
                if (previous.who, previous.key) != (who, key) {
                    continue;
                }
                match saved.status {
                    Status::Running => return Ok(Some((previous.block, Posting::Running))),
                    Status::DefinitionChanged => {
                        return Ok(Some((previous.block, Posting::DefinitionChanged)));
                    }
                    Status::Failed(Failure::App(code)) if post_refused(code) => {
                        refused = Some((previous.block, Posting::Refused));
                    }
                    _ => {}
                }
            }
            let Some(next) = page.next_from else { break };
            cursor = Some(next);
        }
        if refused.is_some() && unresolved()? {
            return Ok(refused);
        }
        Ok(None)
    })
}

fn enqueue(evidence: Evidence, now: u64) -> u8 {
    if let Some((block, state)) = queued(evidence.who, evidence.key) {
        if block != evidence.block {
            return 15;
        }
        match state {
            Posting::Running => return 0,
            Posting::DefinitionChanged => return 16,
            // An authenticated retry can start one new local post. It must
            // pass the same owner preflight and cannot send a peer payment.
            Posting::Refused => {}
        }
    }
    root::with(|app| {
        // Reject stale or conflicting evidence before taking a queue slot.
        // This is a read-only preflight. The handler decides again when it runs.
        let action = evidence.action(now);
        if let Some(code) = app.venue().inspect(|d| {
            app.venue()
                .retired_check(d, &action)
                .and_then(|_| crate::engine::decide(d, &action).map(drop))
                .err()
        })? {
            return Ok(if code == crate::engine::REPLAY {
                0
            } else {
                code
            });
        }
        let settlements = app.settlements();
        let workflow = generated::Workflow::new(Operations {
            venue: app.venue(),
            history: app.history(),
        });
        // Always yield. The ledger reply and local posting have distinct
        // commit boundaries and must survive an intervening user message.
        Ok(
            match settlements.send(&workflow, Progress::Evidence(evidence), now, 0)? {
                Ok(_) => 0,
                Err(_) => 7,
            },
        )
    })
}

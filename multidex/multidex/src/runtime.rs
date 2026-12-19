//! Drive certification maintenance with Reactor's timers on the shared scheduler.
use crate::{
    root,
    venue::memory::current::Data,
    workflows::grant::{
        Operations, generated,
        memory::current::{Claim, Progress},
    },
};
use cdk_rsx::{Principal, api};
use cdk_rsx_reactor::{
    Acknowledgement, Error, Exchange, Priority, Result,
    ic::{Host, PhysicalDisposition},
    wire::BatchRef,
};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Phase, Status};

pub(crate) struct LocalHost;

impl Host for LocalHost {
    fn receive(
        &self,
        _: &Scope<'_>,
        _: Principal,
        _: BatchRef<'_>,
        _: u64,
    ) -> Result<Acknowledgement> {
        Err(Error::InvalidInput(
            "the local trading service has no peer routes",
        ))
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
        Err(Error::Corrupt(
            "unexpected peer exchange in the local trading service",
        ))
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
    root::with(|app| app.venue().execute(app.history(), action, action.now))
}

fn player() -> Option<Principal> {
    let caller = api::msg_caller();
    (caller != Principal::anonymous() && !api::is_controller(&caller)).then_some(caller)
}

/// Return a nonzero handle, or zero when no new claim can be admitted.
/// Funding and the one-time entitlement are both part of the recorded projection.
#[cdk_rsx::update]
fn claim_open() -> u64 {
    let Some(player) = player() else {
        return 0;
    };
    root::with(|app| {
        if app
            .venue()
            .inspect(|data| crate::engine::funded(data, player))?
        {
            return Ok(0);
        }
        let grants = app.grants();
        if grants.pending()? > 0 {
            // At most 64 results and 64 active executions are retained.
            for saved in grants.execution_page(None, 128)?.entries {
                let Progress::Claim(claim) = saved.input;
                if claim.player == player
                    && matches!(saved.status, Status::Running | Status::DefinitionChanged)
                {
                    return Ok(saved.id + 1);
                }
            }
        }
        let workflow = generated::Workflow::new(Operations {
            venue: app.venue(),
            history: app.history(),
        });
        let input = Progress::Claim(Claim { player });
        // Takt checks the successor before admitting the execution, so this
        // offset is representable even when the first execution has ID zero.
        Ok(match grants.send(&workflow, input, api::time(), 2)? {
            Ok(id) => id + 1,
            Err(_) => 0,
        })
    })
}

/// 0 unavailable, 1 running, 2 granted, 3 blocked, 4 rejected.
#[cdk_rsx::query]
fn claim_status(handle: u64) -> u8 {
    let Some(id) = handle.checked_sub(1) else {
        return 0;
    };
    let Some(player) = player() else {
        return 0;
    };
    root::read(|app| {
        let Some(saved) = app.grants().status(id, api::time())? else {
            return Ok(0);
        };
        let Progress::Claim(claim) = saved.input;
        if claim.player != player {
            return Ok(0);
        }
        Ok(match saved.status {
            // Confirm the retained entitlement before reporting a usable wallet.
            Status::Succeeded(Progress::Claim(receipt))
                if receipt == claim
                    && app
                        .venue()
                        .inspect(|data| crate::engine::granted(data, player))? =>
            {
                2
            }
            Status::Failed(_) => 4,
            Status::Succeeded(_) | Status::DefinitionChanged => 3,
            Status::Running
                if saved
                    .nodes
                    .iter()
                    .any(|node| matches!(node.phase, Phase::Blocked(_))) =>
            {
                3
            }
            Status::Running => 1,
        })
    })
}

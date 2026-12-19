use super::{Activity, FILL, batch::FILLS};
use crate::root;
use cdk_rsx::{Principal, api};
use cdk_rsx_reactor::{
    Acknowledgement, Decision, Exchange, Priority, Reactor, Result,
    ic::{self, PhysicalDisposition},
    wire::{self, BatchRef},
};
use cdk_rsx_store::Scope;
use std::rc::Rc;

#[cfg(test)]
mod tests;

pub(crate) struct Host {
    activity: Rc<Activity>,
    reactor: Rc<Reactor>,
}

impl Host {
    pub(crate) fn new(activity: Rc<Activity>, reactor: Rc<Reactor>) -> Self {
        Self { activity, reactor }
    }
}

impl ic::Host for Host {
    fn receive(
        &self,
        scope: &Scope<'_>,
        sender: Principal,
        batch: BatchRef<'_>,
        now: u64,
    ) -> Result<Acknowledgement> {
        self.reactor.view(scope).receive(sender, batch, now, || {
            #[cfg(target_family = "wasm")]
            return api::performance_counter(0);
            #[cfg(not(target_family = "wasm"))]
            0
        })
    }

    fn process(&self, scope: &Scope<'_>, priority: Priority, now: u64) -> Result<bool> {
        let activity = self.activity.view(scope);
        let reactor = self.reactor.view(scope);
        let advanced = reactor.process_one(priority, now, |context, route, bytes| {
            if route == FILLS.route {
                return FILLS.dispatch(context, bytes, |context, batch| {
                    Ok(activity.memory.write()?.accept_batch(context, batch))
                });
            }
            if route != FILL.route {
                return Ok(Decision::Blocked);
            }
            FILL.dispatch(context, bytes, |context, notice| {
                Ok(activity.memory.write()?.accept(context, notice))
            })
        })?;
        if advanced && priority == Priority::Control {
            activity.claim(reactor)?;
        }
        Ok(advanced)
    }

    fn fanout(&self, scope: &Scope<'_>, now: u64) -> Result<bool> {
        self.reactor.view(scope).fanout_one(now)
    }

    fn prepare(&self, scope: &Scope<'_>, priority: Priority, now: u64) -> Result<Option<Exchange>> {
        self.reactor.view(scope).prepare_exchange(priority, now)
    }

    fn finish(
        &self,
        scope: &Scope<'_>,
        exchange: &mut Exchange,
        ack: Option<Acknowledgement>,
        _: PhysicalDisposition,
        now: u64,
    ) -> Result<()> {
        // ACKs retire transport frames only. Confirmation runs in process().
        self.reactor.view(scope).finish_exchange(exchange, ack, now)
    }
}

fn peer() -> std::result::Result<(), String> {
    let caller = api::msg_caller();
    if root::read(|app| app.reactor().authorized(caller)) {
        Ok(())
    } else {
        Err("Only the configured activity peer can send frames".into())
    }
}

#[cdk_rsx::update(raw, max_arg_bytes = wire::MAX_WIRE_BYTES, guard = peer)]
fn reactor_receive(bytes: Vec<u8>) -> Vec<u8> {
    ic::receive_wire(api::msg_caller(), &bytes)
}

fn reactor_self() -> std::result::Result<(), String> {
    if api::msg_caller() == api::canister_self() {
        Ok(())
    } else {
        Err("Reactor continuation is private".into())
    }
}

#[cdk_rsx::update(raw, max_arg_bytes = wire::MAX_TURN_WIRE_BYTES, guard = reactor_self)]
fn reactor_turn(bytes: Vec<u8>) -> Vec<u8> {
    ic::turn_wire(&bytes)
}

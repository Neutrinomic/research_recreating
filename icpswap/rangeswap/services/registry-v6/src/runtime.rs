//! Drive certification maintenance with Reactor's timers on the shared scheduler.
use cdk_rsx::Principal;
use cdk_rsx_reactor::{
    Acknowledgement, Error, Exchange, Priority, Result,
    ic::{Host, PhysicalDisposition},
    wire::BatchRef,
};
use cdk_rsx_store::Scope;

pub(crate) struct LocalHistory;

impl Host for LocalHistory {
    fn receive(
        &self,
        _: &Scope<'_>,
        _: Principal,
        _: BatchRef<'_>,
        _: u64,
    ) -> Result<Acknowledgement> {
        Err(Error::InvalidInput("the pool registry has no peer routes"))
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
            "unexpected peer exchange in the pool registry",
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

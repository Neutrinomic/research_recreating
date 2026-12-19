//! Assigned once at installation. No runtime configuration mutations.
pub mod memory;

use crate::{rows, types::Network};
use cdk_rsx_store::{Access, Detached, Scope};
use memory::current as Mem;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Settings;

pub(crate) fn create<'s>(
    scope: &Scope<'s>,
    config: Network,
) -> cdk_rsx_store::Result<Detached<'s, Mem::Memory>> {
    scope.create(
        &Mem::KEY,
        Mem::Data {
            launch: rows::pack(&config.config),
            index: rows::pack(&config.index),
        },
    )
}

/// KEEP never derives a service identity from new installer arguments.
pub(crate) fn convert<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: Detached<'s, memory::v1::Memory>,
) -> cdk_rsx_store::Result<Detached<'s, Mem::Memory>> {
    up.convert(
        old,
        &memory::v1::KEY,
        &Mem::KEY,
        |_, data| {
            Ok(Mem::Data {
                launch: data.launch,
                index: rows::pack(&None::<cdk_rsx::Principal>),
            })
        },
        |_, (), ()| Ok(()),
    )
}

impl<A: Access> View<'_, A> {
    pub(crate) fn config(&self) -> cdk_rsx_reactor::Result<Network> {
        let d = self.memory.read()?;
        Ok(Network {
            config: rows::unpack(&d.launch),
            index: rows::unpack(&d.index),
        })
    }
}

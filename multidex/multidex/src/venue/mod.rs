//! Single economic projection. The owner exposes no unrecorded write path.
pub mod memory;

use crate::{Action, engine, history::VenueLog};
use cdk_rsx_reactor::Result;
use cdk_rsx_rechain::{DispatchError, reducer::recorded};
use cdk_rsx_store::{Access, Detached, Scope, reducer::pure};
use memory::current as Mem;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Venue;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> cdk_rsx_store::Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Mem::Data::default())
}

impl<A: Access> View<'_, A> {
    pub(crate) fn inspect<T>(&self, f: impl FnOnce(&Mem::Data) -> T) -> Result<T> {
        let data = self.memory.read()?;
        Ok(f(&data))
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn execute(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        action: &Action,
        now: u64,
    ) -> Result<u8> {
        let owner = pure(self.memory, engine::decide, |state, next| *state = *next);
        let tree = recorded::<VenueLog, _>(owner);
        // Rechain only applies the plan after accepting the complete record.
        // A storage fault propagates through the root and rolls back this turn.
        Ok(
            match history.dispatch::<VenueLog, _>(action, &tree, now, |_, _| Ok(()))? {
                Ok(_) => 0,
                Err(DispatchError::App(code)) => code,
                Err(DispatchError::Rechain(_)) => 251,
            },
        )
    }
}

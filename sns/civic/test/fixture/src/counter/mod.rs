pub mod memory;
use cdk_rsx_store::{Access, Detached, Result, Scope};
use memory::current as Mem;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Counter;

pub(crate) fn create<'s>(scope: &Scope<'s>, count: u32) -> Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Mem::Data { count })
}

impl<A: Access> View<'_, A> {
    pub(crate) fn count(&self) -> Result<u32> {
        Ok(self.memory.read()?.count)
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn increment(&self, by: u32) -> Result<bool> {
        if by == 0 {
            return Ok(false);
        }
        let Some(count) = self.count()?.checked_add(by) else {
            return Ok(false);
        };
        self.memory.write()?.count = count;
        Ok(true)
    }
}

pub mod memory;
pub mod operations;
pub mod rules;

use crate::workflows::Services;
use cdk_rsx_store::Scope;
use memory::current as Mem;
pub use operations::Operations;

cdk_rsx_takt::workflow!("upgrade");

pub(crate) struct Factory(pub(crate) Services);

impl cdk_rsx_takt::DefinitionFactory for Factory {
    type Data = Mem::Progress;
    type Error = Mem::Error;
    type View<'a, 's>
        = generated::Workflow<Operations<'a, 's>>
    where
        Self: 'a,
        's: 'a;

    fn view<'a, 's>(&'a self, scope: &'a Scope<'s>) -> Self::View<'a, 's> {
        generated::Workflow::new(Operations::new(&self.0, scope))
    }
}

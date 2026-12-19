pub mod memory;
pub mod operations;

use cdk_rsx_store::Scope;
use memory::current as Mem;
pub use operations::Operations;
use std::rc::Rc;

cdk_rsx_takt::workflow!("settlement");

pub(crate) struct Factory {
    pub venue: Rc<crate::venue::Venue>,
    pub history: Rc<cdk_rsx_rechain::Runtime>,
}

impl cdk_rsx_takt::DefinitionFactory for Factory {
    type Data = Mem::Progress;
    type Error = Mem::Error;
    type View<'a, 's>
        = generated::Workflow<Operations<'a, 's>>
    where
        Self: 'a,
        's: 'a;

    fn view<'a, 's>(&'a self, scope: &'a Scope<'s>) -> Self::View<'a, 's> {
        generated::Workflow::new(Operations {
            venue: self.venue.view(scope),
            history: self.history.view(scope),
        })
    }
}

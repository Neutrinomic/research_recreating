//! Workflow factories share the root's owner bindings. Each turn borrows a
//! fresh Store scope, so a peer wait cannot retain a borrower or a write guard.
pub mod payment;
pub mod return_app;
pub mod settlement;
pub mod upgrade;

use crate::{audit, council, funds, grants, settings, swap, upgrades};
use cdk_rsx_store::Scope;
use std::rc::Rc;

#[derive(Clone)]
pub(crate) struct Services {
    pub settings: Rc<settings::Settings>,
    pub council: Rc<council::Council>,
    pub swap: Rc<swap::Swap>,
    pub funds: Rc<funds::Funds>,
    pub grants: Rc<grants::Grants>,
    pub upgrades: Rc<upgrades::Upgrades>,
    pub reserve: Rc<audit::Reserve>,
    pub history: Rc<cdk_rsx_rechain::Runtime>,
}

impl Services {
    pub(crate) fn audit<'a, 's>(&'a self, scope: &'a Scope<'s>) -> audit::Log<'a, 's> {
        audit::Log {
            swap: self.swap.view(scope),
            history: self.history.view(scope),
            reserve: self.reserve.view(scope),
        }
    }
}

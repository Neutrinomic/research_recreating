pub mod memory;
pub mod operations;
pub mod rules {
    use cdk_rsx_takt::{Evidence, ParticipantContract, Safety};
    pub const PAYOUT: ParticipantContract = ParticipantContract {
        id: "rangeswap.payment.ledger.v1",
        safety: Safety::Reconcile,
        evidence: Evidence::Reconcile,
    };
}
use cdk_rsx_store::Scope;
use operations::Operations;
cdk_rsx_takt::workflow!("payment");

pub(crate) struct Factory(pub std::rc::Rc<super::Services>);
impl cdk_rsx_takt::DefinitionFactory for Factory {
    type Data = memory::current::Progress;
    type Error = u32;
    type View<'a, 's>
        = generated::Workflow<Operations<'a, 's>>
    where
        Self: 'a,
        's: 'a;
    fn view<'a, 's>(&'a self, scope: &'a Scope<'s>) -> Self::View<'a, 's> {
        generated::Workflow::new(Operations(&self.0, scope))
    }
}

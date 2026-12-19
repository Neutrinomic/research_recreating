use super::generated::Bindings;
use crate::workflows::{Receipt, Services, Ticket};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Known, Reply};

pub struct Operations<'a, 's>(pub(crate) &'a Services, pub(crate) &'a Scope<'s>);

impl Bindings for Operations<'_, '_> {
    fn prepare(&self, ctx: &Context, input: &Ticket) -> Known<Ticket, u32> {
        self.0.validate(self.1, ctx, *input);
        Known::Ok(*input)
    }
    fn transfer(
        &self,
        ctx: Context,
        ticket: Ticket,
    ) -> impl std::future::Future<Output = Reply<Receipt, u32>> + 'static {
        let transfer = self
            .0
            .prepare(self.1, &ctx, ticket)
            .expect("record ledger request");
        crate::workflows::issue(ticket, transfer)
    }
    fn resolve(&self, ctx: &Context, input: &Receipt) -> Known<Ticket, u32> {
        self.0
            .finish(self.1, ctx, *input)
            .expect("apply ledger result");
        Known::Ok(input.ticket)
    }
}

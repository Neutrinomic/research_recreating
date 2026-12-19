use super::{
    generated::Bindings,
    memory::current::{Claim, Error},
};
use crate::{Action, engine, venue};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Known};

pub struct Operations<'a, 's> {
    pub(crate) venue: venue::View<'a, Scope<'s>>,
    pub(crate) history: cdk_rsx_rechain::View<'a, Scope<'s>>,
}

impl Bindings for Operations<'_, '_> {
    fn post(&self, context: &Context, input: &Claim) -> Known<Claim, Error> {
        self.credit(context.now, *input)
            .expect("grant storage failure")
    }
}

impl Operations<'_, '_> {
    fn credit(&self, now: u64, claim: Claim) -> cdk_rsx_takt::Result<Known<Claim, Error>> {
        // A continuation runs under the scheduler. Use the principal saved at
        // admission. A pending deposit can occupy a seat without a grant.
        if self
            .venue
            .inspect(|data| engine::granted(data, claim.player))?
        {
            return Ok(Known::Ok(claim));
        }
        let grant = Action {
            now,
            ..Action::grant(claim.player)
        };
        let code = self.venue.execute(self.history, &grant, now)?;
        Ok(if code == 0 {
            Known::Ok(claim)
        } else {
            Known::Err(u32::from(code))
        })
    }
}

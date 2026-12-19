use super::{
    generated::Bindings,
    memory::current::{Error, Evidence},
};
use crate::{Action, venue};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Known};

pub struct Operations<'a, 's> {
    pub(crate) venue: venue::View<'a, Scope<'s>>,
    pub(crate) history: cdk_rsx_rechain::View<'a, Scope<'s>>,
}

impl Evidence {
    pub(crate) fn action(self, now: u64) -> Action {
        Action {
            index: self.block,
            when: now,
            ..Action::new(self.who, 6, self.key)
        }
    }
}

// Capacity and Rechain refusals occur before the posting commits. A typed
// failure lets Takt finish instead of trapping the same Local task forever.
// The runtime fences these retained results until an authenticated retry.
pub(crate) fn post_refused(code: Error) -> bool {
    matches!(code, 7 | 251)
}

impl Bindings for Operations<'_, '_> {
    fn post(&self, context: &Context, input: &Evidence) -> Known<Evidence, Error> {
        // The timer is the immediate caller. The durable operation binds
        // the original owner, key and authenticated ledger block instead.
        let action = input.action(context.now);
        match self
            .venue
            .execute(self.history, &action, context.now)
            // Outer Store errors still require IC rollback of the whole turn.
            .expect("settlement storage failure")
        {
            0 | crate::engine::REPLAY => Known::Ok(*input),
            code => Known::Err(u32::from(code)),
        }
    }
}

use super::{
    generated::{self, Bindings},
    memory::current::{Error, Receipt},
    rules,
};
use crate::{
    funds::{Entry, Flow, Route as Key},
    ledger::{self, Outcome},
    workflows::Services,
};
use cdk_rsx::api;
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Definition, Known, Reply};

#[derive(Clone, Copy)]
pub struct Operations<'a, 's> {
    services: &'a Services,
    scope: &'a Scope<'s>,
}

impl<'a, 's> Operations<'a, 's> {
    pub(crate) fn new(services: &'a Services, scope: &'a Scope<'s>) -> Self {
        Self { services, scope }
    }

    fn held(&self, execution: u64, operation: u64) -> Entry {
        let entry = self
            .services
            .funds
            .view(self.scope)
            .get(operation)
            .expect("payment journal")
            .expect("reserved payment");
        assert_eq!(entry.flow, Flow::Payment(execution));
        assert_eq!(entry.payment.id, operation);
        assert_eq!(entry.payment.sender, api::canister_self());
        entry
    }

    // A journal entry alone never authorizes a debit. The business owner
    // must independently recognize its outstanding obligation.
    pub(super) fn authorized(&self, entry: &Entry) -> cdk_rsx_reactor::Result<bool> {
        let (services, scope) = (self.services, self.scope);
        let cfg = services.settings.view(scope).config()?;
        if !entry.valid_route(&cfg)
            || !ledger::encode(&entry.payment).is_ok_and(|bytes| bytes == entry.bytes)
        {
            return Ok(false);
        }
        match entry.key {
            Key::Grant(_) => services.grants.view(scope).authorizes(entry),
            Key::Disburse(..)
            | Key::Fees(..)
            | Key::Extra(..)
            | Key::ChildFees(..)
            | Key::ChildPay(..)
            | Key::ChildExtra(..)
            | Key::PrimaryPay(..) => services.council.view(scope).authorizes_exit(entry),
            Key::Split(..) => services.council.view(scope).authorizes_split(entry),
            Key::Maturity(..) => {
                let council = services.council.view(scope);
                if !council.select(|d| crate::council::parameters(d).enabled())? {
                    return Ok(false);
                }
                council.authorizes_maturity(entry)
            }
            Key::Refund(..) | Key::Residue => {
                services.swap.view(scope).authorizes_payment(entry, &cfg)
            }
            Key::Fund(_) | Key::Sweep(_) => Ok(false),
        }
    }
}

impl Bindings for Operations<'_, '_> {
    fn authorize(&self, context: &Context, operation: &u64) -> Known<u64, Error> {
        // The authorized domain and the funds owner reserved together at
        // admission. The journal binds the beneficiary and all ledger terms.
        let entry = self.held(context.key.execution, *operation);
        if !self.authorized(&entry).expect("domain reservation") {
            return Known::Err(1);
        }
        Known::Ok(*operation)
    }

    fn transfer(
        &self,
        context: Context,
        operation: u64,
    ) -> impl Future<Output = Reply<Receipt, Error>> + 'static {
        let entry = self.held(context.key.execution, operation);
        let authorized = self.authorized(&entry).expect("domain reservation");
        // Takt's logical timeout is distinct from the transport call timeout.
        let node = generated::nodes::Transfer::<Self>();
        let policy = generated::Workflow::new(*self).policy(node.id());
        let timeout = context
            .now
            .saturating_add(policy.timeout_millis.saturating_mul(1_000_000));
        async move {
            let p = &entry.payment;
            if let Some(receipt) = Receipt::recorded(p) {
                return Reply::Ok(receipt);
            }
            if !authorized || context.attempt != 1 || p.attempts != 1 || api::time() >= timeout {
                return Reply::Unknown;
            }
            // A queued grant can outlive its execution window. A refusal here
            // is conclusive since this first request has never left Civic.
            let result = if rules::may_send(&entry, api::time()) {
                ledger::transfer(p.ledger, entry.bytes).await
            } else {
                Outcome::Declined
            };
            rules::classify(p, result, api::time() < timeout)
        }
    }

    fn account(&self, context: &Context, receipt: &Receipt) -> Known<Receipt, Error> {
        let (services, scope) = (self.services, self.scope);
        let flow = Flow::Payment(context.key.execution);
        let entry = services
            .funds
            .view(scope)
            .finish(
                services.audit(scope),
                receipt.operation,
                flow,
                receipt.block(),
            )
            .expect("payment journal")
            .expect("matching payment evidence");
        let (key, p) = (&entry.key, &entry.payment);
        assert_eq!(Receipt::recorded(p), Some(*receipt));
        let at = context.now / 1_000_000_000;
        let settled = match key {
            Key::Grant(_) => crate::grants::settle(services, scope, key, p, at),
            Key::Disburse(..)
            | Key::Fees(..)
            | Key::Extra(..)
            | Key::ChildFees(..)
            | Key::ChildPay(..)
            | Key::ChildExtra(..)
            | Key::PrimaryPay(..) => {
                services
                    .council
                    .view(scope)
                    .settle_payment(services.audit(scope), key, p, at)
            }
            Key::Split(..) => {
                services
                    .council
                    .view(scope)
                    .settle_split(services.audit(scope), key, p, at)
            }
            Key::Maturity(..) => {
                services
                    .council
                    .view(scope)
                    .settle_maturity(services.audit(scope), key, p, at)
            }
            Key::Refund(..) | Key::Residue => {
                services
                    .swap
                    .view(scope)
                    .settle_payment(services.audit(scope), key, p, at)
            }
            Key::Fund(_) | Key::Sweep(_) => unreachable!("buyer settlement has its own workflow"),
        };
        // A refusal after a write must roll back this entire IC turn, including
        // the journal and its Rechain record. Never acknowledge half a payment.
        settled
            .expect("payment accounting")
            .expect("matching domain reservation");
        Known::Ok(*receipt)
    }
}

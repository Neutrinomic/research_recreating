use super::{generated::Bindings, memory::current::*};
use crate::{
    funds::{Entry, Flow, Intent, REPLAY_WINDOW_NS, Route as Key},
    ledger::{self, Outcome},
    swap::{self, Command},
    types::Network,
    workflows::Services,
};
use cdk_rsx::{Principal, api};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Known, Reply};

pub struct Operations<'a, 's> {
    services: &'a Services,
    scope: &'a Scope<'s>,
}

impl<'a, 's> Operations<'a, 's> {
    pub(crate) fn new(services: &'a Services, scope: &'a Scope<'s>) -> Self {
        Self { services, scope }
    }

    fn config(&self) -> Network {
        self.services
            .settings
            .view(self.scope)
            .config()
            .expect("launch settings")
    }

    fn reserve(&self, context: &Context, cfg: &Network, intent: Intent) -> Entry {
        self.services
            .funds
            .view(self.scope)
            .reserve(
                self.services.audit(self.scope),
                cfg,
                intent,
                Flow::Settlement(context.key.execution),
                context.now,
            )
            .expect("settlement hold storage")
            .expect("admitted settlement has capacity and immutable terms")
    }

    fn hold(&self, execution: u64, key: Key, operation: u64) -> Entry {
        let entry = self
            .services
            .funds
            .view(self.scope)
            .get(operation)
            .expect("settlement hold storage")
            .expect("held settlement payment");
        assert!(
            owns(&entry, execution, key, operation),
            "wrong settlement hold"
        );
        entry
    }

    // Both reducer commits are part of this single Takt local turn. A
    // post-write inconsistency must trap so neither owner advances alone.
    fn finish_hold(&self, execution: u64, key: Key, operation: u64, block: u64, action: Command) {
        let entry = self.hold(execution, key, operation);
        self.services
            .funds
            .view(self.scope)
            .finish(
                self.services.audit(self.scope),
                operation,
                entry.flow,
                Some(block),
            )
            .expect("settlement receipt storage")
            .expect("matching settlement receipt");
        self.record(action);
    }

    fn record(&self, action: Command) {
        self.services
            .swap
            .view(self.scope)
            .dispatch(self.services.audit(self.scope), &action)
            .expect("settlement buyer storage")
            .expect("matching admitted buyer");
    }
}

pub(super) fn owns(entry: &Entry, execution: u64, key: Key, operation: u64) -> bool {
    entry.flow == Flow::Settlement(execution)
        && entry.key == key
        && entry.payment.id == operation
        && !entry.payment.failed
}

pub(super) fn funding_intent(
    cfg: &Network,
    owner: Principal,
    accepted: u64,
    raised: u64,
) -> Intent {
    Intent {
        key: Key::Fund(owner),
        ledger: cfg.token,
        from: Vec::new(),
        to: cfg.governance,
        sub: ledger::staking(owner),
        gross: swap::allocation(cfg.pool, accepted, raised),
        fee: cfg.token_fee,
        deadline: u64::MAX,
    }
}

// A prior verified receipt always wins, including after the replay window.
// A decline does not release an irreversible sale allocation or bid.
pub(super) async fn pay(entry: Entry) -> Option<u64> {
    let payment = entry.payment;
    if payment.failed || payment.sender != api::canister_self() {
        return None;
    }
    if let Some(block) = payment.block {
        return Some(block);
    }
    let now = api::time();
    if now / 1_000_000_000 >= entry.deadline || !within_window(payment.created_at_time, now) {
        return None;
    }
    match ledger::transfer(payment.ledger, entry.bytes).await {
        Outcome::Paid(block) => Some(block),
        Outcome::Declined | Outcome::Unknown => None,
    }
}

fn within_window(created_at: u64, now: u64) -> bool {
    now.checked_sub(created_at)
        .is_some_and(|age| age < REPLAY_WINDOW_NS)
}

impl Bindings for Operations<'_, '_> {
    fn allocate(&self, context: &Context, input: &Bid) -> Known<Allocation, Error> {
        let cfg = self.config();
        let owner = input.owner;
        let swap = self.services.swap.view(self.scope);
        let sale = swap.sale().expect("committed sale");
        let buyer = swap.buyer(owner).expect("admitted buyer");
        assert_eq!(sale.phase, "Committed");
        assert_eq!(buyer.execution, Some(context.key.execution));
        assert!(buyer.accepted > 0 && !buyer.swept);
        let intent = funding_intent(&cfg, owner, buyer.accepted, sale.raised);
        let entry = self
            .services
            .funds
            .view(self.scope)
            .lookup(intent.key)
            .expect("settlement hold storage")
            .expect("hold created at admission");
        assert_eq!(entry.flow, Flow::Settlement(context.key.execution));
        assert!(entry.matches(&intent));
        Known::Ok(Allocation {
            owner,
            operation: entry.payment.id,
            stake: entry.payment.net().expect("positive net allocation"),
        })
    }

    fn fund(
        &self,
        context: Context,
        allocation: Allocation,
    ) -> impl Future<Output = Reply<Funded, Error>> + 'static {
        let entry = self.hold(
            context.key.execution,
            Key::Fund(allocation.owner),
            allocation.operation,
        );
        async move {
            match pay(entry).await {
                Some(block) => Reply::Ok(Funded { allocation, block }),
                None => Reply::Unknown,
            }
        }
    }

    fn record_funding(&self, context: &Context, input: &Funded) -> Known<Stake, Error> {
        let execution = context.key.execution;
        let Allocation {
            owner,
            operation,
            stake,
        } = input.allocation;
        self.finish_hold(
            execution,
            Key::Fund(owner),
            operation,
            input.block,
            Command::Funded {
                owner,
                execution,
                operation,
                stake,
            },
        );
        Known::Ok(Stake { owner, stake })
    }

    fn register(
        &self,
        _: Context,
        input: Stake,
    ) -> impl Future<Output = Reply<Registered, Error>> + 'static {
        let governance = self.config().governance;
        let buyers = self
            .services
            .swap
            .view(self.scope)
            .sale()
            .expect("committed sale")
            .buyers;
        async move {
            match crate::peer::<u64>(governance, "register_sale", (input.owner, input.stake)).await
            {
                Ok(neuron) if (1..=buyers).contains(&neuron) => Reply::Ok(Registered {
                    stake: input,
                    neuron,
                }),
                _ => Reply::Unknown,
            }
        }
    }

    fn authorize_sweep(&self, context: &Context, input: &Registered) -> Known<Sweep, Error> {
        let cfg = self.config();
        let execution = context.key.execution;
        let Stake { owner, stake } = input.stake;
        let neuron = input.neuron;
        let buyer = self
            .services
            .swap
            .view(self.scope)
            .buyer(owner)
            .expect("funded buyer");
        assert_eq!(buyer.execution, Some(execution));
        assert_eq!(buyer.stake, stake);
        assert!(stake > 0 && neuron > 0 && !buyer.swept);
        let funded = self.hold(
            execution,
            Key::Fund(owner),
            buyer.funding_operation.expect("funding operation"),
        );
        assert!(funded.payment.block.is_some());
        assert_eq!(funded.payment.net(), Ok(stake));
        let entry = self.reserve(
            context,
            &cfg,
            Intent {
                key: Key::Sweep(owner),
                ledger: cfg.icp,
                from: ledger::escrow(owner),
                to: cfg.governance,
                sub: Vec::new(),
                gross: buyer.accepted,
                fee: cfg.icp_fee,
                deadline: u64::MAX,
            },
        );
        self.record(Command::Registered {
            owner,
            execution,
            neuron,
        });
        Known::Ok(Sweep {
            owner,
            operation: entry.payment.id,
            neuron,
        })
    }

    fn collect(
        &self,
        context: Context,
        sweep: Sweep,
    ) -> impl Future<Output = Reply<Swept, Error>> + 'static {
        let entry = self.hold(
            context.key.execution,
            Key::Sweep(sweep.owner),
            sweep.operation,
        );
        async move {
            match pay(entry).await {
                Some(block) => Reply::Ok(Swept { sweep, block }),
                None => Reply::Unknown,
            }
        }
    }

    fn finish(&self, context: &Context, input: &Swept) -> Known<Settled, Error> {
        let execution = context.key.execution;
        let Sweep {
            owner,
            operation,
            neuron,
        } = input.sweep;
        self.finish_hold(
            execution,
            Key::Sweep(owner),
            operation,
            input.block,
            Command::Swept {
                owner,
                execution,
                operation,
            },
        );
        Known::Ok(Settled { neuron })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_window_excludes_clock_regression_and_expiry() {
        let start = 1_000_000;
        assert!(!within_window(start, start - 1));
        assert!(within_window(start, start));
        assert!(within_window(start, start + REPLAY_WINDOW_NS - 1));
        assert!(!within_window(start, start + REPLAY_WINDOW_NS));
    }
}

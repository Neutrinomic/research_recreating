//! Sale admission and settlement accounting. Only the Takt workflows issue debits.
use crate::{
    funds::{Entry, Flow, Intent, Route as Key},
    ledger::{self, Payment},
    root,
    types::{MAX_NEURONS, MIN_STAKE, Network},
    workflows::{payment, settlement},
};
use cdk_rsx::Principal;
use cdk_rsx_reactor as reactor;
use memory::current::{Book, Data, Phase, Record, Terms};

crate::owner!(swap, Swap, 2);

mod reducer;
mod tickets;

pub(crate) fn convert<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v1::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    up.convert(
        old,
        &memory::v1::KEY,
        &OwnerMemory::KEY,
        |_, prior| Ok(prior.into()),
        |_, (), ()| Ok(()),
    )
}
pub(crate) use reducer::Command;
use reducer::{apply, audit, decide};

#[cfg(test)]
mod tests;

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sale {
    pub phase: String,
    pub epoch: u64,
    pub buyers: u64,
    pub raised: u64,
    pub allocated: u64,
    pub settled: u64,
    pub residue_pending: u64,
    pub residue_operation: Option<u64>,
    pub residue_paid: bool,
    pub activating: bool,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Buyer {
    pub owner: Principal,
    pub accepted: u64,
    pub stake: u64,
    pub neuron: u64,
    pub swept: bool,
    pub execution: Option<u64>,
    pub funding_operation: Option<u64>,
    pub sweep_operation: Option<u64>,
    pub refund_generation: u64,
    pub refund_pending: u64,
    pub refund_operation: Option<u64>,
    pub last_refund: u64,
}

impl From<&Network> for Terms {
    fn from(c: &Network) -> Self {
        Self {
            opens: c.opens,
            closes: c.closes,
            min_bid: c.min_bid,
            max_bid: c.max_bid,
            min_raise: c.min_raise,
            cap: c.cap,
            min_buyers: c.min_buyers,
            pool: c.pool,
            icp_fee: c.icp_fee,
            token_fee: c.token_fee,
        }
    }
}

impl Book {
    fn snapshot(self) -> Sale {
        Sale {
            phase: format!("{:?}", self.phase),
            epoch: self.epoch,
            buyers: self.buyers,
            raised: self.raised,
            allocated: self.allocated,
            settled: self.settled,
            residue_pending: self.residue_pending,
            residue_operation: self.residue_operation.get(),
            residue_paid: self.residue_paid,
            activating: self.activating,
        }
    }
}

impl Record {
    fn snapshot(self, owner: Principal) -> Buyer {
        Buyer {
            owner,
            accepted: self.accepted,
            stake: self.stake,
            neuron: self.neuron,
            swept: self.sweep_operation.get().is_some(),
            execution: self.execution.get(),
            funding_operation: self.funding_operation.get(),
            sweep_operation: self.sweep_operation.get(),
            refund_generation: self.refund_generation,
            refund_pending: self.refund_pending,
            refund_operation: self.refund_operation.get(),
            last_refund: self.last_refund,
        }
    }
}

impl Data {
    fn account(&self, owner: Principal) -> Record {
        self.accounts.get(&owner).copied().unwrap_or_default()
    }

    // Reconstruct the entitlement from current swap state, independent
    // of the journal's request bytes. A recovered block is still valid
    // while this owner has not applied the terminal receipt.
    fn authorizes_payment(&self, entry: &Entry, cfg: &Network) -> bool {
        if entry.payment.sender != cfg.swap
            || entry.payment.failed
            || !matches!(entry.flow, Flow::Payment(_))
            || self.book.terms != Terms::from(cfg)
        {
            return false;
        }
        let expected = match entry.key {
            Key::Refund(owner, generation) => {
                let row = self.account(owner);
                if self.book.refundable(row).is_err()
                    || row.refund_generation != generation
                    || row.refund_pending <= cfg.icp_fee
                {
                    return false;
                }
                refund_intent(cfg, owner, generation, row.refund_pending)
            }
            Key::Residue => {
                let gross = self.book.residue_pending;
                if gross <= cfg.token_fee
                    || self.book.residue_paid
                    || self.book.residue() != Ok(gross)
                    || self
                        .book
                        .residue_operation
                        .get()
                        .is_some_and(|id| id >= entry.payment.id)
                {
                    return false;
                }
                residue_intent(cfg, gross)
            }
            _ => return false,
        };
        entry.matches(&expected)
    }

    fn page(&self, after: u64, limit: u32) -> Vec<Buyer> {
        let start = after.min(self.book.buyers) as usize;
        self.roll[start..]
            .iter()
            .take(limit.min(128) as usize)
            .map(|&owner| self.account(owner).snapshot(owner))
            .collect()
    }
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    pub(crate) fn sale(&self) -> reactor::Result<Sale> {
        self.select(|d| d.book.snapshot())
    }

    pub(crate) fn buyer(&self, owner: Principal) -> reactor::Result<Buyer> {
        self.select(|d| d.account(owner).snapshot(owner))
    }

    pub(crate) fn authorizes_payment(&self, entry: &Entry, cfg: &Network) -> reactor::Result<bool> {
        self.select(|d| d.authorizes_payment(entry, cfg))
    }

    pub(crate) fn execution(&self, id: u64) -> reactor::Result<Option<Principal>> {
        self.select(|d| d.executions.get(&id).copied())
    }
}

impl View<'_, cdk_rsx_store::Scope<'_>> {
    pub(crate) fn settle_payment(
        &self,
        log: crate::audit::Log<'_, '_>,
        key: &Key,
        payment: &Payment,
        _at: u64,
    ) -> reactor::Result<Result<(), String>> {
        if payment.failed == payment.block.is_some() {
            return Ok(Err("payment is not conclusive".into()));
        }
        let action = match *key {
            Key::Refund(owner, generation)
                if payment.to == owner && payment.from == ledger::escrow(owner) =>
            {
                Command::Refunded {
                    owner,
                    generation,
                    gross: payment.gross,
                    operation: payment.id,
                    paid: !payment.failed,
                }
            }
            Key::Residue if payment.from.is_empty() => Command::ResidueSettled {
                gross: payment.gross,
                operation: payment.id,
                paid: !payment.failed,
            },
            _ => return Ok(Err("unexpected swap payment".into())),
        };
        Ok(self.dispatch(log, &action)?.map(|_| ()))
    }
}

fn book() -> Book {
    root::read(|app| app.swap().select(|d| d.book))
}

fn record(action: Command) -> Result<(), String> {
    root::with(|app| app.swap().dispatch(app.audit(), &action)).map(|_| ())
}

#[cdk_rsx::query]
fn sale() -> Sale {
    crate::require_role(|c| c.swap);
    root::read(|app| app.swap().sale())
}

#[cdk_rsx::query]
fn buyer(owner: Principal) -> Buyer {
    crate::require_role(|c| c.swap);
    root::read(|app| app.swap().buyer(owner))
}

#[cdk_rsx::query]
fn buyers_page(after: u64, limit: u32) -> Vec<Buyer> {
    crate::require_role(|c| c.swap);
    root::read(|app| app.swap().select(|d| d.page(after, limit)))
}

#[cdk_rsx::query]
fn deposit_subaccount(owner: Principal) -> Vec<u8> {
    crate::require_role(|c| c.swap);
    ledger::escrow(owner)
}

// Replicated final outcome for the dedicated root. Pending, even after
// the deadline, cannot grant authority to release an app.
#[cdk_rsx::update]
fn swap_custody_aborted() -> Result<bool, String> {
    let c = crate::swap_role()?;
    if crate::caller() != c.root {
        return Err("only root may request the custody outcome".into());
    }
    match book().phase {
        Phase::Pending | Phase::Open => Err("sale outcome undecided".into()),
        Phase::Aborted => Ok(true),
        Phase::Committed | Phase::Live => Ok(false),
    }
}

#[cdk_rsx::update]
async fn open_sale() -> Result<(), String> {
    let c = crate::swap_role()?;
    let terms = Terms::from(&c);
    book().can_open(terms, crate::now())?;
    let rewards = crate::reward_parameters();
    let origins = crate::upgrades::custody::origins();
    // Replicated peer calls compare the complete immutable Wire DTO, even
    // fields outside Swap's local Terms. Missing replies leave Pending intact.
    for role in [c.governance, c.root] {
        let remote = cdk_rsx::call::Call::bounded_wait(role, "config")
            .with_args(&())
            .await
            .map_err(|_| "Civic configuration unavailable")?
            .wire::<crate::types::Config>()
            .map_err(|_| "invalid Civic configuration")?;
        if remote != c.config {
            return Err("inconsistent Civic configuration".into());
        }
        let index = cdk_rsx::call::Call::bounded_wait(role, "token_index")
            .with_args(&())
            .await
            .map_err(|_| "Civic index configuration unavailable")?
            .wire::<Option<Principal>>()
            .map_err(|_| "invalid Civic index configuration")?;
        if index != c.index {
            return Err("inconsistent Civic index configuration".into());
        }
        let remote_rewards = cdk_rsx::call::Call::bounded_wait(role, "reward_parameters")
            .with_args(&())
            .await
            .map_err(|_| "Civic reward parameters unavailable")?
            .wire::<crate::types::RewardParameters>()
            .map_err(|_| "invalid Civic reward parameters")?;
        if remote_rewards != rewards {
            return Err("inconsistent Civic reward parameters".into());
        }
        if origins.is_some() {
            let remote_origins = cdk_rsx::call::Call::bounded_wait(role, "custody_origins")
                .with_args(&())
                .await
                .map_err(|_| "Civic app origins unavailable")?
                .wire::<Option<Vec<crate::types::AppOrigin>>>()
                .map_err(|_| "invalid Civic app origins")?;
            if remote_origins != origins {
                return Err("inconsistent Civic app origins".into());
            }
        }
    }
    for (ledger, fee) in [(c.icp, c.icp_fee), (c.token, c.token_fee)] {
        if ledger::decimals(ledger).await? != 8 || ledger::fee(ledger).await? != fee {
            return Err("ledger decimals or fee disagree with sale terms".into());
        }
    }
    if ledger::balance(c.token, c.swap, vec![]).await? != c.pool
        || ledger::balance(c.token, c.governance, vec![]).await? != c.reserve
    {
        return Err("insufficient sale or treasury inventory".into());
    }
    ledger::verify_issuance(&c, rewards.enabled()).await?;
    if let Some(index) = c.index {
        ledger::verify_index(c.token, index).await?;
    }
    if origins.is_some() {
        crate::peer::<()>(c.root, "custody_ready", ()).await?;
    }
    // The reducer checks the original interval and state again after awaits.
    record(Command::OpenRefresh {
        terms,
        now: crate::now(),
    })
}

// A refresh spends one record without consuming a buyer's reservation.
// Preserve five slots per possible new buyer (bid plus four settlement
// steps), two per first refund, the close/activation delta, residue and
// the same margin used when admitting late or unaccepted deposits.
fn refresh_slots(buyers: u64) -> u64 {
    1 + 5 * (MAX_NEURONS - buyers) + 2 * MAX_NEURONS + 2 + required_slots(false).0
}

#[cdk_rsx::update]
async fn confirm_bid() -> Result<u64, String> {
    confirm(None).await
}

fn current_ticket(owner: Principal, pin: Option<u64>) -> Result<Option<u64>, String> {
    let current = root::read(|app| app.swap().select(|d| d.tickets.get(&owner).map(|t| t.id)));
    if pin.is_some() && current != pin {
        return Err("ticket changed, review the deposit again".into());
    }
    Ok(current)
}

async fn confirm(pin: Option<u64>) -> Result<u64, String> {
    let c = crate::swap_role()?;
    let owner = crate::caller();
    let snapshot = book();
    snapshot.accepting(crate::now())?;
    if pin.is_some() {
        current_ticket(owner, pin)?;
    }
    let prior = root::read(|app| app.swap().select(|d| d.account(owner).accepted));
    if prior != 0
        && (snapshot.epoch != reducer::REFRESH_OPEN || snapshot.increase(prior, u64::MAX) == 0)
    {
        if pin.is_some() {
            return Err("no additional ICP can be accepted".into());
        }
        return Ok(prior);
    }
    let balance = ledger::balance(c.icp, c.swap, ledger::escrow(owner)).await?;
    credit(owner, snapshot.epoch, pin, crate::now(), balance)
}

// No seat, quote or balance read grants authority across an await. Legacy
// confirmations use the ticket in force at commit. A pinned call must still
// have the exact ticket the member selected before their ledger read.
fn credit(
    owner: Principal,
    epoch: u64,
    pin: Option<u64>,
    now: u64,
    balance: u64,
) -> Result<u64, String> {
    let current = book();
    current.accepting(now)?;
    if current.epoch != epoch {
        return Err("stale sale session".into());
    }
    let ticket = current_ticket(owner, pin)?;
    let already = root::read(|app| app.swap().select(|d| d.account(owner).accepted));
    if already != 0 && (epoch != reducer::REFRESH_OPEN || current.increase(already, balance) == 0) {
        if pin.is_some() {
            return Err("no additional ICP can be accepted".into());
        }
        return Ok(already);
    }
    if let Some(ticket) = ticket {
        // This credit consumes the ticket's pre-booked slot. First bids
        // also have their normal buyer and settlement allowances.
        record(Command::TicketCredit {
            owner,
            epoch,
            now,
            balance,
            ticket,
            first: already == 0,
        })?;
    } else if already == 0 {
        record(Command::Bid {
            owner,
            epoch,
            now,
            balance,
        })?;
    } else {
        let action = Command::Refresh {
            owner,
            epoch,
            now,
            balance,
        };
        root::with(|app| {
            let room = app.swap().select(Data::refund_room)?;
            if !app
                .audit()
                .available(2, refresh_slots(current.buyers) + room)?
            {
                return Ok(Err(
                    "sale history reserved for buyers and settlement".to_string()
                ));
            }
            app.swap().dispatch(app.audit(), &action)
        })?;
    }
    Ok(root::read(|app| {
        app.swap().select(|d| d.account(owner).accepted)
    }))
}

#[cdk_rsx::update]
fn close_sale() -> Result<String, String> {
    close_if_due(&crate::swap_role()?)?;
    Ok(sale().phase)
}

fn close_if_due(cfg: &Network) -> Result<(), String> {
    let b = book();
    if matches!(b.phase, Phase::Open | Phase::Pending) {
        record(b.close(Terms::from(cfg), crate::now())?)?;
    }
    Ok(())
}

fn pending(key: Key) -> Result<u64, String> {
    let entry = root::read(|app| app.funds().lookup(key));
    match entry.map(|e| e.flow) {
        Some(Flow::Payment(id)) => Ok(id),
        _ => Err("payment hold has no matching workflow".into()),
    }
}

// A late deposit or repeated top-up must leave space for every buyer's
// first refund, both settlement legs and the treasury transfer. Each
// payment needs two records in each owner, admission and its outcome.
fn required_slots(first_buyer_refund_or_residue: bool) -> (u64, u64) {
    if first_buyer_refund_or_residue {
        (2, 2)
    } else {
        (2 * MAX_NEURONS + 4, crate::audit::SWAP_FUNDS_SLOTS + 2)
    }
}

impl Data {
    fn payment_room(&self, action: Command) -> (u64, u64) {
        let priority = match action {
            Command::Refund {
                owner,
                generation: 1,
                ..
            } => self.account(owner).accepted != 0 || self.protected.contains(&owner),
            Command::Residue { .. } => true,
            _ => false,
        };
        if priority {
            return required_slots(true);
        }
        // No future participation, settlement legs or residue in either
        // terminal state. Budget one pair per actual buyer, in addition
        // to the prospective ticket holders and all outstanding holds.
        let protected = self.refund_room();
        if matches!(self.book.phase, Phase::Aborted | Phase::Live) {
            let needed = 2 + 2 * self.book.buyers + protected;
            return (needed, needed);
        }
        let (swap, funds) = required_slots(false);
        (swap + protected, funds + protected)
    }
}

fn pay(action: Command, intent: Intent) -> Result<u64, String> {
    root::with(|app| {
        if app.payment_queue_full()? {
            return Ok(Err("payment queue full".into()));
        }
        let (swap_slots, funds_slots) = app.swap().select(|d| d.payment_room(action))?;
        if !app.audit().available(2, swap_slots)? || !app.audit().available(3, funds_slots)? {
            return Ok(Err(
                "history space reserved for outstanding buyer payments".to_string()
            ));
        }
        app.swap().dispatch(app.audit(), &action)
    })?;
    // Both owners, Takt and Rechain must commit in the same execution.
    // A refusal after the first write must roll back that entire message.
    Ok(payment::start(intent).expect("could not admit reserved swap payment"))
}

fn refund_intent(cfg: &Network, owner: Principal, generation: u64, gross: u64) -> Intent {
    Intent {
        key: Key::Refund(owner, generation),
        ledger: cfg.icp,
        from: ledger::escrow(owner),
        to: owner,
        sub: vec![],
        gross,
        fee: cfg.icp_fee,
        deadline: u64::MAX,
    }
}

fn residue_intent(cfg: &Network, gross: u64) -> Intent {
    Intent {
        key: Key::Residue,
        ledger: cfg.token,
        from: vec![],
        to: cfg.governance,
        sub: vec![],
        gross,
        fee: cfg.token_fee,
        deadline: u64::MAX,
    }
}

// Takt execution numbers and journal operation numbers are separate.
// Expose the latest execution even when the timer admitted the refund.
#[cdk_rsx::query]
fn residue_execution() -> Option<u64> {
    crate::require_role(|c| c.swap);
    pending(Key::Residue).ok()
}

#[cdk_rsx::query]
fn refund_execution(owner: Principal) -> Option<u64> {
    let generation = buyer(owner).refund_generation;
    if generation == 0 {
        return None;
    }
    pending(Key::Refund(owner, generation)).ok()
}

#[cdk_rsx::update]
async fn refund() -> Result<u64, String> {
    let c = crate::swap_role()?;
    let owner = crate::caller();
    let (b, row) = root::read(|app| app.swap().select(|d| (d.book, d.account(owner))));
    b.refundable(row)?;
    if row.refund_pending > 0 {
        return pending(Key::Refund(owner, row.refund_generation));
    }
    let generation = row
        .refund_generation
        .checked_add(1)
        .ok_or("refund generation exhausted")?;
    request_refund(&c, owner, generation).await
}

// The generation is fixed before the read. A concurrent admission consumes
// that generation even if it completes before this balance comes back.
async fn request_refund(c: &Network, owner: Principal, generation: u64) -> Result<u64, String> {
    let gross = ledger::balance(c.icp, c.swap, ledger::escrow(owner)).await?;
    if gross <= c.icp_fee {
        return Err("empty balance or deposit not above fee".into());
    }
    pay(
        Command::Refund {
            owner,
            generation,
            gross,
        },
        refund_intent(c, owner, generation, gross),
    )
}

#[cdk_rsx::update]
async fn launch() -> Result<Option<u64>, String> {
    activate_sale(&crate::swap_role()?).await
}

async fn activate_sale(c: &Network) -> Result<Option<u64>, String> {
    let b = book();
    if b.phase == Phase::Live {
        return Ok(None);
    }
    let residue = b.residue()?;
    if b.residue_pending > 0 {
        return pending(Key::Residue).map(Some);
    }
    if !b.residue_paid && residue > c.token_fee {
        return pay(
            Command::Residue { gross: residue },
            residue_intent(c, residue),
        )
        .map(Some);
    }

    let proceeds = b.proceeds()?;
    if !b.activating {
        record(Command::Activate {
            buyers: b.buyers,
            proceeds,
        })?;
    }
    // Governance accepts this immutable tuple once. A missing reply leaves
    // the same tuple available for the next permissionless launch attempt.
    let actual = crate::peer::<u64>(c.governance, "activate", (b.buyers, proceeds)).await?;
    if book().phase != Phase::Live {
        record(Command::Activated {
            buyers: b.buyers,
            proceeds: actual,
        })?;
    }
    Ok(None)
}

// Accepted ranks are removed on first admission, in the same recorded
// transaction as their settlement or refund. Never scan all prior buyers.
fn waiting(limit: usize) -> Vec<Principal> {
    root::read(|app| {
        app.swap().select(|d| {
            d.waiting
                .iter()
                .take(limit)
                .map(|(_, owner)| *owner)
                .collect()
        })
    })
}

pub(crate) async fn advance(c: Network) {
    // The sale timer runs only on swap. Use installation
    // identity here, never a caller identity inherited across an await.
    if c.swap != cdk_rsx::api::canister_self() {
        return;
    }
    let closed = close_if_due(&c);
    tickets::clean(cdk_rsx::api::time());
    if closed.is_err() {
        return;
    }
    let b = book();
    match b.phase {
        Phase::Committed if b.settled < b.buyers => {
            for owner in waiting(16) {
                if settlement::begin(owner).is_err() {
                    break;
                }
            }
        }
        Phase::Committed => {
            // A confirmed refusal requires a fresh manual residue decision.
            // Inconclusive payments keep their original hold and execution.
            if b.residue_pending == 0 && (b.residue_operation.get().is_none() || b.residue_paid) {
                let _ = activate_sale(&c).await;
            }
        }
        Phase::Aborted if !root::read(|app| app.payment_queue_full()) => {
            // Only confirmed bidders occupy waiting ranks. Read at most
            // eight independent balances. Failed reads leave the rank intact.
            for owner in waiting(8) {
                let config = c.clone();
                cdk_rsx::futures::spawn(async move {
                    let _ = request_refund(&config, owner, 1).await;
                });
            }
        }
        _ => {}
    }
}

/// Gross CIV entitlement. Accepted balances are frozen before pricing.
pub(crate) fn allocation(pool: u64, accepted: u64, raised: u64) -> u64 {
    assert!(accepted > 0 && accepted <= raised);
    (u128::from(pool) * u128::from(accepted) / u128::from(raised)) as u64
}

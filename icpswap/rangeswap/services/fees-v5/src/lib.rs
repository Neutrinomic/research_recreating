//! Controller-configured protocol fee receiver. A pending transfer is never
//! submitted twice. Pool admission IDs and ledger evidence survive callbacks.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]
mod desk;
mod journal;
mod peers;
mod protection;
mod root;
mod wake;
// Both canisters verify the exact same receipt identity and ICRC-3 schema.
#[allow(dead_code)]
#[path = "../../../src/ledger.rs"]
mod ledger;

use cdk_rsx::{Principal, api};
use desk::{Command, NEVER, Policy, Route, State};
use peers::Intent;
use root::arm;
const SECOND: u64 = 1_000_000_000;
const CLAIM: u8 = 1;
const CONVERT: u8 = 2;
const DIRECT: u8 = 3;
const TRANSFER: u8 = 4;
const RECOVER: u8 = 5;
const PREPARE: u8 = 1;
const SENT: u8 = 2;
const DEPOSIT: u8 = 3;
const SWAP: u8 = 4;
const WITHDRAW: u8 = 5;
const DONE: u8 = 6;
const EMPTY: u8 = 1;
const MODE: u8 = 2;
const PRICE: u8 = 3;
const DENIED: u8 = 4;
const PEER: u8 = 5;
const DUST: u8 = 6;
const LIMIT: u8 = 7;
const FEE: u8 = 8;
const STALE: u8 = 9;
const REGISTRY_CHANGED: u8 = 10;

fn valid(p: Principal) -> bool {
    p != NEVER && p != Principal::management_canister()
}
fn change<R>(f: impl FnOnce(&mut desk::Data) -> R) -> R {
    root::with(|app| app.desk().change(f))
}

fn record(event: u8, code: u8, kind: u8, stage: u8) {
    root::with(|app| {
        let s = app.desk().state()?;
        app.journal().push(
            journal::AuditEntry {
                at: api::time(),
                event,
                phase: s.phase,
                kind,
                stage,
                code,
                ..Default::default()
            },
            s.registry,
        )
    })
}
fn current_phase() -> u8 {
    root::read(|app| Ok(app.desk().state()?.phase))
}
fn audit(event: u8, code: u8) {
    record(event, code, 0, 0)
}
fn observed(event: u8, accepted: bool) -> bool {
    audit(event, if accepted { 0 } else { DENIED });
    accepted
}

#[cdk_rsx::dto]
pub struct InitArgs {
    pub registry: Option<Principal>,
    pub legacy_binding: bool,
    pub icp: Principal,
    pub ics: Principal,
    pub governance: Principal,
}

#[cdk_rsx::query]
fn init_args() -> Option<InitArgs> {
    root::read(|app| {
        let s = app.desk().state()?;
        let (registry, legacy_binding) = app.journal().first()?;
        Ok(s.configured().then_some(InitArgs {
            registry,
            legacy_binding,
            icp: s.icp,
            ics: s.ics,
            governance: s.governance,
        }))
    })
}

#[cdk_rsx::query]
fn version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[cdk_rsx::dto]
pub struct Cycles {
    pub balance_low: u64,
    pub balance_high: u64,
    pub available_low: u64,
    pub available_high: u64,
}

#[cdk_rsx::update]
fn cycle_info() -> Cycles {
    let balance = api::canister_cycle_balance();
    let available = api::msg_cycles_available();
    Cycles {
        balance_low: balance as u64,
        balance_high: (balance >> 64) as u64,
        available_low: available as u64,
        available_high: (available >> 64) as u64,
    }
}

#[cfg(target_family = "wasm")]
fn authenticated_controller() -> Result<(), String> {
    if api::msg_caller() == NEVER {
        return Err("authenticated controller required".into());
    }
    cdk_rsx::guards::controller()
}

#[cdk_rsx::query(guard=authenticated_controller)]
fn debug_log(before: u64, count: u8) -> Vec<journal::AuditEntry> {
    root::read(|app| app.journal().page(before, count))
}

#[cdk_rsx::query]
fn status() -> State {
    root::read(|app| app.desk().state())
}

// Legacy status.cursor saturates at 255. This query also represents
// the exclusive endpoint after the last side of the final route.
#[cdk_rsx::query]
fn route_cursor() -> u16 {
    root::read(|app| app.desk().route_cursor())
}

#[cdk_rsx::query]
fn route(index: u8) -> Route {
    root::read(|app| app.desk().route(index))
}

#[cdk_rsx::query]
fn logs(after: u64, limit: u8) -> Vec<Command> {
    root::read(|app| app.desk().history(after, limit))
}

#[cdk_rsx::query]
fn events(group: u8, after: u64, limit: u8) -> Vec<Command> {
    root::read(|app| app.desk().events(group, after, limit))
}

#[cdk_rsx::query]
fn routes() -> Vec<Route> {
    root::read(|app| app.desk().routes())
}

#[cdk_rsx::query]
fn tokens() -> Vec<Principal> {
    if !status().listing_ready() {
        return vec![];
    }
    let mut result = Vec::new();
    for r in routes().into_iter().filter(|r| r.active && r.listed) {
        for token in [r.token0, r.token1] {
            if !result.contains(&token) {
                result.push(token);
            }
        }
    }
    result
}

#[cdk_rsx::dto]
pub struct RouteCapacity {
    pub used: u8,
    pub limit: u8,
    pub remaining: u8,
    pub listed: u8,
    pub ready: bool,
    pub failed: bool,
    pub last_success: u64,
    pub last_sync_code: Option<u8>,
}

#[cdk_rsx::query(guard=authenticated_controller)]
fn route_capacity() -> RouteCapacity {
    root::read(|app| {
        let s = app.desk().state()?;
        Ok(RouteCapacity {
            used: s.count,
            limit: desk::MAX as u8,
            remaining: desk::MAX as u8 - s.count,
            listed: app.desk().routes()?.iter().filter(|r| r.listed).count() as u8,
            ready: s.configured() && s.listing_ready(),
            failed: s.sync_failed,
            last_success: s.synced,
            last_sync_code: app.journal().sync_code()?,
        })
    })
}

#[cdk_rsx::dto]
pub struct Info {
    pub receiver: Principal,
    pub controller: bool,
    pub cycles_low: u64,
    pub cycles_high: u64,
    pub paused: bool,
    pub lease_expired: bool,
    pub can_cancel: bool,
    pub earliest_log: u64,
    pub burn_enabled: bool,
}

#[cdk_rsx::query]
fn info() -> Info {
    let s = status();
    let now = api::time();
    let cycles = api::canister_cycle_balance();
    Info {
        receiver: api::canister_self(),
        controller: api::is_controller(&api::msg_caller()),
        cycles_low: cycles as u64,
        cycles_high: (cycles >> 64) as u64,
        paused: cdk_rsx::dispatch::is_paused(),
        lease_expired: s.lease != 0 && s.lease <= now,
        can_cancel: s.phase != 0 && s.active.id == 0 && s.lease <= now,
        earliest_log: root::read(|app| app.desk().earliest_log()),
        burn_enabled: false,
    }
}

// Neither these samples nor cached pool terms authorize a ledger payment.
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn base_balances() -> Option<(u64, u64, u64, u64)> {
    let s = status();
    if !s.configured() || cdk_rsx::dispatch::is_paused() {
        return None;
    }
    let owner = api::canister_self();
    Some((
        peers::balance(s.icp, owner, None).await?,
        peers::balance(s.ics, owner, None).await?,
        peers::fee(s.icp).await?,
        peers::fee(s.ics).await?,
    ))
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn configure(icp: Principal, ics: Principal, governance: Principal) -> bool {
    observed(
        journal::CONFIGURE,
        ![icp, ics, governance].contains(&api::canister_self())
            && change(|d| d.configure(icp, ics, governance)),
    )
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn bind_registry(registry: Principal) -> bool {
    let s = status();
    if s.idle() && s.registry == registry && valid(registry) {
        return true;
    }
    observed(
        journal::REGISTRY,
        registry != api::canister_self() && change(|d| d.bind_registry(registry)),
    )
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn set_policy(policy: Policy) -> bool {
    let accepted = observed(journal::POLICY, change(|d| d.policy(policy)));
    if accepted {
        arm();
    }
    accepted
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn register(
    pool: Principal,
    token0: Principal,
    token1: Principal,
    fee_ppm: u32,
    allowance0: bool,
    allowance1: bool,
    active: bool,
) -> bool {
    observed(
        journal::ROUTE,
        ![pool, token0, token1].contains(&api::canister_self())
            && change(|d| {
                d.register(Route {
                    pool,
                    token0,
                    token1,
                    fee_ppm,
                    allowance0,
                    allowance1,
                    active,
                    ..Route::default()
                })
            }),
    )
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn start(force: bool) -> bool {
    let accepted = observed(journal::START, change(|d| d.begin(force, api::time())));
    if accepted {
        arm();
    }
    accepted
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn recover_worker(generation: u64, phase: u8, id: u64, cancel: bool) -> bool {
    let accepted = observed(
        if cancel {
            journal::CANCEL
        } else {
            journal::RECOVER
        },
        change(|d| d.recover_worker(generation, phase, id, cancel, api::time())),
    );
    // A cancelled swap may have been scheduled beyond the next daily check.
    if accepted && cancel {
        arm();
    }
    accepted
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn retry_skipped(id: u64, nonce: u64, choice: u8, value: u64) -> bool {
    observed(
        journal::RETRY,
        change(|d| d.retry(id, nonce, choice, value, api::msg_caller(), api::time())),
    )
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn transfer_all(nonce: u64, index: u8, side: u8, recipient: Principal) -> bool {
    request(nonce, TRANSFER, index, side, 0, 0, 0, recipient)
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn request(
    nonce: u64,
    kind: u8,
    index: u8,
    side: u8,
    amount: u64,
    choice: u8,
    value: u64,
    recipient: Principal,
) -> bool {
    if kind == TRANSFER && recipient == api::canister_self() {
        return observed(journal::REQUEST, false);
    }
    let c = Command {
        kind,
        route: index,
        side,
        amount,
        choice,
        value,
        recipient,
        actor: api::msg_caller(),
        ..Command::default()
    };
    observed(
        journal::REQUEST,
        change(|d| d.manual(c, nonce, api::time())),
    )
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn balances(index: u8, side: u8) -> Option<(u64, u64, u64, u64)> {
    let r = route(index);
    if !valid(r.pool) || side > 1 {
        return None;
    }
    let token = r.token(side);
    let this = api::canister_self();
    let pool = peers::balances(r).await?;
    let wallet = peers::balance(token, this, None).await?;
    let staged = peers::balance(token, r.pool, Some(ledger::staged(this))).await?;
    let fee = peers::fee(token).await?;
    Some((
        wallet,
        staged,
        if side == 0 {
            pool.available0
        } else {
            pool.available1
        },
        fee,
    ))
}

fn save(s: State, c: Command, release: bool) -> bool {
    let accepted = change(|d| d.save(s.generation, c, release, api::time()));
    if accepted && c.stage == DONE {
        record(journal::FINISHED, c.code, c.kind, c.stage);
        if s.phase == 0 && s.policy.automatic {
            arm();
        }
    }
    accepted
}
fn finish(s: State, c: Command, code: u8) -> bool {
    save(
        s,
        Command {
            stage: DONE,
            code,
            ..c
        },
        true,
    )
}
fn selected(amount: u64, available: u64) -> Result<u64, u8> {
    if available == 0 || amount > available {
        Err(EMPTY)
    } else {
        Ok(if amount == 0 { available } else { amount })
    }
}

async fn prepare(s: State, r: Route, c: &mut Command) -> Result<(), u8> {
    // A transfer from receiver custody does not depend on a working pool.
    if c.kind == TRANSFER {
        let token = r.token(c.side);
        let fee = peers::fee(token).await.ok_or(PEER)?;
        if c.side == 0 {
            c.fee0 = fee
        } else {
            c.fee1 = fee
        }
        c.amount = selected(
            c.amount,
            peers::balance(token, api::canister_self(), None)
                .await
                .ok_or(PEER)?,
        )?;
        c.sent_amount = c.amount.checked_sub(fee).filter(|v| *v != 0).ok_or(DUST)?;
        c.stage = SENT;
        return Ok(());
    }
    let m = peers::metadata(r).await.ok_or(PEER)?;
    let sqrt: [u64; 3] = m.sqrt.try_into().map_err(|_| PEER)?;
    if c.kind == CLAIM {
        change(|d| d.sample(s.generation, c.route, sqrt, api::time()));
    }
    let terms = peers::terms(r.pool).await.ok_or(PEER)?;
    if terms.fee_ppm != r.fee_ppm
        || (s.registry != NEVER && r.listed && terms.registry != s.registry)
    {
        return Err(PEER);
    }
    if c.kind == CLAIM {
        if !terms.can_exit {
            return Err(MODE);
        }
        if terms.receiver == api::canister_self() && (terms.protocol0 > 0 || terms.protocol1 > 0) {
            peers::discharge(r.pool).await;
        }
    } else {
        if terms.retired || !terms.can_deposit || m.mode != 0 {
            return Err(MODE);
        }
        let need = if c.kind == CONVERT {
            3
        } else if c.kind == DIRECT {
            2
        } else {
            1
        };
        if terms.remaining < need {
            return Err(LIMIT);
        }
    }
    let pool = peers::balances(r).await.ok_or(PEER)?;
    c.pool_id = pool.high.checked_add(1).ok_or(LIMIT)?;
    c.fee0 = m.fee0;
    c.fee1 = m.fee1;
    let left = c.side == 0;
    let fee = c.fee(c.side);
    let token = r.token(c.side);
    let this = api::canister_self();
    let available = if left {
        pool.available0
    } else {
        pool.available1
    };
    if c.kind == CLAIM {
        c.amount = selected(c.amount, available)?;
        if c.amount <= fee {
            return Err(DUST);
        }
        if m.mode == 2 {
            return Err(MODE);
        }
        c.stage = WITHDRAW;
        return Ok(());
    }
    if c.kind == DIRECT {
        c.amount = selected(c.amount, available)?;
        c.deposited = c.amount;
        c.quoted_input = c.amount;
        c.stage = SWAP;
    } else {
        let actual = peers::fee(token).await.ok_or(PEER)?;
        if actual != fee {
            return Err(FEE);
        }
        if c.kind == RECOVER {
            let staged = peers::balance(token, r.pool, Some(ledger::staged(this)))
                .await
                .ok_or(PEER)?;
            c.quoted_input = selected(c.amount, staged)?;
            if c.quoted_input <= fee {
                return Err(DUST);
            }
            c.amount = c.quoted_input;
            c.staged_residual = staged;
            c.stage = DEPOSIT;
            return Ok(());
        }
        let wallet = peers::balance(token, this, None).await.ok_or(PEER)?;
        c.amount = selected(c.amount, wallet)?;
        if c.amount <= fee * 10 {
            return Err(DUST);
        }
        c.allowance = if left { r.allowance0 } else { r.allowance1 };
        c.quoted_input = c.amount - if c.allowance { 4 * fee } else { 2 * fee };
        c.sent_amount = if c.allowance {
            c.quoted_input + fee
        } else {
            c.amount - fee
        };
        // Prior dust belongs to the same staging account. Keep it separate
        // from the quote and reserve arithmetic for the current deposit.
        c.staged_residual = peers::balance(token, r.pool, Some(ledger::staged(this)))
            .await
            .ok_or(PEER)?;
        if !c.allowance && c.staged_residual.checked_add(c.sent_amount).is_none() {
            return Err(LIMIT);
        }
        c.recipient = r.pool;
        c.stage = SENT;
    }
    if c.quoted_input > 1_000_000_000_000 {
        return Err(LIMIT);
    }
    let quote = peers::quote(r, left, c.quoted_input).await.ok_or(PEER)?;
    if quote.used != c.quoted_input || quote.gross == 0 {
        return Err(PRICE);
    }
    c.quote = quote.gross;
    c.reference = protection::spot(r, c.quoted_input, left).unwrap_or(0);
    let expected = if c.kind == CONVERT && !c.allowance {
        c.quoted_input - fee
    } else {
        c.quoted_input
    };
    c.minimum = protection::minimum(*c, s.policy, r.sampled, api::time(), expected).ok_or(PRICE)?;
    Ok(())
}

fn ready_for_deposit(s: State, mut c: Command, block: Option<u64>) -> bool {
    if let Some(b) = block {
        c.wallet_block = b;
        c.wallet_ok = true;
    }
    if c.kind == TRANSFER {
        c.paid = c.sent_amount;
        return finish(s, c, 0);
    }
    if !c.allowance {
        // Checked against the retained staging sample before sending.
        c.staged_residual += c.sent_amount;
    }
    c.stage = DEPOSIT;
    save(s, c, true)
}

async fn wallet(s: State, r: Route, mut c: Command, fresh: bool) -> bool {
    if !fresh {
        // A timeout, duplicate or absent block cannot rule out payment.
        if c.allowance {
            if peers::exact_grant(c, r).await {
                return ready_for_deposit(s, c, None);
            }
        } else if let Some(b) = ledger::reconcile(peers::transfer(c, r)).await {
            return ready_for_deposit(s, c, Some(b));
        }
        return save(s, c, true);
    }
    c.sent_at = api::time();
    if !save(s, c, false) {
        return false;
    }
    let result = if c.allowance {
        peers::approve(c, r).await
    } else {
        ledger::send(peers::transfer(c, r)).await
    };
    match result {
        ledger::Outcome::Paid(block) => ready_for_deposit(s, c, Some(block)),
        ledger::Outcome::Unknown => {
            let pending = save(s, c, true);
            if pending {
                record(journal::UNCERTAIN, PEER, c.kind, c.stage);
            }
            pending
        }
        ledger::Outcome::FeeChanged | ledger::Outcome::Refused => finish(s, c, DENIED),
    }
}

fn intent(c: Command) -> Intent {
    let (route, amount, side, minimum) = match c.stage {
        DEPOSIT => (if c.allowance { 4 } else { 3 }, c.quoted_input, c.side, 0),
        SWAP => (0, c.deposited, c.side, c.minimum),
        WITHDRAW if c.kind == CLAIM => (5, c.amount, c.side, 0),
        WITHDRAW => (5, c.output, 1 - c.side, 0),
        _ => unreachable!(),
    };
    Intent {
        id: c.pool_id,
        route,
        zero_for_one: side == 0,
        amount,
        minimum,
        partial: false,
        fee0: c.fee0,
        fee1: c.fee1,
        expires: c.expires,
        subaccount: vec![],
    }
}
async fn pool_step(s: State, r: Route, mut c: Command) -> bool {
    if c.expires == 0 {
        if c.stage == SWAP {
            let Some(min) = protection::minimum(c, s.policy, r.sampled, api::time(), c.deposited)
            else {
                return finish(s, c, PRICE);
            };
            c.minimum = min;
        }
        c.expires = api::time().saturating_add(600 * SECOND);
        if c.stage == SWAP && c.choice == 0 {
            // The pool treats the request deadline as exclusive. A delayed
            // delivery may never admit a trade past its reference window.
            let deadline = r
                .sampled
                .saturating_add(s.policy.max_age.saturating_mul(SECOND))
                .saturating_add(1);
            c.expires = c.expires.min(deadline);
        }
        if !save(s, c, false) {
            return false;
        }
        // Any interrupted response is recovered via the authenticated owner
        // status. Do not treat submission acceptance as payment evidence.
        return match peers::submit(r, intent(c)).await {
            Some(code) if code != 0 => finish(s, c, DENIED),
            _ => save(s, c, true),
        };
    }
    let after_expiry = api::time() >= c.expires;
    let Some(op) = peers::operation(r, c.pool_id).await else {
        return save(s, c, true);
    };
    if op.id == 0 {
        // A fresh replicated read after the admission deadline is conclusive
        // only because this pool retains all accepted operation IDs.
        return if after_expiry {
            finish(s, c, STALE)
        } else {
            save(s, c, true)
        };
    }
    let req = intent(c);
    if op.id != req.id
        || op.requested != req.amount
        || op.route != req.route
        || op.zero_for_one != req.zero_for_one
        || op.minimum != req.minimum
        || op.partial
        || op.expires != req.expires
        || !op.subaccount.is_empty()
    {
        return save(s, c, true);
    }
    if !op.settled {
        let (leg, state) = if c.stage == DEPOSIT {
            (0, op.funding.state)
        } else {
            (1, op.output.state)
        };
        peers::progress(r, c.pool_id, leg, state).await;
        return save(s, c, true);
    }
    match c.stage {
        DEPOSIT if op.decision == 5 && op.funding.state == 4 && op.funding.block.is_some() => {
            let expected = if c.allowance {
                c.quoted_input
            } else {
                c.quoted_input - c.fee(c.side)
            };
            if op.funding.fee != c.fee(c.side)
                || op.funding.gross.checked_sub(op.funding.fee) != Some(expected)
            {
                return save(s, c, true);
            }
            c.deposited = expected;
            if !c.allowance {
                c.staged_residual -= c.quoted_input
            }
            if c.kind == RECOVER {
                return finish(s, c, 0);
            }
            c.stage = SWAP;
        }
        SWAP if op.decision == 2 && op.used == c.deposited && op.gross >= c.minimum => {
            c.output = op.gross;
            if c.output <= c.fee(1 - c.side) {
                return finish(s, c, DUST);
            }
            c.stage = WITHDRAW;
        }
        WITHDRAW if op.decision == 6 && op.output.state == 4 && op.output.gross == req.amount => {
            let Some(block) = op.output.block else {
                return save(s, c, true);
            };
            if op.output.fee != c.fee(u8::from(!req.zero_for_one)) {
                return save(s, c, true);
            }
            c.payout_block = block;
            c.paid = op.output.gross - op.output.fee;
            return finish(s, c, 0);
        }
        _ => return finish(s, c, DENIED),
    }
    c.expires = 0;
    let Some(id) = c.pool_id.checked_add(1) else {
        return finish(s, c, LIMIT);
    };
    c.pool_id = id;
    save(s, c, true)
}

async fn work(from_timer: bool) -> bool {
    if cdk_rsx::dispatch::is_paused() {
        return false;
    }
    let prior = current_phase();
    let taken = change(|d| d.take(api::time()));
    if current_phase() != prior {
        audit(journal::PHASE, 0);
    }
    // take() can enter the swap delay or finish the cycle synchronously.
    // Publish the next deadline for that phase before the first peer call.
    if from_timer {
        arm();
    }
    let Some((s, r)) = taken else {
        return false;
    };
    if s.phase == 6 {
        let rows = peers::pools(s.registry).await;
        let result = change(|d| d.refresh(s.generation, rows, api::time()));
        audit(journal::SYNC, result.err().unwrap_or(0));
        return result.is_ok();
    }
    let mut c = s.active;
    if c.stage == PREPARE {
        if let Err(code) = prepare(s, r, &mut c).await {
            return finish(s, c, code);
        }
        if c.stage == SENT {
            return wallet(s, r, c, true).await;
        }
    }
    if c.stage == SENT {
        wallet(s, r, c, false).await
    } else {
        pool_step(s, r, c).await
    }
}

// A controller can supply a candidate index on an ICRC-3 ledger without
// a lookup extension. The authenticated ledger still supplies all evidence.
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn confirm_transfer(id: u64, block: u64) -> bool {
    if cdk_rsx::dispatch::is_paused() {
        return false;
    }
    let current = status().active;
    if current.id != id || current.stage != SENT || current.allowance {
        return false;
    }
    let Some((s, r)) = change(|d| d.take(api::time())) else {
        return false;
    };
    if let Some(confirmed) = ledger::reconcile_at(peers::transfer(current, r), block).await {
        ready_for_deposit(s, current, Some(confirmed))
    } else {
        save(s, current, true);
        false
    }
}

// The pool validates its own ledger and receipt identity. A true reply
// only means the pool accepted the evidence. Advance still has to read
// the exact owner-scoped operation before booking any net amount.
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn confirm_pool(id: u64, pool_id: u64, block: u64) -> bool {
    let current = status().active;
    if cdk_rsx::dispatch::is_paused()
        || current.id != id
        || current.pool_id != pool_id
        || current.expires == 0
        || !matches!(current.stage, DEPOSIT | WITHDRAW)
    {
        return false;
    }
    let Some((s, r)) = change(|d| d.take(api::time())) else {
        return false;
    };
    let leg = u8::from(current.stage == WITHDRAW);
    let accepted = peers::reconcile_at(r, pool_id, leg, block).await;
    save(s, current, true) && accepted
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn advance() -> bool {
    work(false).await
}

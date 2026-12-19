//! Passcode manager and pool registry. Only pinned canisters supply
//! receipts. The issuing wallet and rights are one private atomic owner.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]
#![feature(arbitrary_self_types_pointers)]
mod admission;
mod book;
mod consent;
mod exit;
mod governance;
mod history;
mod installer;
mod management;
mod observation;
mod root;
mod rotation;
mod runtime;
mod treasury;
// Reuse the pool's Candid transfer codec and exact ICRC-3 evidence checks.
#[path = "../../../src/ledger.rs"]
mod ledger;

use book::*;
use cdk_rsx::{Principal, api, call::Call};

#[cdk_rsx::dto]
pub struct Config {
    pub ledger: Principal,
    pub governance: Principal,
    pub operator: Principal,
    pub fee: u64,
    pub price: u64,
    pub enabled: bool,
    pub ready: bool,
    pub hash: Vec<u8>,
    pub available: u8,
    pub changes: u16,
    pub admissions: u16,
}

#[cdk_rsx::dto]
pub struct Wallet {
    pub available: u64,
    pub high: u64,
    pub subaccount: Vec<u8>,
}

#[cdk_rsx::dto]
pub struct Entry {
    pub id: Principal,
    pub creation: u64,
    pub phase: u8,
    pub hash: Vec<u8>,
    pub creator: Principal,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub tier: u32,
    pub spacing: i32,
}
impl From<Pool> for Entry {
    fn from(p: Pool) -> Self {
        Self {
            id: p.id,
            creation: p.creation,
            phase: p.phase,
            hash: p.hash.to_vec(),
            creator: p.creator,
            ledger0: p.pair.a,
            ledger1: p.pair.b,
            tier: p.pair.tier,
            spacing: spacing(p.pair.tier).unwrap_or_default(),
        }
    }
}
#[cdk_rsx::dto]
pub struct Receipt {
    pub code: u8,
    pub id: u64,
    pub ticket: u64,
    pub kind: u8,
    pub amount: u64,
    pub fee: u64,
    pub state: u8,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub tier: u32,
    pub link: u64,
    pub block: Option<u64>,
    pub pool: Principal,
    pub creation: u64,
    pub sqrt: Vec<u64>,
    pub created: u64,
    pub expires: u64,
}
impl Receipt {
    fn error(code: u8) -> Self {
        Self {
            code,
            ..Self::of(Row::default())
        }
    }
    fn of(row: Row) -> Self {
        let r = row.req;
        Self {
            code: 0,
            id: r.id,
            ticket: row.ticket,
            kind: r.kind,
            amount: r.amount,
            fee: r.fee,
            state: row.state,
            ledger0: r.pair.a,
            ledger1: r.pair.b,
            tier: r.pair.tier,
            link: r.link,
            block: (r.kind <= WITHDRAW && row.state == DONE).then_some(row.block),
            pool: row.pool,
            creation: row.creation,
            sqrt: r.sqrt.to_vec(),
            created: row.timestamp,
            expires: r.expires,
        }
    }
}
fn record(action: Action) -> u8 {
    // The SDK dispatch switch alone still permits local updates. Do not
    // reserve a payment that cannot be sent during upgrade preparation.
    if cdk_rsx::dispatch::is_paused() {
        match action {
            Action::Submit { owner, req, .. } => {
                return root::read(|app| app.book().replay(owner, req));
            }
            Action::Exit(..)
            | Action::Expanded { .. }
            | Action::RecordUpgrade(..)
            | Action::RecordLinkedUpgrade(..)
            | Action::RecordTrailUpgrade(..)
            | Action::RecordSeriesUpgrade(..)
            | Action::RecordChainUpgrade(..)
            | Action::Govern(..)
            | Action::Provision(..)
            | Action::Treasury(..)
            | Action::BatchStart(..)
            | Action::BatchSend(..) => return BUSY,
            Action::BatchObserved { .. }
            | Action::BatchReply(..)
            | Action::BatchSkip(..)
            | Action::TreasuryReply(..) => {}
            // Already-issued callbacks may drain and settle.
            Action::Finish { .. }
            | Action::ExitReply(..)
            | Action::Retired { .. }
            | Action::Provisioned(_) => {}
        }
    }
    root::with(|app| app.book().record(app.history(), action))
}
fn govern(admin: Admin) -> u8 {
    let caller = api::msg_caller();
    record(Action::Govern(
        Authority {
            caller,
            controller: api::is_controller(&caller),
        },
        admin,
    ))
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn configure(ledger: Principal, fee: u64, price: u64, governance: Principal) -> u8 {
    if [ledger, governance].contains(&api::canister_self()) {
        return INVALID;
    }
    govern(Admin::Configure {
        ledger,
        fee,
        price,
        governance,
    })
}
#[cdk_rsx::update]
fn set_policy(price: u64, enabled: bool, ready: bool, operator: Principal) -> u8 {
    govern(Admin::Policy {
        price,
        enabled,
        ready,
        operator,
    })
}
#[cdk_rsx::update]
fn set_token(ledger: Principal, fee: u64, enabled: bool) -> u8 {
    if ledger == api::canister_self() {
        return INVALID;
    }
    govern(Admin::Token {
        ledger,
        fee,
        enabled,
    })
}
#[cdk_rsx::update]
fn approve_hash(hash: Vec<u8>) -> u8 {
    let Ok(pin) = hash.try_into() else {
        return INVALID;
    };
    govern(Admin::Approve(pin))
}
#[cdk_rsx::update]
fn remove_candidate(id: Principal) -> u8 {
    govern(Admin::Remove(id))
}

#[cdk_rsx::update]
async fn queue_pool(id: Principal) -> u8 {
    let owner = api::msg_caller();
    let config = root::read(|app| app.book().metadata());
    if !valid(owner) || (owner != config.governance && !api::is_controller(&owner)) {
        return UNAUTHORIZED;
    }
    if id == api::canister_self() || !valid(id) {
        return INVALID;
    }
    let Some(checked) = management::inspect(id, config.governance).await else {
        return DISABLED;
    };
    record(Action::Govern(
        Authority {
            caller: owner,
            controller: api::is_controller(&owner),
        },
        Admin::Queue(checked),
    ))
}

#[cdk_rsx::query]
fn metadata() -> Config {
    root::read(|app| app.book().metadata())
}
#[cdk_rsx::query]
fn token_fee(ledger: Principal) -> Option<u64> {
    root::read(|app| app.book().token_fee(ledger))
}
#[cdk_rsx::query]
fn wallet() -> Wallet {
    let caller = api::msg_caller();
    let user = root::read(|app| app.book().account(caller));
    Wallet {
        available: user.free,
        high: user.high,
        subaccount: ledger::staged(caller).to_vec(),
    }
}
#[cdk_rsx::query]
fn get_pool(a: Principal, b: Principal, tier: u32) -> Option<Entry> {
    let pair = canonical(a, b, tier)?;
    root::read(|app| app.book().find(pair)).map(Entry::from)
}
#[cdk_rsx::query]
fn pool_by_creation(creation: u64) -> Option<Entry> {
    root::read(|a| a.book().by_creation(creation)).map(Entry::from)
}
#[cdk_rsx::query]
fn pools(phase: u8, after: u64, limit: u8) -> Vec<Entry> {
    root::read(|app| app.book().pools(phase, after, limit))
}
#[cdk_rsx::query]
fn operations(after: u64, limit: u8) -> Vec<u64> {
    root::read(|app| app.book().ids(api::msg_caller(), after, limit))
}
fn receipt(owner: Principal, id: u64) -> Receipt {
    root::read(|app| app.book().request(owner, id))
        .map(Receipt::of)
        .unwrap_or_else(|| Receipt::error(MISSING))
}
#[cdk_rsx::query]
fn operation(id: u64) -> Receipt {
    receipt(api::msg_caller(), id)
}

fn submit(owner: Principal, req: Request) -> Verdict<Row> {
    admit(owner, req, None)
}
fn admit(owner: Principal, req: Request, checked: Option<Checked>) -> Verdict<Row> {
    commit(owner, req, checked, None)
}
fn commit(
    owner: Principal,
    req: Request,
    checked: Option<Checked>,
    funding: Option<Funding>,
) -> Verdict<Row> {
    let code = record(Action::Submit {
        owner,
        req,
        now: api::time(),
        checked,
        funding,
    });
    if code != 0 {
        return Err(code);
    }
    Ok(root::read(|app| app.book().request(owner, req.id)).expect("committed admission"))
}
fn outcome(owner: Principal, id: u64, code: u8) -> Receipt {
    if code == REPLAY || code == 0 {
        receipt(owner, id)
    } else {
        Receipt::error(code)
    }
}
fn local(req: Request) -> Receipt {
    let owner = api::msg_caller();
    match submit(owner, req) {
        Ok(row) => Receipt::of(row),
        Err(code) => outcome(owner, req.id, code),
    }
}
#[cdk_rsx::update]
fn issue(id: u64, a: Principal, b: Principal, tier: u32, price: u64, expires: u64) -> Receipt {
    let Some(pair) = canonical(a, b, tier) else {
        return Receipt::error(INVALID);
    };
    local(Request {
        id,
        kind: ISSUE,
        pair,
        amount: price,
        expires,
        ..Default::default()
    })
}
#[cdk_rsx::update]
fn return_code(id: u64, ticket: u64, expires: u64) -> Receipt {
    local(Request {
        id,
        kind: RETURN,
        link: ticket,
        expires,
        ..Default::default()
    })
}

#[cdk_rsx::update]
async fn move_funds(id: u64, route: u8, amount: u64, fee: u64, expires: u64) -> Receipt {
    if !matches!(route, STAGE | PULL | WITHDRAW) {
        return Receipt::error(INVALID);
    }
    let owner = api::msg_caller();
    let req = Request {
        id,
        kind: route,
        amount,
        fee,
        expires,
        ..Default::default()
    };
    let funding = if matches!(route, STAGE | PULL) {
        match admission::inspect(owner, req).await {
            Ok(f) => Some(f),
            Err(code) => {
                // A concurrent copy may have committed while the ledger
                // was answering our balance or allowance query.
                let seen = root::read(|a| a.book().replay(owner, req));
                return outcome(
                    owner,
                    id,
                    if matches!(seen, REPLAY | CONFLICT) {
                        seen
                    } else {
                        code
                    },
                );
            }
        }
    } else {
        None
    };
    let row = match commit(owner, req, None, funding) {
        Ok(row) => row,
        Err(code) => return outcome(owner, id, code),
    };
    let bank = root::read(|app| app.book().metadata()).ledger;
    let transfer = row.transfer(api::canister_self(), bank);
    let status = ledger::send(transfer).await;
    let verdict = match status {
        ledger::Outcome::Paid(block) => Some((true, block)),
        // There is one attempt. A definitive BadFee is a refusal for
        // this wallet withdrawal. No retry or automatic fee change.
        ledger::Outcome::FeeChanged | ledger::Outcome::Refused => Some((false, 0)),
        ledger::Outcome::Unknown => None,
    };
    if let Some((accepted, block)) = verdict {
        record(Action::Finish {
            ticket: row.ticket,
            accepted,
            block,
        });
    }
    receipt(owner, id)
}

#[cdk_rsx::update]
async fn create_pool(id: u64, ticket: u64, sqrt: Vec<u64>, expires: u64) -> Receipt {
    let Ok(sqrt) = sqrt.try_into() else {
        return Receipt::error(INVALID);
    };
    let owner = api::msg_caller();
    let req = Request {
        id,
        kind: CREATE,
        link: ticket,
        sqrt,
        expires,
        ..Default::default()
    };
    let candidate = root::read(|app| app.book().candidate(owner, req, api::time()));
    let checked = if let Some(target) = candidate {
        let governance = root::read(|app| app.book().metadata()).governance;
        management::inspect(target, governance).await
    } else {
        None
    };
    // This turn binds the actual candidate and digest to the current
    // policy, even if a different user entered during canister_status.
    let row = match admit(owner, req, checked) {
        Ok(row) => row,
        Err(code) => return outcome(owner, id, code),
    };
    if row.state != PENDING {
        return Receipt::of(row);
    }
    let pool = root::read(|app| app.book().by_creation(row.ticket)).expect("reserved pool");
    let pair = pool.pair;
    let params = (
        row.ticket,
        owner,
        pair.a,
        pair.b,
        row.fees[0],
        row.fees[1],
        pair.tier,
        spacing(pair.tier).expect("validated tier"),
        sqrt.to_vec(),
    );
    let reply = Call::bounded_wait(row.pool, "activate_pool")
        .change_timeout(30)
        .with_args(&params)
        .await;
    if let Some(accepted) = reply.ok().and_then(|v| v.wire::<bool>().ok()) {
        record(Action::Finish {
            ticket: row.ticket,
            accepted,
            block: 0,
        });
    }
    receipt(owner, id)
}

async fn peer_status(pool: Pool) -> Option<u8> {
    let owner = root::read(|a| a.book().metadata()).governance;
    let observed = management::inspect(pool.id, owner).await?;
    if observed.hash != pool.hash || pool.hash == [0; 32] {
        return None;
    }
    Call::bounded_wait(pool.id, "registry_status")
        .change_timeout(30)
        .with_arg(pool.creation)
        .await
        .ok()?
        .wire()
        .ok()
}

#[cdk_rsx::update]
async fn reconcile(id: u64) -> bool {
    recover(id, None).await
}
#[cdk_rsx::update]
async fn reconcile_at(id: u64, block: u64) -> bool {
    recover(id, Some(block)).await
}
async fn recover(id: u64, hint: Option<u64>) -> bool {
    let owner = api::msg_caller();
    let Some(row) = root::read(|app| app.book().request(owner, id)) else {
        return false;
    };
    if row.state != PENDING {
        return false;
    }
    let block = if row.req.kind == CREATE {
        if hint.is_some() {
            return false;
        }
        let Some(pool) = root::read(|app| app.book().by_creation(row.ticket)) else {
            return false;
        };
        if peer_status(pool).await != Some(1) {
            return false;
        }
        0
    } else {
        let bank = root::read(|app| app.book().metadata()).ledger;
        let t = row.transfer(api::canister_self(), bank);
        let Some(block) = (match hint {
            Some(index) => ledger::reconcile_at(t, index).await,
            None => ledger::reconcile(t).await,
        }) else {
            return false;
        };
        block
    };
    record(Action::Finish {
        ticket: row.ticket,
        accepted: true,
        block,
    }) == 0
}

#[cdk_rsx::update]
async fn retire(creation: u64) -> bool {
    if !governance::admit_retirement(api::msg_caller(), creation).await {
        return false;
    }
    let pool = root::read(|app| app.book().by_creation(creation)).expect("admitted retirement");
    let reply = Call::bounded_wait(pool.id, "retire_pool")
        .change_timeout(30)
        .with_arg(creation)
        .await;
    if let Some(accepted) = reply.ok().and_then(|v| v.wire::<bool>().ok()) {
        record(Action::Retired { creation, accepted });
    }
    root::read(|app| app.book().by_creation(creation)).is_some_and(|p| p.phase == RETIRED)
}

#[cdk_rsx::update]
async fn reconcile_retirement(creation: u64) -> bool {
    let caller = api::msg_caller();
    let governor = root::read(|a| a.book().metadata()).governance;
    let allowed = || valid(caller) && (caller == governor || api::is_controller(&caller));
    if !allowed() {
        return false;
    }
    let Some(pool) = root::read(|app| app.book().by_creation(creation)) else {
        return false;
    };
    if pool.phase != RETIRING || peer_status(pool).await != Some(2) || !allowed() {
        return false;
    }
    record(Action::Retired {
        creation,
        accepted: true,
    }) == 0
}

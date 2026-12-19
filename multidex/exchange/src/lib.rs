//! Local ICRC exchange. The recorded owner does not accept arbitrary client
//! actions. Only these thunks can bind a caller, timestamp or ledger result.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]
#![feature(arbitrary_self_types_pointers)]
mod engine;
mod evidence;
mod history;
mod inbox;
mod ledger;
mod maker;
mod prices;
mod profile;
mod recovery;
mod reserve;
mod root;
mod runtime;
mod spot;
mod state;
mod transport;
mod venue;
mod workflows;

use cdk_rsx::{Principal, api};
use engine::REPLAY;
use state::*;
use transport::Permit;

#[derive(Clone, Copy, cdk_rsx::WireType, serde::Serialize, serde::Deserialize)]
pub(crate) struct Action {
    who: Principal,
    op: u8,
    profile: u8,
    key: u64,
    asset: u8,
    side: u8,
    amount: u128,
    price: u128,
    target_amount: u128,
    target_price: u128,
    when: u64,
    extra: u64,
    peer: Principal,
    minter: Principal,
    index: u64,
}
impl Action {
    fn new(who: Principal, op: u8, key: u64) -> Self {
        Self {
            who,
            op,
            profile: PROFILE,
            key,
            asset: 0,
            side: 0,
            amount: 0,
            price: 0,
            target_amount: 0,
            target_price: 0,
            when: 0,
            extra: 0,
            peer: Principal::anonymous(),
            minter: Principal::anonymous(),
            index: 0,
        }
    }
}
fn code(c: u8) -> u8 {
    if c == REPLAY { 0 } else { c }
}
fn allowed(who: Principal) -> bool {
    engine::personal(who) && who != api::canister_self() && !api::is_controller(&who)
}
fn request(mut a: Action) -> u8 {
    if !allowed(a.who) || a.who != api::msg_caller() {
        return 1;
    }
    a.when = api::time();
    code(runtime::submit(&a))
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn configure(asset: u8, ledger: Principal) -> u8 {
    let who = api::msg_caller();
    if asset as usize >= ASSETS || !engine::personal(ledger) || ledger == api::canister_self() {
        return 2;
    }
    let prior = runtime::inspect(|d| d.ledger[asset as usize]);
    if prior != Principal::anonymous() {
        return if prior == ledger { 0 } else { 10 };
    }
    let Some(_lane) = Permit::maintenance() else {
        return 7;
    };
    let Some(minter) = ledger::profile(ledger, asset).await else {
        return 2;
    };
    if !api::is_controller(&who) {
        return 1;
    }
    code(runtime::submit(&Action {
        when: api::time(),
        asset,
        peer: ledger,
        minter,
        ..Action::new(who, 1, 0)
    }))
}
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn pause(paused: bool) -> u8 {
    code(runtime::submit(&Action {
        when: api::time(),
        side: u8::from(paused),
        ..Action::new(api::msg_caller(), 2, 0)
    }))
}

#[cdk_rsx::dto]
pub struct Balance {
    pub asset: u8,
    pub ledger: Principal,
    pub symbol: String,
    pub decimals: u8,
    pub fee: u128,
    pub free: u128,
    pub held: u128,
    pub locked: u128,
}
#[cdk_rsx::dto]
pub struct Wallet {
    pub now: u64,
    pub paused: bool,
    pub member: bool,
    pub assets: Vec<Balance>,
}
// RSX wire clients pin the shape of the response. Keep both v1 methods
// unchanged. The new queries reuse the same data within one IC message.
#[cdk_rsx::dto]
pub struct WalletStatus {
    pub wallet: Wallet,
    pub frozen: Vec<bool>,
}
#[cdk_rsx::query]
fn wallet_status() -> WalletStatus {
    WalletStatus {
        wallet: balances(),
        frozen: root::read(|app| Ok(app.venue().frozen().to_vec())),
    }
}

#[cdk_rsx::query]
fn wallet() -> Wallet {
    balances()
}
fn balances() -> Wallet {
    let who = api::msg_caller();
    let now = api::time();
    runtime::inspect(|d| wallet_at(d, who, now))
}
fn wallet_at(d: &Data, who: Principal, now: u64) -> Wallet {
    let id = d.seat(who);
    let user = id.map(|id| *d.user(id)).unwrap_or_default();
    Wallet {
        now,
        paused: d.paused,
        member: id.is_some(),
        assets: (0..ASSETS)
            .map(|k| Balance {
                asset: k as u8,
                ledger: d.ledger[k],
                symbol: SYMBOL[k].into(),
                decimals: DECIMALS[k],
                fee: FEE[k],
                free: user.free[k],
                held: user.held[k],
                locked: user.locked[k],
            })
            .collect(),
    }
}
#[cdk_rsx::update]
fn prepare_pull(asset: u8, amount: u128, key: u64, expires: u64) -> u8 {
    request(Action {
        asset,
        amount,
        extra: expires,
        peer: api::canister_self(),
        ..Action::new(api::msg_caller(), 3, key)
    })
}
#[cdk_rsx::update]
fn prepare_push(asset: u8, amount: u128, key: u64, expires: u64) -> u8 {
    request(Action {
        asset,
        amount,
        extra: expires,
        peer: api::canister_self(),
        ..Action::new(api::msg_caller(), 16, key)
    })
}
#[cdk_rsx::update]
fn prepare_withdraw(asset: u8, amount: u128, key: u64, expires: u64) -> u8 {
    request(Action {
        asset,
        amount,
        extra: expires,
        ..Action::new(api::msg_caller(), 4, key)
    })
}
#[cdk_rsx::update]
fn cancel_transfer(key: u64) -> u8 {
    request(Action::new(api::msg_caller(), 15, key))
}
fn saved(who: Principal, key: u64) -> Option<(Principal, Transfer)> {
    root::read(|app| {
        let venue = app.venue();
        venue.inspect(|d| {
            let t = d
                .transfer(who, key)
                .map(|i| d.transfers[i])
                .or_else(|| venue.retired(who, key))?;
            Some((d.ledger[t.asset as usize], t))
        })
    })
}
#[cdk_rsx::dto]
pub struct Receipt {
    pub key: u64,
    pub kind: u8,
    pub asset: u8,
    pub status: u8,
    pub amount: u128,
    pub fee: u128,
    pub created: u64,
    pub expires: u64,
    pub block: u64,
    pub attempts: u8,
}
impl From<Transfer> for Receipt {
    fn from(t: Transfer) -> Self {
        Self {
            key: t.key,
            kind: t.kind,
            asset: t.asset,
            status: t.status,
            amount: t.amount,
            fee: t.fee,
            created: t.created,
            expires: t.expires,
            block: if t.status == 4 { t.block } else { 0 },
            attempts: t.attempts,
        }
    }
}
#[cdk_rsx::query]
fn transfer_status(key: u64) -> Receipt {
    saved(api::msg_caller(), key)
        .map(|(_, t)| t)
        .unwrap_or_default()
        .into()
}
#[cdk_rsx::query]
fn my_transfers() -> Vec<Receipt> {
    let who = api::msg_caller();
    runtime::inspect(|d| match d.seat(who) {
        Some(id) => d.transfers[..d.moves as usize]
            .iter()
            .rev()
            .filter(|t| t.owner == id)
            .copied()
            .map(Into::into)
            .collect(),
        None => vec![],
    })
}
/// Private page in strictly increasing key order. Cursors are exclusive.
#[cdk_rsx::query]
fn my_retired_transfers(after: u64, limit: u8) -> Vec<Receipt> {
    let who = api::msg_caller();
    root::read(|app| {
        Ok(app
            .venue()
            .page(who, after, limit)
            .0
            .into_iter()
            .map(Into::into)
            .collect())
    })
}

#[cdk_rsx::update]
async fn execute_transfer(key: u64) -> u8 {
    let who = api::msg_caller();
    if !allowed(who) {
        return 1;
    }
    let Some((peer, saved_tx)) = saved(who, key) else {
        return 4;
    };
    if saved_tx.status == 4 {
        return 0;
    }
    if matches!(saved_tx.status, 5..=7) {
        return 13;
    }
    if saved_tx.status == 2 {
        return 9;
    }
    let Some(lane) = Permit::payment(saved_tx.kind == 2) else {
        return 7;
    };
    let c = runtime::submit(&Action {
        when: api::time(),
        ..Action::new(who, 5, key)
    });
    if c != 0 {
        return code(c);
    }
    // Persist the immutable send and release the Store view before awaiting.
    let Some((_, t)) = saved(who, key) else {
        return 251;
    };
    let result = ledger::send(peer, who, t).await;
    drop(lane);
    if let ledger::Outcome::Paid(block) = result {
        return runtime::settle(who, key, block);
    }
    let deficit = result == ledger::Outcome::Deficit;
    let refused = (deficit || result == ledger::Outcome::Refused) && t.attempts == 1;
    let c = runtime::submit(&Action {
        when: api::time(),
        side: t.attempts,
        price: u128::from(deficit),
        ..Action::new(who, if refused { 7 } else { 8 }, key)
    });
    if c == REPLAY {
        return 9;
    }
    if c != 0 {
        return c;
    }
    if refused { 11 } else { 16 }
}
#[cdk_rsx::update]
async fn reconcile(key: u64, block: u64) -> u8 {
    let who = api::msg_caller();
    if !allowed(who) {
        return 1;
    }
    let Some((peer, t)) = saved(who, key) else {
        return 4;
    };
    if t.status == 4 {
        return if t.block == block { 0 } else { 15 };
    }
    if !matches!(t.status, 2 | 3) {
        return 13;
    }
    let Some(_lane) = Permit::history() else {
        return 7;
    };
    if !evidence::check(peer, who, t, block).await {
        return 15;
    }
    runtime::settle(who, key, block)
}
#[cdk_rsx::update]
async fn claim_push(asset: u8, amount: u128, key: u64, block: u64) -> u8 {
    let who = api::msg_caller();
    if !allowed(who) {
        return 1;
    }
    if key == 0 || !engine::sized(amount) {
        return 5;
    }
    let a = Action {
        asset,
        amount,
        index: block,
        peer: api::canister_self(),
        ..Action::new(who, 9, key)
    };
    let candidate = root::read(|app| {
        if app.venue().has_stage(who, key)?
            || app.venue().sealed(who, key)?
            || app.venue().pool_key(who, key)?
            || app.venue().replacement_key(who, key)?
        {
            return Ok(Err(10));
        }
        app.venue().inspect_archive(|d, h| {
            if !d.configured(asset) || d.ledger.contains(&who) || d.mint[asset as usize] == who {
                return Err(2);
            }
            let ledger = d.ledger[asset as usize];
            if let Some(i) = d.transfer(who, key) {
                let t = d.transfers[i];
                if (t.kind, t.asset, t.amount) != (3, asset, amount) {
                    return Err(10);
                }
                if t.status == 4 {
                    return Err(if t.block == block { 0 } else { 10 });
                }
                if t.status != 1 || t.expires == 0 {
                    return Err(13);
                }
                if d.consumed(asset, block) {
                    return Err(15);
                }
                return Ok((ledger, t));
            }
            if h.closed(d, who, key).is_some() {
                return Err(10);
            }
            // Historical, unprepared payments have no guaranteed capacity.
            // Never repeat an avoidably expensive ledger read at the high-water mark.
            if d.consumed(asset, block) {
                return Err(15);
            }
            if let Some(id) = d.seat(who) {
                engine::bound(d, id, key)?;
            } else if d.count as usize == SEATS {
                return Err(7);
            }
            if d.moves as usize >= ORDINARY_MOVES {
                return Err(7);
            }
            Ok((
                ledger,
                Transfer {
                    kind: 3,
                    codec: ledger::CODEC_V1,
                    fee: FEE[asset as usize],
                    asset,
                    key,
                    amount,
                    destination: a.peer,
                    ..Default::default()
                },
            ))
        })
    });
    let (peer, t) = match candidate {
        Ok(pair) => pair,
        Err(c) => return c,
    };
    let Some(_lane) = Permit::history() else {
        return 7;
    };
    if !evidence::check(peer, who, t, block).await {
        return 15;
    }
    // A fallback claim cannot consume a subsequently prepared ticket.
    code(runtime::submit(&Action {
        when: api::time(),
        op: if t.expires != 0 { 17 } else { 9 },
        extra: t.created,
        ..a
    }))
}

#[cdk_rsx::dto]
pub struct Audit {
    pub valid: bool,
    pub revision: u64,
    pub unresolved: u16,
    pub pending_pushes: u16,
    pub asset: u8,
    pub actual: u128,
    pub liabilities: u128,
    pub locked: u128,
    pub fees: u128,
    pub exact: bool,
}
#[cdk_rsx::dto]
pub struct ReserveStatus {
    pub floor: u128,
    pub in_flight_debit: u128,
    pub frozen: bool,
    pub paused: bool,
    pub valid: bool,
    pub revision: u64,
    pub unresolved: u16,
    pub pending_pushes: u16,
    pub asset: u8,
    pub actual: u128,
    pub liabilities: u128,
    pub locked: u128,
    pub fees: u128,
    pub exact: bool,
}
fn totals(d: &Data, k: usize) -> (u128, u128, u128) {
    let fees = d.treasury[k] + d.vault[k];
    d.users[..d.count as usize]
        .iter()
        .fold((fees, 0, fees), |(liability, locked, fees), u| {
            (
                liability + u.free[k] + u.held[k] + u.locked[k],
                locked + u.locked[k],
                fees,
            )
        })
}
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn reserves(asset: u8) -> Audit {
    let r = observe(asset).await;
    Audit {
        valid: r.valid,
        revision: r.revision,
        unresolved: r.unresolved,
        pending_pushes: r.pending_pushes,
        asset: r.asset,
        actual: r.actual,
        liabilities: r.liabilities,
        locked: r.locked,
        fees: r.fees,
        exact: r.exact,
    }
}
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn reserve_status(asset: u8) -> ReserveStatus {
    observe(asset).await
}
async fn observe(asset: u8) -> ReserveStatus {
    let controller = api::msg_caller();
    let k = asset as usize;
    let mut out = ReserveStatus {
        floor: 0,
        in_flight_debit: 0,
        frozen: false,
        paused: false,
        valid: false,
        revision: 0,
        unresolved: 0,
        pending_pushes: 0,
        asset,
        actual: 0,
        liabilities: 0,
        locked: 0,
        fees: 0,
        exact: false,
    };
    // A trade, hold or cancellation conserves each ledger's total liabilities
    // and pending debit. Only movement on this asset invalidates this read.
    let Some((peer, stamp)) = root::read(|app| {
        let v = app.venue();
        v.inspect(|d| d.configured(asset).then(|| (d.ledger[k], v.movement(k))))
    }) else {
        return out;
    };
    let Some(_lane) = Permit::maintenance() else {
        return out;
    };
    let Some(balance) = ledger::balance(peer, api::canister_self()).await else {
        return out;
    };
    if !api::is_controller(&controller) {
        return out;
    }
    root::read(|app| {
        let v = app.venue();
        v.inspect_cash(|d, pool_cash| {
            let segregated = if k == 0 { pool_cash } else { 0 };
            let (wallet, locked, fees) = totals(d, k);
            let Some(liabilities) = wallet.checked_add(segregated) else {
                return;
            };
            let Some(floor) = engine::reserve_floor(d, asset)
                .ok()
                .and_then(|v| v.checked_add(segregated))
            else {
                return;
            };
            out.valid = d.ledger[k] == peer && v.movement(k) == stamp;
            out.revision = d.revision;
            for t in &d.transfers[..d.moves as usize] {
                if t.asset == asset {
                    out.unresolved += u16::from(matches!(t.status, 2 | 3));
                    out.pending_pushes += u16::from(t.kind == 3 && t.status == 1);
                }
            }
            out.floor = floor;
            out.in_flight_debit = liabilities - floor;
            out.liabilities = liabilities;
            out.locked = locked;
            out.fees = fees;
            out.actual = balance;
            out.exact = out.valid && balance == liabilities;
        })
    });
    if out.valid && balance < out.floor {
        // No await separates the second read and this exact-revision decision.
        let result = runtime::submit(&Action {
            asset,
            peer,
            amount: balance,
            index: out.revision,
            when: api::time(),
            ..Action::new(controller, 19, 0)
        });
        if code(result) != 0 {
            out.valid = false;
        }
    }
    root::read(|app| {
        let v = app.venue();
        v.inspect(|d| {
            out.paused = d.paused;
            out.frozen = v.frozen()[k];
            out.revision = d.revision;
        })
    });
    out
}

/// Explicit, ledger-backed repair. A failed or stale observation never lifts
/// a freeze. Even a successful repair leaves trading paused for review.
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn repair_reserve(asset: u8) -> u8 {
    let controller = api::msg_caller();
    let k = asset as usize;
    let Some((peer, revision)) =
        runtime::inspect(|d| d.configured(asset).then(|| (d.ledger[k], d.revision)))
    else {
        return 2;
    };
    if !root::read(|app| Ok(app.venue().frozen()[k])) {
        return 0;
    }
    let Some(_lane) = Permit::maintenance() else {
        return 7;
    };
    let Some(balance) = ledger::balance(peer, api::canister_self()).await else {
        return 16;
    };
    if !api::is_controller(&controller) {
        return 1;
    }
    code(runtime::submit(&Action {
        asset,
        peer,
        index: revision,
        amount: balance,
        when: api::time(),
        ..Action::new(controller, 22, 0)
    }))
}

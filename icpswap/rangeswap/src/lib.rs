//! RangeSwap local concentrated-liquidity pool. User requests use IC Wire,
//! external ledger calls use Candid, and private actions enter Rechain.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]
#![feature(arbitrary_self_types_pointers)]
mod activity;
mod admission;
mod amm;
mod book;
mod consent;
mod explain;
mod ledger;
mod liquidity;
mod management;
mod order_timer;
mod owner_history;
mod payout_timer;
mod positions;
mod recovery;
mod root;
mod workflows;

use book::{Action, Terms};
use cdk_rsx::{Principal, api};
use cdk_rsx_takt::{Key, Known, Phase};
use workflows::{Receipt, Ticket, payment, swap};

#[cdk_rsx::dto]
pub struct Intent {
    pub id: u64,
    pub route: u8,
    pub zero_for_one: bool,
    pub amount: u64,
    pub minimum: u64,
    pub partial: bool,
    pub fee0: u64,
    pub fee1: u64,
    pub expires: u64,
    pub subaccount: Vec<u8>,
}
#[cdk_rsx::dto]
pub struct Quote {
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
    pub tick: i32,
    pub residual: u64,
    pub net: u64,
    pub sqrt: Vec<u64>,
}
#[cdk_rsx::dto]
pub struct Balance {
    pub available0: u64,
    pub available1: u64,
    pub reserved0: u64,
    pub reserved1: u64,
    pub high: u64,
}
#[cdk_rsx::dto]
pub struct Metadata {
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub fee0: u64,
    pub fee1: u64,
    pub tick: i32,
    pub sqrt: Vec<u64>,
    pub growth0: Vec<u64>,
    pub growth1: Vec<u64>,
    pub inventory0: u64,
    pub inventory1: u64,
    pub records: u64,
    pub mode: u8,
}
#[cdk_rsx::dto]
#[derive(Default)]
pub struct Leg {
    pub state: u8,
    pub gross: u64,
    pub fee: u64,
    pub block: Option<u64>,
    pub execution: Option<u64>,
}
#[cdk_rsx::dto]
#[derive(Default)]
pub struct Status {
    pub id: u64,
    pub route: u8,
    pub zero_for_one: bool,
    pub requested: u64,
    pub partial: bool,
    pub expires: u64,
    pub subaccount: Vec<u8>,
    pub minimum: u64,
    pub decision: u8,
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
    pub tick: i32,
    pub settled: bool,
    pub funding: Leg,
    pub output: Leg,
    pub refund: Leg,
}

#[cfg(feature = "local-fixtures")]
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn configure(ledger0: Principal, ledger1: Principal, fee0: u64, fee1: u64) -> bool {
    let ledgers = [ledger0, ledger1];
    if ledgers.contains(&api::canister_self()) {
        return false;
    }
    root::with(|app| {
        Ok(app.book().record(
            app.history(),
            Action::Configure {
                ledgers,
                fees: [fee0, fee1],
            },
        )? == book::OK)
    })
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn set_mode(mode: u8) -> bool {
    root::with(|app| {
        Ok(app
            .book()
            .record(app.history(), Action::Mode(api::msg_caller(), mode))?
            == book::OK)
    })
}

#[cdk_rsx::query]
fn metadata() -> Metadata {
    root::read(|app| {
        let (l, f, mode, inventory) = app.book().config()?;
        let m = app.book().market()?;
        Ok(Metadata {
            ledger0: l[0],
            ledger1: l[1],
            fee0: f[0],
            fee1: f[1],
            tick: m.tick,
            sqrt: m.sqrt.to_vec(),
            growth0: m.growth0.to_vec(),
            growth1: m.growth1.to_vec(),
            inventory0: inventory[0],
            inventory1: inventory[1],
            records: app.history().stats(0)?.expect("pool history").next_index,
            mode,
        })
    })
}

#[cdk_rsx::query]
fn quote(zero_for_one: bool, amount: u64) -> Quote {
    root::read(|app| {
        let (_, fees, _, _) = app.book().config()?;
        let m = app.book().market()?;
        let fill = if amount <= 1_000_000_000_000 && app.book().can_quote(api::msg_caller())? {
            app.book().simulate(zero_for_one, amount)?
        } else {
            None
        }
        .unwrap_or(amm::Fill {
            next: m,
            ..Default::default()
        });
        Ok(Quote {
            used: fill.used,
            gross: fill.gross,
            fee: fill.fee,
            tick: fill.next.tick,
            residual: amount - fill.used,
            net: fill.gross.saturating_sub(fees[usize::from(zero_for_one)]),
            sqrt: fill.next.sqrt.to_vec(),
        })
    })
}

#[cdk_rsx::query]
fn balances() -> Balance {
    root::read(|app| app.book().balances(api::msg_caller()))
}

#[cdk_rsx::query]
fn staging_subaccount() -> Vec<u8> {
    ledger::staged(api::msg_caller()).to_vec()
}

#[cdk_rsx::update]
async fn submit(intent: Intent) -> u8 {
    if intent.route > book::WITHDRAW {
        return book::INVALID;
    }
    let custom = !intent.subaccount.is_empty();
    let sub = if custom {
        let Ok(sub) = intent.subaccount.try_into() else {
            return book::INVALID;
        };
        sub
    } else {
        [0; 32]
    };
    let terms = Terms {
        id: intent.id,
        route: intent.route,
        zero_for_one: intent.zero_for_one,
        amount: intent.amount,
        minimum: intent.minimum,
        partial: intent.partial,
        fees: [intent.fee0, intent.fee1],
        expires: intent.expires,
        custom,
        sub,
    };
    admission::admit(api::msg_caller(), terms).await
}

#[cdk_rsx::update]
async fn resume(id: u64) -> bool {
    if cdk_rsx::dispatch::is_paused() {
        return false;
    }
    let owner = api::msg_caller();
    let Some((row, ledgers)) = root::read(|app| {
        let Some(slot) = app.book().lookup(owner, id)? else {
            return Ok(None);
        };
        Ok(Some((app.book().row(slot)?, app.book().config()?.0)))
    }) else {
        return false;
    };
    // A BadFee cannot authorize new terms. A fresh fee read may only permit
    // the already agreed fee, and only for the same refusal generation.
    let mut confirmed = [0; 3];
    for i in [1, 2] {
        let p = row.legs[i];
        if p.state == book::FEE_HOLD
            && p.fee_refusals < book::MAX_FEE_REFUSALS
            && ledger::original_fee(ledgers[row.asset(i)], p.fee).await
        {
            confirmed[i] = p.fee_refusals;
        }
    }
    root::resume(owner, id, api::time(), confirmed)
}

#[cdk_rsx::query]
fn list_operations(after: u64, limit: u8) -> Vec<u64> {
    root::read(|app| app.book().ids(api::msg_caller(), after, limit))
}

fn blocked(p: book::Payment, funding: bool) -> Option<Key> {
    if p.state != book::SENT {
        return None;
    }
    root::read(|app| {
        macro_rules! key {
            ($engine:expr) => {{
                let Some(snapshot) = $engine.snapshot(p.execution)? else {
                    return Ok(None);
                };
                Ok(snapshot.nodes.iter().find_map(|node| {
                    if matches!(node.phase, Phase::Blocked(_)) && node.uncertain {
                        node.operation_key
                    } else {
                        None
                    }
                }))
            }};
        }
        if funding {
            key!(app.swaps())
        } else {
            key!(app.payments())
        }
    })
}

fn leg(p: book::Payment, funding: bool) -> Leg {
    Leg {
        state: if blocked(p, funding).is_some() {
            3
        } else {
            p.state
        },
        gross: p.gross,
        fee: p.fee,
        block: (p.state == book::PAID).then_some(p.block),
        execution: p.assigned.then_some(p.execution),
    }
}

#[cdk_rsx::query]
fn operation(id: u64) -> Status {
    let row = root::read(|app| {
        let Some(slot) = app.book().lookup(api::msg_caller(), id)? else {
            return Ok(None);
        };
        Ok(Some(app.book().row(slot)?))
    });
    row.map(status).unwrap_or_default()
}

fn status(r: book::Row) -> Status {
    Status {
        id: r.terms.id,
        route: r.terms.route,
        zero_for_one: r.terms.zero_for_one,
        requested: r.terms.amount,
        partial: r.terms.partial,
        expires: r.terms.expires,
        subaccount: if r.terms.custom {
            r.terms.sub.to_vec()
        } else {
            vec![]
        },
        minimum: r.terms.minimum,
        decision: r.decision,
        used: r.used,
        gross: r.gross,
        fee: r.fee,
        tick: r.tick,
        settled: r.settled(),
        funding: leg(r.legs[0], true),
        output: leg(r.legs[1], false),
        refund: leg(r.legs[2], false),
    }
}

#[cdk_rsx::update]
async fn reconcile(id: u64, leg: u8) -> bool {
    resolve(api::msg_caller(), id, leg, None, true).await
}

#[cdk_rsx::update]
async fn reconcile_at(id: u64, leg: u8, block: u64) -> bool {
    resolve(api::msg_caller(), id, leg, Some(block), true).await
}

#[cdk_rsx::update]
async fn verify_receipt(id: u64, leg: u8, block: u64) -> bool {
    resolve(api::msg_caller(), id, leg, Some(block), false).await
}

/// A controller may supply a public block number on behalf of an absent
/// owner. Neither the hint nor the controller can provide the outcome.
/// No account, amount, attempt or dispatch can change through this path.
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn assist_reconcile_at(owner: Principal, id: u64, leg: u8, block: u64) -> bool {
    resolve(owner, id, leg, Some(block), true).await
}

fn authorized_receipt(caller: Principal, owner: Principal) -> bool {
    caller != Principal::anonymous() && (caller == owner || api::is_controller(&caller))
}

async fn resolve(owner: Principal, id: u64, leg: u8, hint: Option<u64>, settle: bool) -> bool {
    resolve_operation(owner, id, leg, hint, settle, None).await
}

async fn resolve_operation(
    owner: Principal,
    id: u64,
    leg: u8,
    hint: Option<u64>,
    settle: bool,
    renewal: Option<bool>,
) -> bool {
    let caller = api::msg_caller();
    if leg > 2 || !authorized_receipt(caller, owner) {
        return false;
    }
    let Some((slot, p)) = root::read(|app| {
        let selected = match renewal {
            Some(zero) => app.book().renewal_lookup(owner, zero, id)?,
            None => app.book().lookup(owner, id)?,
        };
        let Some(slot) = selected else {
            return Ok(None);
        };
        Ok(Some((slot, app.book().row(slot)?.legs[leg as usize])))
    }) else {
        return false;
    };
    let key = blocked(p, leg == 0);
    if key.is_none() && (settle || p.state != book::PAID || Some(p.block) != hint) {
        return false;
    }
    let request = root::read(|app| app.book().transfer(slot, leg, root::source(), p.sent_at));
    let receipt = match hint {
        Some(block) => ledger::reconcile_at(request, block).await,
        None => ledger::reconcile(request).await,
    };
    let Some(block) = receipt else { return false };
    if !authorized_receipt(caller, owner) {
        return false;
    }
    if !settle {
        return true;
    }
    let Some(key) = key else { return false };
    if blocked(p, leg == 0) != Some(key) {
        return false;
    }
    let receipt = Receipt {
        ticket: Ticket { slot, leg },
        verdict: book::PAID,
        block,
    };
    root::with(|app| {
        if app.book().row(slot)?.legs[leg as usize] != p {
            return Ok(false);
        }
        let now = api::time();
        Ok(if leg == 0 {
            app.swaps()
                .resolve(
                    key,
                    Known::Ok(swap::generated::Progress::Evidence(receipt)),
                    now,
                )?
                .is_ok()
        } else {
            app.payments()
                .resolve(
                    key,
                    Known::Ok(payment::generated::Progress::Evidence(receipt)),
                    now,
                )?
                .is_ok()
        })
    })
}

//! A governance transfer can only consume realized issuance income, capped
//! by the ledger balance left after all user and passcode obligations.
//! Never accept caller-supplied balances or reissue an uncertain debit.
use crate::{Receipt, book::*, ledger, record, root};
use cdk_rsx::{Principal, api};

#[cdk_rsx::dto]
pub struct Holding {
    pub owner: Principal,
    pub free: u64,
    pub high: u64,
}
#[cdk_rsx::dto]
pub struct HistoryRow {
    pub owner: Principal,
    pub receipt: Receipt,
}
#[cdk_rsx::dto]
pub struct Revenue {
    pub free: u64,
    pub refundable: u64,
    pub earned: u64,
    pub paid: u64,
    pub pending: bool,
    pub revision: u16,
}
#[cdk_rsx::dto]
pub struct TreasuryReceipt {
    pub id: u64,
    pub recipient: Principal,
    pub gross: u64,
    pub fee: u64,
    pub balance: u64,
    pub time: u64,
    pub state: u8,
    pub block: Option<u64>,
}

#[cdk_rsx::query]
fn balances() -> Vec<Holding> {
    let caller = api::msg_caller();
    root::read(|a| a.book().accounts(caller))
        .into_iter()
        .map(|u| Holding {
            owner: u.owner,
            free: u.free,
            high: u.high,
        })
        .collect()
}
fn page(owner: Principal, kind: u8, after: u64, limit: u8) -> Vec<HistoryRow> {
    let caller = api::msg_caller();
    root::read(|a| a.book().filtered(caller, owner, kind, after, limit))
        .into_iter()
        .map(|r| HistoryRow {
            owner: r.owner,
            receipt: Receipt::of(r),
        })
        .collect()
}
#[cdk_rsx::query]
fn passcodes(owner: Principal, after: u64, limit: u8) -> Vec<HistoryRow> {
    page(owner, ISSUE, after, limit)
}
#[cdk_rsx::query]
fn creations(owner: Principal, after: u64, limit: u8) -> Vec<HistoryRow> {
    page(owner, CREATE, after, limit)
}

#[cdk_rsx::query]
fn revenue() -> Option<Revenue> {
    let caller = api::msg_caller();
    let t = root::read(|a| a.book().totals(caller)).ok()?;
    Some(Revenue {
        free: t.free,
        refundable: t.rights,
        earned: t.earned,
        paid: t.paid,
        pending: t.pending,
        revision: t.stamp,
    })
}

#[cdk_rsx::query]
fn treasury_status(id: u64) -> Option<TreasuryReceipt> {
    let caller = api::msg_caller();
    let p = root::read(|a| a.book().spent(caller, id))?;
    Some(TreasuryReceipt {
        id,
        recipient: p.recipient,
        gross: p.gross,
        fee: p.fee,
        balance: p.balance,
        time: p.time,
        state: p.state,
        block: (p.state == DONE).then_some(p.block),
    })
}

async fn prepare(
    caller: Principal,
    id: u64,
    recipient: Principal,
    gross: u64,
    fee: u64,
) -> Verdict<(Principal, Spend)> {
    if cdk_rsx::dispatch::is_paused() {
        return Err(BUSY);
    }
    let c = root::read(|a| a.book().metadata());
    if !valid(caller) || caller != c.governance {
        return Err(UNAUTHORIZED);
    }
    if recipient == api::canister_self() {
        return Err(INVALID);
    }
    let mut s = Spend {
        id,
        recipient,
        gross,
        fee,
        stamp: root::read(|a| a.book().stamp()),
        ..Spend::default()
    };
    // First check the next ID, earned revenue, and that no debit or credit
    // is in flight. Otherwise a stale balance could unlock another payment.
    root::read(|a| a.book().check_spend(caller, s, false))?;
    if ledger::current_fee(c.ledger).await != Some(fee) {
        return Err(DISABLED);
    }
    s.balance = ledger::vault_balance(c.ledger).await.ok_or(DISABLED)?;
    s.time = api::time();
    root::read(|a| a.book().check_spend(caller, s, true))?;
    Ok((c.ledger, s))
}
#[cdk_rsx::update]
async fn transfer_validate(id: u64, recipient: Principal, gross: u64, fee: u64) -> u8 {
    prepare(api::msg_caller(), id, recipient, gross, fee)
        .await
        .err()
        .unwrap_or(0)
}
#[cdk_rsx::update]
async fn transfer_surplus(id: u64, recipient: Principal, gross: u64, fee: u64) -> u8 {
    let caller = api::msg_caller();
    let (bank, s) = match prepare(caller, id, recipient, gross, fee).await {
        Ok(v) => v,
        Err(code) => return code,
    };
    let result = record(Action::Treasury(caller, s));
    if result != 0 {
        return result;
    }
    let transfer = s.transfer(api::canister_self(), bank);
    match ledger::send(transfer).await {
        ledger::Outcome::Paid(block) => record(Action::TreasuryReply(id, true, block)),
        ledger::Outcome::Unknown => 10,
        ledger::Outcome::Refused | ledger::Outcome::FeeChanged => {
            let code = record(Action::TreasuryReply(id, false, 0));
            if code == 0 { DISABLED } else { code }
        }
    }
}
#[cdk_rsx::update]
async fn reconcile_surplus(id: u64, block: Option<u64>) -> bool {
    let caller = api::msg_caller();
    let Some(s) = root::read(|a| a.book().spent(caller, id)) else {
        return false;
    };
    if s.state != PENDING {
        return false;
    }
    let bank = root::read(|a| a.book().metadata()).ledger;
    let transfer = s.transfer(api::canister_self(), bank);
    let Some(index) = (match block {
        Some(index) => ledger::reconcile_at(transfer, index).await,
        None => ledger::reconcile(transfer).await,
    }) else {
        return false;
    };
    record(Action::TreasuryReply(id, true, index)) == 0
}

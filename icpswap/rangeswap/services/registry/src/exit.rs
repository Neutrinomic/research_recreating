//! An owner chooses an independent terminal request once ordinary
//! withdrawals have definitively failed. Evidence never dispatches payment.
use crate::{book::*, ledger, record, root};
use cdk_rsx::{Principal, api};

#[cdk_rsx::dto]
pub struct ExitReceipt {
    pub code: u8,
    pub owner: Principal,
    pub sequence: u32,
    pub ledger: Principal,
    pub gross: u64,
    pub fee: u64,
    pub revision: u16,
    pub anchor: u64,
    pub expires: u64,
    pub state: u8,
    pub created: u64,
    pub resolved: u64,
    pub block: Option<u64>,
}

impl ExitReceipt {
    fn error(code: u8) -> Self {
        Self {
            code,
            owner: Principal::anonymous(),
            sequence: 0,
            ledger: Principal::anonymous(),
            gross: 0,
            fee: 0,
            revision: 0,
            anchor: 0,
            expires: 0,
            state: 0,
            created: 0,
            resolved: 0,
            block: None,
        }
    }

    fn from_row(row: ExitRow) -> Self {
        let q = row.terms;
        Self {
            code: 0,
            owner: q.owner,
            sequence: q.sequence,
            ledger: q.ledger,
            gross: q.gross,
            fee: q.fee,
            revision: q.revision,
            anchor: q.anchor,
            expires: q.expires,
            state: row.state,
            created: row.created,
            resolved: row.resolved,
            block: (row.state == DONE).then_some(row.block),
        }
    }
}

fn lookup(owner: Principal, sequence: u32) -> Option<ExitRow> {
    root::read(|a| a.book().exit_row(owner, sequence))
}
fn receipt(owner: Principal, sequence: u32) -> ExitReceipt {
    lookup(owner, sequence).map_or_else(|| ExitReceipt::error(MISSING), ExitReceipt::from_row)
}

#[cdk_rsx::query]
fn exit_receipt(sequence: u32) -> ExitReceipt {
    receipt(api::msg_caller(), sequence)
}

#[cdk_rsx::query]
fn exit_status() -> Option<crate::book::exit::ExitStatus> {
    let owner = api::msg_caller();
    let mut status = root::read(|a| a.book().exit_status(owner, api::time()))?;
    if cdk_rsx::dispatch::is_paused() {
        status.code = BUSY;
    }
    Some(status)
}

#[cdk_rsx::update]
#[expect(
    clippy::too_many_arguments,
    reason = "Explicit Wire fields bind the full signed recovery"
)]
async fn withdraw_exit(
    owner: Principal,
    sequence: u32,
    ledger: Principal,
    gross: u64,
    fee: u64,
    revision: u16,
    anchor: u64,
    expires: u64,
) -> ExitReceipt {
    let caller = api::msg_caller();
    if !valid(caller) || owner != caller {
        return ExitReceipt::error(UNAUTHORIZED);
    }
    let terms = ExitTerms {
        owner,
        sequence,
        ledger,
        gross,
        fee,
        revision,
        anchor,
        expires,
    };
    if let Some(old) = lookup(owner, sequence) {
        return if old.terms == terms {
            ExitReceipt::from_row(old)
        } else {
            ExitReceipt::error(CONFLICT)
        };
    }
    match record(Action::Exit(caller, terms, api::time())) {
        0 => {}
        REPLAY => return receipt(owner, sequence),
        code => return ExitReceipt::error(code),
    }
    let row = lookup(owner, sequence).expect("reserved exit");
    let transfer = row.transfer(api::canister_self());
    let verdict = match ledger::send(transfer).await {
        ledger::Outcome::Paid(block) => Some((true, block)),
        ledger::Outcome::Refused | ledger::Outcome::FeeChanged => Some((false, 0)),
        ledger::Outcome::Unknown => None,
    };
    if let Some((accepted, block)) = verdict {
        record(Action::ExitReply(
            owner,
            sequence,
            accepted,
            block,
            api::time(),
        ));
    }
    receipt(owner, sequence)
}

#[cdk_rsx::update]
async fn reconcile_exit(sequence: u32, block: Option<u64>) -> bool {
    let owner = api::msg_caller();
    if !valid(owner) || cdk_rsx::dispatch::is_paused() {
        return false;
    }
    let Some(row) = lookup(owner, sequence).filter(|r| r.state == PENDING) else {
        return false;
    };
    let transfer = row.transfer(api::canister_self());
    let evidence = match block {
        Some(i) => ledger::reconcile_at(transfer, i).await,
        None => ledger::reconcile(transfer).await,
    };
    evidence.is_some_and(|index| {
        record(Action::ExitReply(owner, sequence, true, index, api::time())) == 0
    })
}

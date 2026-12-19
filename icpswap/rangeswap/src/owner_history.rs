//! Project the caller's existing request rows. A page needs no ledger calls,
//! extra retained index, or reference to a still-live position.
use crate::{Status, book, positions, root};
use cdk_rsx::{Principal, api};

#[cdk_rsx::dto]
pub struct OperationEntry {
    pub status: Status,
    pub created: u64,
    /// Zero for ordinary routes. Liquidity commands have distinct opcodes.
    pub op: u8,
    pub position: u64,
    pub order: u64,
    /// Snapshot at commit, even if a later request closed the position.
    pub order_state: u8,
    pub automatic: bool,
    pub other: Option<Principal>,
    pub limit: Option<i32>,
}

#[cdk_rsx::dto]
pub struct OperationPage {
    pub owner: Principal,
    pub pool: Principal,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub high: u64,
    pub next: Option<u64>,
    pub rows: Vec<OperationEntry>,
}

pub(crate) fn entry(row: book::Row) -> OperationEntry {
    let cmd = row.command;
    OperationEntry {
        status: crate::status(row),
        created: row.created,
        op: cmd.op,
        position: row.position,
        order: row.order,
        order_state: row.order_state,
        automatic: cmd.op == positions::EXECUTE,
        other: (matches!(cmd.op, positions::APPROVE | positions::TRANSFER)
            && cmd.other != Principal::anonymous())
        .then_some(cmd.other),
        limit: (cmd.op == positions::PLACE).then_some(cmd.limit),
    }
}

#[cdk_rsx::query]
fn operation_page(after: u64, limit: u8) -> OperationPage {
    let owner = api::msg_caller();
    let ([ledger0, ledger1], high, rows) = root::read(|app| {
        let book = app.book();
        let ids = book.ids(owner, after, limit)?;
        let mut rows = Vec::with_capacity(ids.len());
        for id in ids {
            let slot = book.lookup(owner, id)?.expect("indexed request");
            rows.push(book.row(slot)?);
        }
        Ok((book.config()?.0, book.balances(owner)?.high, rows))
    });
    // The highest accepted request is retained. Gaps need no extra probe.
    let next = rows.last().map(|r| r.terms.id).filter(|id| *id < high);
    OperationPage {
        owner,
        pool: api::canister_self(),
        ledger0,
        ledger1,
        high,
        next,
        // status() can consult the workflow engine for uncertain calls.
        // Finish the book read first, just as operation(id) does.
        rows: rows.into_iter().map(entry).collect(),
    }
}

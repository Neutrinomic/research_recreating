//! The read model includes only durable decisions. Older unlinked
//! cancellations cannot supply the refused amount, rule or reason.
use super::Mem;
use crate::root;
use cdk_rsx::api;

#[cdk_rsx::dto]
pub(crate) struct ReplacementReceipt {
    pub code: u8,
    pub cancelled: bool,
    pub placed: bool,
    pub key: u64,
    pub rule: u8,
    pub old_key: u64,
    pub asset: u8,
    pub side: u8,
    pub amount: u128,
    pub price: u128,
    pub deadline_ns: u64,
    pub revision: u64,
    pub when_ns: u64,
}

pub(super) fn from_row(key: u64, r: &Mem::Replacement) -> ReplacementReceipt {
    ReplacementReceipt {
        code: r.code,
        cancelled: true,
        placed: r.code == 0,
        key,
        rule: r.rule,
        old_key: r.old_key,
        asset: r.asset,
        side: r.side,
        amount: r.amount,
        price: r.price,
        deadline_ns: r.deadline_ns,
        revision: r.revision,
        when_ns: r.when_ns,
    }
}

#[cdk_rsx::query]
fn replacement_receipt(key: u64) -> ReplacementReceipt {
    let who = api::msg_caller();
    let code = if !crate::allowed(who) {
        1
    } else if key == 0 {
        5
    } else {
        0
    };
    if code == 0
        && let Some(r) = root::read(|app| app.venue().replacement_receipt(who, key))
    {
        return r;
    }
    ReplacementReceipt {
        code,
        cancelled: false,
        placed: false,
        key,
        rule: 0,
        old_key: 0,
        asset: 0,
        side: 0,
        amount: 0,
        price: 0,
        deadline_ns: 0,
        revision: 0,
        when_ns: 0,
    }
}

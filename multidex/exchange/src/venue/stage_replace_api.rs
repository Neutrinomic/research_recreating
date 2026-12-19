//! The immutable decision is separate from the live status of the successor.
use super::{Action, Mem, Principal, View, engine, stage_replace};
use crate::{root, runtime};
use cdk_rsx::api;
use cdk_rsx_store::Access;

#[cdk_rsx::dto]
#[derive(Default)]
pub(crate) struct StageReplacementReceipt {
    pub code: u8,
    pub cancelled: bool,
    pub parked: bool,
    pub key: u64,
    pub rule: u8,
    pub old_key: u64,
    pub parent_id: u64,
    pub waiting: bool,
    pub asset: u8,
    pub side: u8,
    pub amount: u128,
    pub price: u128,
    pub epoch: u64,
    pub deadline_ns: u64,
    pub extended: bool,
    pub sequence: u64,
    pub revision: u64,
    pub when_ns: u64,
}

fn from_row(key: u64, r: &Mem::StageReplacement) -> StageReplacementReceipt {
    StageReplacementReceipt {
        code: r.code,
        cancelled: true,
        parked: r.code == 0,
        key,
        rule: r.rule,
        old_key: r.old_key,
        parent_id: r.parent_id,
        waiting: r.waiting,
        asset: r.asset,
        side: r.side,
        amount: r.amount,
        price: r.price,
        epoch: r.epoch,
        deadline_ns: r.deadline_ns,
        extended: r.extended,
        sequence: r.sequence,
        revision: r.revision,
        when_ns: r.when_ns,
    }
}

impl<A: Access> View<'_, A> {
    fn staged_decision(
        &self,
        who: Principal,
        key: u64,
        request: Option<&Action>,
    ) -> super::Result<Option<StageReplacementReceipt>> {
        let d = self.memory.read()?;
        Ok(d.economy
            .seat(who)
            .and_then(|owner| d.stage_replacements.get(&(owner, key)))
            .filter(|r| request.is_none_or(|a| stage_replace::same(r, a)))
            .map(|r| from_row(key, r)))
    }

    pub(crate) fn stage_replacement(
        &self,
        who: Principal,
        key: u64,
    ) -> super::Result<Option<StageReplacementReceipt>> {
        self.staged_decision(who, key, None)
    }
}

#[cdk_rsx::query]
fn stage_replacement(key: u64) -> StageReplacementReceipt {
    let who = api::msg_caller();
    let code = if !crate::allowed(who) {
        1
    } else if key == 0 {
        5
    } else {
        0
    };
    if code == 0
        && let Some(r) = root::read(|app| app.venue().stage_replacement(who, key))
    {
        return r;
    }
    StageReplacementReceipt {
        code,
        key,
        ..Default::default()
    }
}

#[cdk_rsx::update]
fn replace_with_stage(
    old_key: u64,
    parent_id: u64,
    waiting: bool,
    key: u64,
    asset: u8,
    side: u8,
    amount: u128,
    price: u128,
    epoch: u64,
    deadline_ns: u64,
    extended: bool,
) -> StageReplacementReceipt {
    let who = api::msg_caller();
    let refused = |code| StageReplacementReceipt {
        code,
        key,
        ..Default::default()
    };
    if !crate::allowed(who) {
        return refused(1);
    }
    let op = 42 + 2 * u8::from(!waiting) + u8::from(extended);
    let a = Action {
        index: old_key,
        target_amount: (u128::from(stage_replace::RULE) << 64) | u128::from(parent_id),
        target_price: u128::from(epoch),
        asset,
        side,
        amount,
        price,
        extra: deadline_ns,
        when: api::time(),
        ..Action::new(who, op, key)
    };
    let status = runtime::submit(&a);
    if !matches!(status, 0 | engine::REPLAY) {
        return refused(status);
    }
    let receipt = root::read(|app| app.venue().staged_decision(who, key, Some(&a)))
        .expect("missing staged replacement decision");
    assert!(receipt.cancelled);
    receipt
}

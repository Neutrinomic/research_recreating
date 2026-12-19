//! No client-supplied time, source or caller is authoritative. Both
//! replacement methods bind the reviewed test conversion by their identity.
use super::{Action, GuardReceipt, RULE, approve, engine, math, snapshot};
use crate::{
    maker::api::ReplaceResult, root, runtime, venue::stage_replace_api::StageReplacementReceipt,
};
use cdk_rsx::api;

#[cdk_rsx::dto]
#[derive(Default)]
pub(crate) struct GuardQuote {
    pub code: u8,
    pub rule: u8,
    pub asset: u8,
    pub side: u8,
    pub price: u128,
    pub epoch: u64,
    pub round: u64,
    pub mark: u128,
    pub touch: u128,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub source: u8,
    pub now_ns: u64,
    pub conversion: u8,
}

fn quote(r: &GuardReceipt, asset: u8, side: u8, price: u128, now_ns: u64) -> GuardQuote {
    GuardQuote {
        code: math::band(side, price, r.mark, r.touch),
        rule: RULE,
        asset,
        side,
        price,
        epoch: r.epoch,
        round: r.round,
        mark: r.mark,
        touch: r.touch,
        observed_ns: r.observed_ns,
        applied_ns: r.applied_ns,
        source: r.source,
        now_ns,
        conversion: 1,
    }
}

#[cdk_rsx::update]
fn enable_test_price_guard(epoch: u64) -> u8 {
    let who = api::msg_caller();
    if !api::is_controller(&who) {
        return 1;
    }
    crate::code(runtime::submit(&Action {
        when: api::time(),
        index: epoch,
        ..Action::new(who, super::ENABLE, 0)
    }))
}

#[cdk_rsx::query]
fn price_guard(asset: u8, side: u8, price: u128) -> GuardQuote {
    let now_ns = api::time();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        let empty = GuardQuote {
            asset,
            side,
            price,
            now_ns,
            ..Default::default()
        };
        if d.guard_revision == 0 {
            return Ok(empty);
        }
        let (epoch, markets) = v.references()?;
        Ok(
            match snapshot(&d, epoch, &markets, asset, side, now_ns, v.due(now_ns)?) {
                Ok(r) => quote(&r, asset, side, price, now_ns),
                Err(code) => GuardQuote {
                    rule: RULE,
                    conversion: 1,
                    epoch,
                    code,
                    ..empty
                },
            },
        )
    })
}

#[cdk_rsx::query]
fn guard_evidence(key: u64) -> GuardQuote {
    let who = api::msg_caller();
    if !crate::allowed(who) || key == 0 {
        return GuardQuote {
            code: if crate::allowed(who) { 5 } else { 1 },
            ..Default::default()
        };
    }
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        let Some(id) = d.economy.seat(who).map(|owner| (owner, key)) else {
            return Ok(GuardQuote::default());
        };
        let Some(r) = d.guard_receipts.get(&id) else {
            return Ok(GuardQuote::default());
        };
        if let Some(t) = d.replacements.get(&id) {
            return Ok(quote(r, t.asset, t.side, t.price, t.when_ns));
        }
        let t = d
            .stage_replacements
            .get(&id)
            .expect("missing guarded replacement");
        Ok(quote(r, t.asset, t.side, t.price, t.when_ns))
    })
}

#[cdk_rsx::update]
fn replace_guarded(
    old_key: u64,
    key: u64,
    asset: u8,
    side: u8,
    amount: u128,
    price: u128,
    deadline_ns: u64,
    epoch: u64,
    round: u64,
    mark: u128,
    touch: u128,
) -> ReplaceResult {
    let who = api::msg_caller();
    let refuse = |code| ReplaceResult {
        code,
        cancelled: false,
        placed: false,
    };
    if !crate::allowed(who) {
        return refuse(1);
    }
    let mut a = Action {
        asset,
        side,
        amount,
        price,
        extra: deadline_ns,
        index: old_key,
        when: api::time(),
        ..Action::new(who, 41, key)
    };
    approve(&mut a, epoch, round, mark, touch);
    let status = runtime::submit(&a);
    if !matches!(status, 0 | engine::REPLAY) {
        return refuse(status);
    }
    let receipt = root::read(|app| app.venue().replacement_receipt(who, key))
        .expect("missing guarded replacement");
    assert_eq!(receipt.rule, RULE);
    ReplaceResult {
        code: receipt.code,
        cancelled: receipt.cancelled,
        placed: receipt.placed,
    }
}

#[cdk_rsx::update]
fn replace_with_stage_guarded(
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
    round: u64,
    mark: u128,
    touch: u128,
) -> StageReplacementReceipt {
    let who = api::msg_caller();
    let refuse = |code| StageReplacementReceipt {
        code,
        key,
        ..Default::default()
    };
    if !crate::allowed(who) {
        return refuse(1);
    }
    let op = 42 + 2 * u8::from(!waiting) + u8::from(extended);
    let mut a = Action {
        asset,
        side,
        amount,
        price,
        extra: deadline_ns,
        index: old_key,
        when: api::time(),
        target_amount: u128::from(parent_id),
        ..Action::new(who, op, key)
    };
    approve(&mut a, epoch, round, mark, touch);
    let status = runtime::submit(&a);
    if !matches!(status, 0 | engine::REPLAY) {
        return refuse(status);
    }
    let receipt = root::read(|app| app.venue().stage_replacement(who, key))
        .expect("missing guarded stage decision");
    assert!(receipt.cancelled);
    assert_eq!(receipt.rule, RULE);
    receipt
}

//! Synchronous maker instructions. Never await between items or between
//! cancelling the original and attempting the replacement.
use crate::{Action, allowed, code, engine::REPLAY, request, root, runtime};
use cdk_rsx::{Principal, api};

#[cdk_rsx::dto]
pub struct MakerState {
    pub generation: u64,
    pub seconds: u32,
    pub cutoff_ns: u64,
    pub fired_ns: u64,
    pub through: u64,
    pub now_ns: u64,
}

#[cdk_rsx::query]
fn maker_state() -> MakerState {
    let who = api::msg_caller();
    root::read(|app| {
        let v = app.venue();
        let c = v.control(who)?;
        v.inspect_archive(|_, h| MakerState {
            generation: c.generation,
            seconds: c.seconds,
            cutoff_ns: c.cutoff_ns,
            fired_ns: c.fired_ns,
            through: h.head,
            now_ns: api::time(),
        })
    })
}

#[cdk_rsx::update]
fn cancel_after(generation: u64, seconds: Option<u32>) -> u8 {
    request(Action {
        index: generation,
        side: u8::from(seconds.is_some()),
        extra: seconds.unwrap_or_default().into(),
        ..Action::new(api::msg_caller(), 23, 0)
    })
}

#[cdk_rsx::dto]
pub struct MakerLimit {
    pub key: u64,
    pub asset: u8,
    pub side: u8,
    pub amount: u128,
    pub price: u128,
    pub post_only: bool,
    pub deadline_ns: u64,
}

#[cdk_rsx::update]
fn maker_batch(items: Vec<MakerLimit>) -> Vec<u8> {
    let who = api::msg_caller();
    if !allowed(who) {
        return vec![1; items.len()];
    }
    if items.len() > 32 {
        return vec![5; items.len()];
    }
    let when = api::time();
    items
        .into_iter()
        .map(|item| {
            code(runtime::submit(&Action {
                asset: item.asset,
                side: item.side,
                when,
                amount: item.amount,
                price: item.price,
                extra: item.deadline_ns,
                ..Action::new(who, if item.post_only { 14 } else { 10 }, item.key)
            }))
        })
        .collect()
}

#[cdk_rsx::dto]
pub struct CancelResult {
    pub code: u8,
    pub count: u16,
}

fn expire(now: u64) -> u8 {
    root::with(|app| app.venue().sweep(app.history(), now))
}

#[cdk_rsx::update]
fn cancel_orders(asset: u8, through: u64) -> CancelResult {
    let who = api::msg_caller();
    let when = api::time();
    let mut result = CancelResult { code: 1, count: 0 };
    if !allowed(who) {
        return result;
    }
    result.code = expire(when);
    if result.code != 0 {
        return result;
    }
    let a = Action {
        asset,
        index: through,
        when,
        ..Action::new(who, 26, 0)
    };
    let count = root::read(|app| {
        app.venue().inspect_archive(|d, h| {
            let mut local = a;
            local.index = h.local_cutoff(d, through)?;
            d.cancel_count(&local)
        })
    });
    match count {
        Err(err) => result.code = err,
        Ok(0) => (),
        Ok(n) => {
            result.code = runtime::submit(&a);
            if result.code == 0 {
                result.count = n;
            }
        }
    }
    result
}

#[cdk_rsx::dto]
pub struct ReplaceResult {
    pub code: u8,
    pub cancelled: bool,
    pub placed: bool,
}

fn replace(who: Principal, old: u64, mut a: Action) -> ReplaceResult {
    use crate::venue::replacement::{REPLACE, RULE};
    let refused = |code| ReplaceResult {
        code,
        cancelled: false,
        placed: false,
    };
    let saved = || root::read(|app| app.venue().replacement_receipt(who, a.key));
    // Replays precede expiry, maker renewal, stage barriers and repricing.
    if let Some(r) = saved() {
        if r.rule != 1
            || (r.old_key, r.amount, r.price, r.deadline_ns) != (old, a.amount, a.price, a.extra)
        {
            return refused(10);
        }
        return ReplaceResult {
            code: r.code,
            cancelled: r.cancelled,
            placed: r.placed,
        };
    }
    a.index = old;
    // Before the combined record, only linked successes are identifiable.
    match root::read(|app| app.venue().previous_replacement(&a)) {
        Ok(true) => {
            return ReplaceResult {
                code: 0,
                cancelled: true,
                placed: true,
            };
        }
        Err(code) => return refused(code),
        Ok(false) => (),
    }
    let terms = root::read(|app| {
        let v = app.venue();
        if v.has_stage(who, a.key)?
            || v.replacement_key(who, a.key)?
            || v.sealed(who, a.key)?
            || v.pool_key(who, a.key)?
            || v.retired(who, a.key).is_some()
        {
            return Ok(Err(10));
        }
        v.inspect_archive(|d, h| {
            if h.closed(d, who, a.key).is_some() {
                return Err(10);
            }
            if h.closed(d, who, old).is_some() {
                return Err(13);
            }
            d.replacement(who, old, a.key)
        })
    });
    (a.asset, a.side) = match terms {
        Ok(pair) => pair,
        Err(code) => return refused(code),
    };
    a.op = REPLACE;
    a.target_price = u128::from(RULE);
    let status = runtime::submit(&a);
    if !matches!(status, 0 | REPLAY) {
        return refused(status);
    }
    // A reply inconsistent with the committed result must trap this IC turn.
    let receipt = saved().expect("missing replacement receipt");
    assert_eq!(
        (
            receipt.old_key,
            receipt.amount,
            receipt.price,
            receipt.deadline_ns
        ),
        (old, a.amount, a.price, a.extra)
    );
    ReplaceResult {
        code: receipt.code,
        cancelled: receipt.cancelled,
        placed: receipt.placed,
    }
}

#[cdk_rsx::update]
fn replace_order(
    old_key: u64,
    key: u64,
    amount: u128,
    price: u128,
    deadline_ns: u64,
) -> ReplaceResult {
    let who = api::msg_caller();
    if !allowed(who) {
        return ReplaceResult {
            code: 1,
            cancelled: false,
            placed: false,
        };
    }
    replace(
        who,
        old_key,
        Action {
            when: api::time(),
            amount,
            price,
            extra: deadline_ns,
            ..Action::new(who, 10, key)
        },
    )
}

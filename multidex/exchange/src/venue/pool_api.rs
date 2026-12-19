//! Caller-private collateral registry. Each update returns its original
//! post-decision balances, including when retried after later activity.
use super::{Action, Mem, Principal, pool};
use crate::{engine, root};
use cdk_rsx::api;

#[cdk_rsx::dto]
pub struct PoolRow {
    pub pool_id: u64,
    pub name: String,
    pub isolated: bool,
    pub cash: u128,
    pub revision: u64,
}
#[cdk_rsx::dto]
pub struct PoolAccount {
    pub code: u8,
    pub revision: u64,
    pub free: u128,
    pub held: u128,
    pub locked: u128,
    pub cash: u128,
    pub pools: Vec<PoolRow>,
}
#[cdk_rsx::dto]
pub struct PoolReceipt {
    pub code: u8,
    pub op: u8,
    pub key: u64,
    pub pool_id: u64,
    pub name: String,
    pub isolated: bool,
    pub amount: u128,
    pub wallet_after: u128,
    pub cash_after: u128,
    pub revision: u64,
    pub when_ns: u64,
}
fn empty(key: u64, code: u8) -> PoolReceipt {
    PoolReceipt {
        code,
        op: 0,
        key,
        pool_id: 0,
        name: String::new(),
        isolated: false,
        amount: 0,
        wallet_after: 0,
        cash_after: 0,
        revision: 0,
        when_ns: 0,
    }
}
fn text(p: &Mem::Pool) -> String {
    pool::name(p).expect("validated pool name").to_owned()
}

fn account(data: &Mem::Data, who: Principal, allowed: bool) -> PoolAccount {
    let mut result = PoolAccount {
        code: u8::from(!allowed),
        revision: 0,
        free: 0,
        held: 0,
        locked: 0,
        cash: 0,
        pools: Vec::new(),
    };
    if !allowed {
        return result;
    }
    let d = &data.economy;
    let Some(owner) = d.seat(who) else {
        return result;
    };
    let u = d.user(owner);
    result.revision = d.revision;
    result.free = u.free[0];
    result.held = u.held[0];
    result.locked = u.locked[0];
    for ordinal in 1..=data.pool_counts[usize::from(owner - 1)] {
        let id = *data.pool_ids.get(&(owner, ordinal)).expect("pool ordinal");
        let p = data.pools.get(&id).expect("registered pool");
        assert_eq!(owner, p.owner);
        result.cash = result.cash.checked_add(p.cash).expect("pool balance");
        result.pools.push(PoolRow {
            pool_id: id,
            name: text(p),
            isolated: p.isolated,
            cash: p.cash,
            revision: p.revision,
        });
    }
    result
}
#[cdk_rsx::query]
fn pool_account() -> PoolAccount {
    let who = api::msg_caller();
    root::read(|app| {
        Ok(account(
            &*app.venue().memory.read()?,
            who,
            crate::allowed(who),
        ))
    })
}
fn lookup(who: Principal, key: u64) -> PoolReceipt {
    if !crate::allowed(who) {
        return empty(key, 1);
    }
    if key == 0 {
        return empty(key, 5);
    }
    root::read(|app| {
        let v = app.venue();
        let data = v.memory.read()?;
        let Some(owner) = data.economy.seat(who) else {
            return Ok(empty(key, 0));
        };
        let Some(r) = data.pool_keys.get(&(owner, key)) else {
            let conflict = pool::occupied(&data, owner, key) || v.retired(who, key).is_some();
            return Ok(empty(key, if conflict { 10 } else { 0 }));
        };
        if r.op == 4 {
            return Ok(PoolReceipt {
                op: 4,
                revision: r.revision,
                when_ns: r.when_ns,
                ..empty(key, 0)
            });
        }
        let p = data.pools.get(&r.pool_id).expect("registered pool");
        assert_eq!(owner, p.owner);
        Ok(PoolReceipt {
            code: 0,
            op: r.op,
            key,
            pool_id: r.pool_id,
            name: text(p),
            isolated: p.isolated,
            amount: r.amount,
            wallet_after: r.wallet_after,
            cash_after: r.cash_after,
            revision: r.revision,
            when_ns: r.when_ns,
        })
    })
}
#[cdk_rsx::query]
fn pool_receipt(key: u64) -> PoolReceipt {
    lookup(api::msg_caller(), key)
}

fn commit(a: Action, label: Option<&str>) -> PoolReceipt {
    if !crate::allowed(a.who) || a.who != api::msg_caller() {
        return empty(a.key, 1);
    }
    let result = match label {
        Some(name) => root::with(|app| app.venue().create_named(app.history(), a, name)),
        None => crate::runtime::submit(&a),
    };
    if !matches!(result, 0 | engine::REPLAY) {
        return empty(a.key, result);
    }
    // No await separates the decision and the receipt. Trap on a missing
    // postcondition so even a failure during read-back cannot leak a debit.
    let receipt = lookup(a.who, a.key);
    assert_eq!(
        (receipt.code, receipt.op, receipt.amount),
        (0, a.op - pool::CREATE + 1, a.amount)
    );
    if let Some(name) = label {
        assert_eq!(receipt.name, name);
        assert_eq!(receipt.isolated, a.side == 1);
    } else {
        assert_eq!(receipt.pool_id, a.index);
    }
    receipt
}

#[cdk_rsx::update]
fn create_pool(key: u64, name: String, isolated: bool) -> PoolReceipt {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return empty(key, 1);
    }
    match pool::creation(who, key, &name, isolated, api::time()) {
        Ok(a) => commit(a, Some(&name)),
        Err(code) => empty(key, code),
    }
}
fn move_cash(op: u8, key: u64, pool_id: u64, amount: u128) -> PoolReceipt {
    commit(
        Action {
            when: api::time(),
            amount,
            index: pool_id,
            ..Action::new(api::msg_caller(), op, key)
        },
        None,
    )
}
#[cdk_rsx::update]
fn fund_pool(key: u64, pool_id: u64, amount: u128) -> PoolReceipt {
    move_cash(pool::FUND, key, pool_id, amount)
}
#[cdk_rsx::update]
fn return_pool_cash(key: u64, pool_id: u64, amount: u128) -> PoolReceipt {
    move_cash(pool::RETURN, key, pool_id, amount)
}

// Synchronous lookup and decision share one IC message. A previous commit
// wins even when paused, after a lost reply, or at the admission limit.
#[cdk_rsx::update]
fn close_unused_pool_key(key: u64) -> PoolReceipt {
    let who = api::msg_caller();
    let existing = lookup(who, key);
    if existing.code != 0 || existing.op != 0 {
        return existing;
    }
    let code = crate::request(Action::new(who, pool::CLOSE, key));
    if code != 0 {
        return empty(key, code);
    }
    let receipt = lookup(who, key);
    assert_eq!((receipt.code, receipt.op), (0, 4));
    receipt
}

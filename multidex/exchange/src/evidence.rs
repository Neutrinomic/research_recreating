//! Local fixture only. Trust the configured ledger's replicated response and
//! its listed archive. The caller supplies an index, never a block or callback.
use crate::{
    ledger, runtime,
    state::{ASSETS, Transfer},
};
use cdk_rsx::{Principal, api};
use reader::Value;

mod reader;
mod recovery;
pub(crate) use recovery::{Scan, scan};
pub(crate) const PAGE: u64 = 8;
#[cfg(test)]
mod tests;

fn supported(tx: &Transfer) -> bool {
    tx.codec == ledger::CODEC_V1 && usize::from(tx.asset) < ASSETS
}

fn pinned(ledger: Principal, asset: u8) -> bool {
    runtime::inspect(|d| d.ledger.get(asset as usize) == Some(&ledger))
}

pub(crate) async fn check(ledger: Principal, who: Principal, tx: Transfer, block: u64) -> bool {
    let reserve = api::canister_self();
    if !reader::canister(ledger, reserve)
        || who == Principal::anonymous()
        || who == Principal::management_canister()
        || who == reserve
        || tx.key == 0
        || tx.amount == 0
        || !supported(&tx)
        || !(1..=3).contains(&tx.kind)
        || !pinned(ledger, tx.asset)
    {
        return false;
    }
    let Some(value) = reader::read(ledger, reserve, block).await else {
        return false;
    };
    pinned(ledger, tx.asset) && matches_transfer(&value, block, reserve, who, &tx)
}

fn field<'a>(map: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    map.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn account(owner: Principal, subaccount: Option<[u8; 32]>) -> Value {
    let mut fields = vec![Value::Blob(owner.as_slice().to_vec())];
    if let Some(sub) = subaccount {
        fields.push(Value::Blob(sub.to_vec()));
    }
    Value::Array(fields)
}

fn timestamp(value: Option<&Value>) -> Option<u64> {
    match value {
        Some(Value::Nat(n)) => u64::try_from(*n).ok().filter(|n| *n > 0),
        _ => None,
    }
}

// The pinned ledger uses the legacy transfer form without a top-level
// btype. Check every required key and the exact field counts. This rejects
// duplicate keys, extra operation fields and partially decoded accounts.
fn matches_transfer(
    value: &Value,
    id: u64,
    reserve: Principal,
    who: Principal,
    tx: &Transfer,
) -> bool {
    if !supported(tx) {
        return false;
    }
    let Value::Map(block) = value else {
        return false;
    };
    let Some(Value::Map(fields)) = field(block, "tx") else {
        return false;
    };
    let parent = match (id, field(block, "phash")) {
        (0, None) => true,
        (1.., Some(Value::Blob(hash))) => hash.len() == 32,
        _ => false,
    };
    if !parent || block.len() != 2 + usize::from(id != 0) || timestamp(field(block, "ts")).is_none()
    {
        return false;
    }
    let (from, to) = match tx.kind {
        1 | 3 if tx.destination == reserve => (who, tx.destination),
        2 if tx.destination == who => (reserve, tx.destination),
        _ => return false,
    };
    let Some(created) = timestamp(field(fields, "ts")) else {
        return false;
    };
    // An unprepared push predates its claim, so the claim time cannot be
    // compared to the payer's created_at_time. A prepared push, pull or
    // payout has a recorded timestamp that must match exactly.
    fields.len() == 7 + usize::from(tx.kind == 1)
        && ((tx.kind == 3 && tx.expires == 0) || created == tx.created)
        && matches!(field(fields, "op"), Some(Value::Text(op)) if op == "xfer")
        && field(fields, "amt") == Some(&Value::Nat(tx.amount))
        // A fee schedule change cannot alter an outstanding request.
        && field(fields, "fee") == Some(&Value::Nat(tx.fee))
        && field(fields, "memo") == Some(&Value::Blob(ledger::memo(tx.key)))
        && field(fields, "from") == Some(&account(from, None))
        && field(fields, "to") == Some(&account(to, None))
        && match (tx.kind, field(fields, "spender")) {
            (1, Some(spender)) => *spender == account(reserve, Some(ledger::spender(tx.key))),
            (2 | 3, None) => true,
            _ => false,
        }
}

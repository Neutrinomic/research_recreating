//! An invalid or ambiguous row blocks absence. A failed positive match
//! alone never establishes that the transaction was unrelated.
use super::{PAGE, Value, account, field, matches_transfer, pinned, reader, supported, timestamp};
use crate::{ledger, state::Transfer};
use cdk_rsx::{Principal, api};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Scan {
    Found(u64),
    Progress { next: u64, tip: u64 },
}

type Fields = [(String, Value)];

fn unique(fields: &Fields, max: usize) -> bool {
    fields.len() <= max
        && fields
            .iter()
            .enumerate()
            .all(|(i, (key, _))| field(&fields[..i], key).is_none())
}

fn valid_account(v: &Value) -> bool {
    let Value::Array(parts) = v else { return false };
    match parts.as_slice() {
        [Value::Blob(owner)] => owner.len() <= 29,
        [Value::Blob(owner), Value::Blob(sub)] => owner.len() <= 29 && sub.len() == 32,
        _ => false,
    }
}

// Accept the pinned fixture's transfer, issuance, burn and approval maps.
// Optional fee, time and memo fields may be absent on other users' requests.
fn transaction(row: &Value, id: u64) -> Option<&Fields> {
    let Value::Map(block) = row else { return None };
    if !unique(block, 4) || timestamp(field(block, "ts")).is_none() {
        return None;
    }
    match (id, field(block, "phash")) {
        (0, None) => (),
        (1.., Some(Value::Blob(hash))) if hash.len() == 32 => (),
        _ => return None,
    }
    let top_fee = field(block, "fee");
    if !matches!(top_fee, None | Some(Value::Nat(_)))
        || block.len() != 2 + usize::from(id != 0) + usize::from(top_fee.is_some())
    {
        return None;
    }
    let Value::Map(tx) = field(block, "tx")? else {
        return None;
    };
    if !unique(tx, 10) || !matches!(field(tx, "amt")?, Value::Nat(_)) {
        return None;
    }
    let Value::Text(op) = field(tx, "op")? else {
        return None;
    };
    let op = op.as_str();
    let required = match op {
        "mint" => &["to"][..],
        "burn" => &["from"][..],
        "approve" => &["from", "spender"][..],
        "xfer" => &["from", "to"][..],
        _ => return None,
    };
    for key in required {
        field(tx, key)?;
    }
    // With an omitted transfer fee this ledger records the effective fee
    // on the enclosing block. An explicit fee belongs to the transaction.
    let fees = usize::from(top_fee.is_some()) + usize::from(field(tx, "fee").is_some());
    if fees != usize::from(matches!(op, "xfer" | "approve")) {
        return None;
    }
    for (key, v) in tx {
        let valid = match key.as_str() {
            "op" | "amt" => true,
            "to" => matches!(op, "xfer" | "mint") && valid_account(v),
            "from" => op != "mint" && valid_account(v),
            "spender" => op != "mint" && valid_account(v),
            "memo" => matches!(v, Value::Blob(m) if m.len() <= 32),
            "fee" => matches!(v, Value::Nat(_)),
            "ts" => timestamp(Some(v)).is_some(),
            "expires_at" => op == "approve" && timestamp(Some(v)).is_some(),
            "expected_allowance" => op == "approve" && matches!(v, Value::Nat(_)),
            _ => false,
        };
        if !valid {
            return None;
        }
    }
    Some(tx)
}

fn unrelated(fields: &Fields, reserve: Principal, who: Principal, tx: &Transfer) -> bool {
    let (from, to) = if tx.kind == 1 {
        (who, reserve)
    } else {
        (reserve, who)
    };
    // transaction() validated both accounts. V1 sends use default accounts,
    // so only a nonzero subaccount proves a different account for this owner.
    let different_account = |name, owner: Principal| {
        let Some(Value::Array(a)) = field(fields, name) else {
            return false;
        };
        matches!(a.first(), Some(Value::Blob(b)) if b.as_slice() != owner.as_slice())
            || matches!(a.get(1), Some(Value::Blob(sub)) if sub.iter().any(|b| *b != 0))
    };
    // The pinned ledger (cf41372e, icrc1/ledger/src/main.rs, lines 612–668)
    // always records a spender for transfer_from. An unlabelled, undated
    // direct payment cannot be a pull. Keep partial V1 evidence ambiguous.
    let plain_direct = tx.kind == 1
        && field(fields, "spender").is_none()
        && field(fields, "memo").is_none()
        && field(fields, "ts").is_none();
    !matches!(field(fields, "op"), Some(Value::Text(op)) if op == "xfer")
        || plain_direct
        || different_account("from", from)
        || different_account("to", to)
        || field(fields, "amt") != Some(&Value::Nat(tx.amount))
        || field(fields, "memo").is_some_and(|v| *v != Value::Blob(ledger::memo(tx.key)))
        || field(fields, "ts").is_some_and(|v| *v != Value::Nat(tx.created.into()))
        || field(fields, "spender")
            .is_some_and(|v| tx.kind != 1 || *v != account(reserve, Some(ledger::spender(tx.key))))
}

fn classify(
    rows: &[Value],
    cursor: u64,
    tip: u64,
    reserve: Principal,
    who: Principal,
    tx: &Transfer,
) -> Option<Scan> {
    let count = PAGE.min(tip.checked_sub(cursor)?);
    if rows.len() != count as usize
        || !supported(tx)
        || tx.created == 0
        || tx.destination
            != match tx.kind {
                1 => reserve,
                2 => who,
                _ => return None,
            }
    {
        return None;
    }
    let mut found = None;
    for (i, row) in rows.iter().enumerate() {
        let id = cursor + i as u64;
        let fields = transaction(row, id)?;
        if matches_transfer(row, id, reserve, who, tx) {
            if found.replace(id).is_some() {
                return None;
            }
        } else if !unrelated(fields, reserve, who, tx) {
            return None;
        }
    }
    Some(match found {
        Some(id) => Scan::Found(id),
        None => Scan::Progress {
            next: cursor + count,
            tip,
        },
    })
}

// The caller closes the send path and rechecks the saved transfer and
// cursor before committing either a page or the final absence decision.
pub(crate) async fn scan(
    ledger: Principal,
    who: Principal,
    tx: Transfer,
    cursor: u64,
    limit: Option<u64>,
) -> Option<Scan> {
    let reserve = api::canister_self();
    if !reader::canister(ledger, reserve)
        || who == Principal::anonymous()
        || who == Principal::management_canister()
        || who == reserve
        || tx.key == 0
        || tx.amount == 0
        || !matches!(tx.kind, 1 | 2)
        || !supported(&tx)
        || !pinned(ledger, tx.asset)
    {
        return None;
    }
    let (tip, rows) = reader::fetch(ledger, reserve, cursor, limit).await?;
    if !pinned(ledger, tx.asset) {
        return None;
    }
    classify(&rows, cursor, tip, reserve, who, &tx)
}

#[cfg(test)]
mod tests;

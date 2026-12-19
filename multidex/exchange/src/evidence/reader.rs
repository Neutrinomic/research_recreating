use crate::ledger;
use candid::{CandidType, Deserialize, Principal, encode_one};

const BLOCKS: &str = "icrc3_get_blocks";

mod window;
pub(super) use window::fetch;

// Candid u128 and i128 have wire types nat and int, respectively. A
// number larger than the local representation fails decoding.
#[derive(CandidType, Deserialize, PartialEq, Eq, Debug)]
pub(super) enum Value {
    Blob(Vec<u8>),
    Text(String),
    Nat(u128),
    Int(i128),
    Array(Vec<Value>),
    Map(Vec<(String, Value)>),
}

#[derive(CandidType, Deserialize, PartialEq, Eq)]
struct Range {
    start: u128,
    length: u128,
}

#[derive(CandidType, Deserialize)]
struct Block {
    id: u128,
    block: Value,
}

candid::define_function!(Callback : (Vec<Range>) -> (Page) query);

#[derive(CandidType, Deserialize)]
struct Route {
    args: Vec<Range>,
    callback: Callback,
}

#[derive(CandidType, Deserialize)]
struct Page {
    log_length: u128,
    blocks: Vec<Block>,
    archived_blocks: Vec<Route>,
}

#[derive(CandidType)]
struct Archives {
    from: Option<Principal>,
}

#[derive(CandidType, Deserialize)]
struct Archive {
    canister_id: Principal,
    start: u128,
    end: u128,
}

pub(super) fn canister(id: Principal, reserve: Principal) -> bool {
    id.as_slice().last() == Some(&1) && id != reserve
}

fn route(page: &Page, ledger: Principal, reserve: Principal, id: u128) -> Option<Principal> {
    let [route] = page.archived_blocks.as_slice() else {
        return None;
    };
    (page.blocks.is_empty()
        && route.args
            == [Range {
                start: id,
                length: 1,
            }])
    .then_some(())?;
    callback(route, ledger, reserve)
}

fn callback(route: &Route, ledger: Principal, reserve: Principal) -> Option<Principal> {
    let target = &route.callback.0;
    (target.method == BLOCKS && target.principal != ledger && canister(target.principal, reserve))
        .then_some(target.principal)
}

fn listed(archives: &[Archive], target: Principal, id: u128) -> Option<u128> {
    // Refuse ambiguous ownership, malformed ranges and an archive beyond
    // the first directory page. Never follow a second callback.
    let mut matches = archives.iter().filter(|a| a.start <= id && id <= a.end);
    let entry = matches.next()?;
    (entry.canister_id == target
        && matches.next().is_none()
        && archives
            .iter()
            .all(|a| a.start <= a.end && a.end <= u64::MAX as u128))
    .then_some(entry.start)
}

fn exact(mut page: Page, id: u128, offset: u128) -> Option<Value> {
    // Archive log lengths can be relative to the archive's own prefix.
    if !page.archived_blocks.is_empty()
        || page.blocks.len() != 1
        || id.checked_sub(offset)? >= page.log_length
    {
        return None;
    }
    let row = page.blocks.pop()?;
    (row.id == id).then_some(row.block)
}

pub(super) async fn read(ledger: Principal, reserve: Principal, block: u64) -> Option<Value> {
    let id = u128::from(block);
    let request = encode_one(vec![Range {
        start: id,
        length: 1,
    }])
    .ok()?;
    let page: Page = ledger::call(ledger, BLOCKS, &request).await?;
    if id >= page.log_length {
        return None;
    }
    if page.archived_blocks.is_empty() {
        return exact(page, id, 0);
    }
    let target = route(&page, ledger, reserve, id)?;
    let directory = encode_one(Archives { from: None }).ok()?;
    let archives: Vec<Archive> = ledger::call(ledger, "icrc3_get_archives", &directory).await?;
    let offset = listed(&archives, target, id)?;
    // Reuse only the original bounded request and literal method name.
    let archived: Page = ledger::call(target, BLOCKS, &request).await?;
    exact(archived, id, offset)
}

#[cfg(test)]
mod tests;

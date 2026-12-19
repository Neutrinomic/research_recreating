//! A recovery read covers a contiguous prefix of one frozen ledger log.
//! The application only advances its cursor after classifying the entire page.
use super::{Archive, Archives, BLOCKS, Block, Page, Range, Value, callback, listed};
use crate::{evidence::PAGE, ledger};
use candid::{Principal, encode_one};

struct Segment {
    peer: Principal,
    start: u64,
    length: u64,
}

struct Plan {
    tip: u64,
    archived: Vec<Segment>,
    live: Vec<Block>,
}

fn width(cursor: u64, limit: Option<u64>) -> Option<u64> {
    match limit {
        None if cursor == 0 => Some(PAGE),
        Some(high) if cursor < high => Some(PAGE.min(high - cursor)),
        _ => None,
    }
}

fn range(start: u64, length: u64) -> Option<Vec<u8>> {
    encode_one(vec![Range {
        start: start.into(),
        length: length.into(),
    }])
    .ok()
}

fn contiguous(rows: &[Block], start: u64, length: u64) -> bool {
    rows.len() == length as usize
        && rows
            .iter()
            .enumerate()
            .all(|(i, row)| row.id == u128::from(start) + i as u128)
}

fn plan(
    page: Page,
    ledger: Principal,
    reserve: Principal,
    cursor: u64,
    limit: Option<u64>,
) -> Option<Plan> {
    let count = width(cursor, limit)?;
    let length = u64::try_from(page.log_length).ok()?;
    let tip = limit.unwrap_or(length);
    if length < tip || page.archived_blocks.len() > count as usize {
        return None;
    }
    let end = cursor.checked_add(count.min(tip.checked_sub(cursor)?))?;
    let mut archived = Vec::new();
    for route in page.archived_blocks {
        let [arg] = route.args.as_slice() else {
            return None;
        };
        let start = u64::try_from(arg.start).ok()?;
        let length = u64::try_from(arg.length).ok()?;
        if length == 0 || start < cursor || start.checked_add(length)? > end {
            return None;
        }
        archived.push(Segment {
            peer: callback(&route, ledger, reserve)?,
            start,
            length,
        });
    }
    // A ledger may group callbacks by archive rather than index. The union
    // of their ranges must cover exactly the prefix preceding the live rows.
    archived.sort_unstable_by_key(|s| s.start);
    let mut pos = cursor;
    for segment in &archived {
        if pos != segment.start {
            return None;
        }
        pos += segment.length;
    }
    if !contiguous(&page.blocks, pos, end.checked_sub(pos)?) {
        return None;
    }
    Some(Plan {
        tip,
        archived,
        live: page.blocks,
    })
}

fn authorized(directory: &[Archive], segment: &Segment) -> Option<u128> {
    let first = u128::from(segment.start);
    let offset = listed(directory, segment.peer, first)?;
    for index in 1..segment.length {
        if listed(directory, segment.peer, first + u128::from(index))? != offset {
            return None;
        }
    }
    Some(offset)
}

fn extract(page: Page, segment: &Segment, offset: u128) -> Option<Vec<Block>> {
    let end = u128::from(segment.start).checked_sub(offset)? + u128::from(segment.length);
    if !page.archived_blocks.is_empty()
        || page.log_length < end
        || !contiguous(&page.blocks, segment.start, segment.length)
    {
        return None;
    }
    Some(page.blocks)
}

pub(in crate::evidence) async fn fetch(
    ledger: Principal,
    reserve: Principal,
    cursor: u64,
    limit: Option<u64>,
) -> Option<(u64, Vec<Value>)> {
    let request = range(cursor, width(cursor, limit)?)?;
    // The first replicated read goes to the same pinned ledger as the
    // original sends. Later archive calls can only supply rows below its cut.
    let page: Page = ledger::call(ledger, BLOCKS, &request).await?;
    let plan = plan(page, ledger, reserve, cursor, limit)?;
    let mut rows = Vec::with_capacity(PAGE as usize);
    if !plan.archived.is_empty() {
        let request = encode_one(Archives { from: None }).ok()?;
        let directory: Vec<Archive> = ledger::call(ledger, "icrc3_get_archives", &request).await?;
        for segment in &plan.archived {
            let offset = authorized(&directory, segment)?;
            let request = range(segment.start, segment.length)?;
            let page: Page = ledger::call(segment.peer, BLOCKS, &request).await?;
            rows.extend(extract(page, segment, offset)?.into_iter().map(|b| b.block));
        }
    }
    rows.extend(plan.live.into_iter().map(|b| b.block));
    Some((plan.tip, rows))
}

#[cfg(test)]
mod tests;

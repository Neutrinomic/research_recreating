//! Move the V2 handles in one synchronous KEEP. Reserve the complete
//! settled prefix up front, even while the export reader is disconnected.
use super::{
    ROW_LIMIT, View,
    memory::{v2, v3},
    renewal, transactions,
};
#[cfg(test)]
use super::{amm, memory::v1, positions};
use cdk_rsx_rechain::Stats;
use cdk_rsx_store::{Detached, Error, Result, Scope, Upgrade};

#[cfg(test)]
mod tests;

pub(crate) fn convert<'s>(
    up: &Upgrade<'s>,
    source: Detached<'s, v2::Memory>,
) -> Result<Detached<'s, v3::Memory>> {
    up.convert(
        source,
        &v2::KEY,
        &v3::KEY,
        |_, old| retain(old),
        |_, (), ()| Ok(()),
    )
}

fn legacy_bounds(old: &v2::Data) -> Result<(u32, u32)> {
    let rows = old.rows.len();
    let pending = old.pending.len();
    // The C12 request index also stores up to two counters. Their keys
    // cannot occur in either the ordinary or the renewal namespace.
    let total = old.requests.get(&renewal::TOTAL).copied();
    let shared = old.requests.get(&renewal::USED).copied();
    let extra_keys = usize::from(total.is_some()) + usize::from(shared.is_some());
    let renewals = total.unwrap_or(0) as usize;
    let pooled = shared.unwrap_or(0) as usize;
    let legs = old.open_count.iter().copied().map(u64::from).sum::<u64>();
    if rows > renewal::PHYSICAL_ROWS
        || rows != old.count as usize
        || old.accounts.len() > v2::USERS
        || old.accounts.len() != old.owners.len()
        || old.requests.len() != rows + extra_keys
        || total == Some(0)
        || shared == Some(0)
        || pooled > renewal::SHARED as usize
        || pooled > renewals
        || renewals - pooled > renewal::PHYSICAL_ROWS - ROW_LIMIT - renewal::SHARED as usize
        || renewals > rows
        || rows - renewals > ROW_LIMIT
        || pending > rows
        || old.oldest.len() as u64 != legs
        || old.oldest.len() < pending
        || old.oldest.len() > 3 * pending
    {
        return Err(Error::WrongContract);
    }
    // The trusted retained pending index covers every unsettled row exactly
    // once, regardless of how many legs are open or awaiting evidence.
    Ok((old.count, old.count - pending as u32))
}

pub(super) fn retain(old: v2::Data) -> Result<v3::Data> {
    let (end, settled) = legacy_bounds(&old)?;
    Ok(v3::Data {
        expanded: old.expanded,
        policy: old.policy,
        portfolio: old.portfolio,
        work: old.work,
        work_epoch: old.work_epoch,
        ledgers: old.ledgers,
        fees: old.fees,
        mode: old.mode,
        epoch: old.epoch,
        accounts: old.accounts,
        owners: old.owners,
        requests: old.requests,
        receipts: old.receipts,
        order_exits: old.order_exits,
        rows: old.rows,
        count: old.count,
        worker_turns: old.worker_turns,
        pending: old.pending,
        oldest: old.oldest,
        open_count: old.open_count,
        open_gross: old.open_gross,
        market: old.market,
        inventory: old.inventory,
        transactions: transactions::Queue::new(end, settled),
        transactions_height: 0,
        transactions_hash: [0; 32],
    })
}

fn checkpoint(d: &mut v3::Data, tip: Stats) -> Result<()> {
    if !tip.recorded
        || tip.chain != 0
        || tip.first_index.checked_add(tip.local_records) != Some(tip.next_index)
        || tip.next_index < u64::from(d.count)
        || tip.next_index > renewal::PHYSICAL_RECORDS
        || tip.phash.is_some() != (tip.next_index != 0)
        || d.transactions_height != 0
        || d.transactions_hash != [0; 32]
    {
        return Err(Error::WrongContract);
    }
    d.transactions_height = tip.next_index;
    d.transactions_hash = tip.phash.unwrap_or([0; 32]);
    Ok(())
}

pub(crate) fn seal_cut(book: View<'_, Scope<'_>>, tip: Stats) -> Result<()> {
    let mut d = book.memory.write()?;
    checkpoint(&mut d, tip)
}

// Keep the V1 -> V2 regression oracle available in tests. V1 installations
// must first pass through their supported V2 upgrade, never directly to V3.
#[cfg(test)]
pub(super) fn migrate(old: v1::Data) -> Result<v3::Data> {
    let market = amm::Indexed::from_c9(old.market).ok_or(Error::WrongContract)?;
    let fixture = cfg!(any(feature = "local-fixtures", test))
        && old.epoch != 0
        && old.policy.activation.creation == 0;
    let portfolio = positions::Indexed::from_c9(&old.portfolio, &market, old.work, fixture)
        .ok_or(Error::WrongContract)?;
    if old.count as usize > super::capacity::LEGACY_ROW_LIMIT
        || old.count as usize != old.rows.len()
        || old.accounts.len() > v1::USERS
        || old.accounts.len() != old.owners.len()
        || portfolio.live().any(|p| !old.owners.contains_key(&p.owner))
        || (old.work.generation != 0 && old.work_epoch != old.epoch)
    {
        return Err(Error::WrongContract);
    }
    retain(v2::Data {
        expanded: false,
        market,
        portfolio,
        policy: old.policy,
        work: old.work,
        work_epoch: old.work_epoch,
        ledgers: old.ledgers,
        fees: old.fees,
        mode: old.mode,
        epoch: old.epoch,
        accounts: old.accounts,
        owners: old.owners,
        requests: old.requests,
        receipts: old.receipts,
        order_exits: old.order_exits,
        rows: old.rows,
        count: old.count,
        worker_turns: old.worker_turns,
        pending: old.pending,
        oldest: old.oldest,
        open_count: old.open_count,
        open_gross: old.open_gross,
        inventory: old.inventory,
    })
}

//! V3 -> V4 keeps all existing handles including the transaction archive.
//! Population of the public suffix is synchronous and bounded.
#[cfg(test)]
use super::{
    ROW_LIMIT, amm,
    memory::{v1, v2},
    positions, transactions,
};
use super::{
    View,
    memory::{v3, v4},
    renewal,
};
#[cfg(test)]
use cdk_rsx_rechain::Stats;
use cdk_rsx_store::{Detached, Error, Result, Upgrade};

#[cfg(test)]
mod tests;

pub(crate) fn convert<'s>(
    up: &Upgrade<'s>,
    source: Detached<'s, v3::Memory>,
) -> Result<Detached<'s, v4::Memory>> {
    up.convert(
        source,
        &v3::KEY,
        &v4::KEY,
        |_, old| retain_v3(old),
        |_, (), ()| Ok(()),
    )
}

fn retain_v3(old: v3::Data) -> Result<v4::Data> {
    if old.rows.len() != old.count as usize
        || old.rows.len() > renewal::PHYSICAL_ROWS
        || old.accounts.len() != old.owners.len()
        || old.accounts.len() > v3::USERS
        || old.transactions_height > renewal::PHYSICAL_RECORDS
        || old.pending.len() > old.rows.len()
    {
        return Err(Error::WrongContract);
    }
    Ok(v4::Data {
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
        transactions: old.transactions,
        transactions_height: old.transactions_height,
        transactions_hash: old.transactions_hash,
        unindexed_records: 0,
        prior_last_ns: 0,
        claims: Default::default(),
    })
}

mod rebuild;
pub(crate) use rebuild::restore_claims;

// Exercise the old cut construction in the local regression suite only.
#[cfg(test)]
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

#[cfg(test)]
pub(super) fn retain(old: v2::Data) -> Result<v4::Data> {
    let (end, settled) = legacy_bounds(&old)?;
    Ok(v4::Data {
        claims: Default::default(),
        unindexed_records: 0,
        prior_last_ns: 0,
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

#[cfg(test)]
fn checkpoint(d: &mut v4::Data, tip: Stats) -> Result<()> {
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

// Keep the V1 -> V2 regression oracle available in tests. V1 installations
// must first pass through their supported V2 upgrade, never directly to V3.
#[cfg(test)]
pub(super) fn migrate(old: v1::Data) -> Result<v4::Data> {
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

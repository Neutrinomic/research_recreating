//! Replay small, wholly local C14 chains in temporary state before any
//! driver starts. Only the aggregate claim index crosses into the book.
//! For larger histories, reserve the entire prefix for offline replay.
use super::super::{Action, Data, PoolChain, View, apply, decide, renewal};
use cdk_rsx_rechain::{Chain, ReadContext, RecordContract, Stats, TransactionRange, block};
use cdk_rsx_store::{Error::WrongContract, Result, Scope};

const INLINE_RECORDS: u64 = 256;

fn validate(d: &Data, tip: &Stats) -> Result<()> {
    if !tip.recorded
        || tip.chain != PoolChain::ID
        || tip.first_index.checked_add(tip.local_records) != Some(tip.next_index)
        || tip.next_index < u64::from(d.count)
        || tip.next_index < d.transactions_height
        || tip.next_index > renewal::PHYSICAL_RECORDS
        || tip.phash.is_some() != (tip.next_index != 0)
        || !d.claims.is_empty()
        || d.unindexed_records != 0
        || d.prior_last_ns != 0
    {
        return Err(WrongContract);
    }
    Ok(())
}

fn replay_one(
    temp: &mut Data,
    block: block::ReadBlock,
    index: u64,
    parent: Option<[u8; 32]>,
) -> Result<[u8; 32]> {
    let original = block.into_original().map_err(|_| WrongContract)?;
    let c = &original.header.context;
    if c.source != crate::root::source()
        || c.genesis != [0x51; 32]
        || c.chain != PoolChain::ID
        || c.contract != RecordContract::IDENTITY
        || c.blinding_epoch != 0
        || c.index != index
        || c.phash != parent
        || !original.header.read_policy.is_empty()
        || original.payload.len() > 2048
    {
        return Err(WrongContract);
    }
    let action: Action = block::decode(&original.payload).map_err(|_| WrongContract)?;
    if block::encode(&action).map_err(|_| WrongContract)? != original.payload
        || matches!(action, Action::Continued{records,..} | Action::Expanded{records,..} if records!=index)
        || matches!(action, Action::Collect{now,..} if now!=c.committed_at_ns || now==0)
    {
        return Err(WrongContract);
    }
    let change = decide(temp, &action).map_err(|_| WrongContract)?;
    apply(temp, change);
    Ok(original.hash())
}

fn publish(d: &mut Data, temp: Data) -> Result<()> {
    let receiver = d.policy.receiver;
    if temp.inventory != d.inventory
        || temp.ledgers != d.ledgers
        || temp.count != d.count
        || temp.fees != d.fees
        || temp.portfolio.protocol != d.portfolio.protocol
        || temp.policy.activation.creation != d.policy.activation.creation
        || temp.policy.receiver != receiver
        || temp.policy.last_collection != d.policy.last_collection
        || temp.user(receiver).map(|i| temp.accounts[i]) != d.user(receiver).map(|i| d.accounts[i])
        || temp.claims.is_empty() != (d.policy.last_collection == 0)
    {
        return Err(WrongContract);
    }
    d.claims = temp.claims;
    Ok(())
}

pub(crate) fn restore_claims(
    book: View<'_, Scope<'_>>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
) -> Result<()> {
    let tip = history
        .stats(PoolChain::ID)
        .map_err(|_| WrongContract)?
        .ok_or(WrongContract)?;
    {
        let mut d = book.memory.write()?;
        validate(&d, &tip)?;
        if tip.next_index > INLINE_RECORDS || tip.first_index != 0 {
            d.unindexed_records = tip.next_index;
            d.prior_last_ns = d.policy.last_collection;
            return Ok(());
        }
    }
    let mut temp = Data::empty();
    let mut start = 0;
    let mut parent = None;
    let context = ReadContext {
        caller: crate::root::source(),
        now_ns: 0,
    };
    while start < tip.next_index {
        let length = (tip.next_index - start).min(8);
        let range = TransactionRange { start, length };
        let raw = history
            .get_blocks(PoolChain::ID, &[range], &context)
            .map_err(|_| WrongContract)?
            .map_err(|_| WrongContract)?;
        if raw.chain != PoolChain::ID
            || raw.log_length != tip.next_index
            || raw.blocks.len() != length as usize
        {
            return Err(WrongContract);
        }
        for item in raw.blocks {
            if item.id != start {
                return Err(WrongContract);
            }
            parent = Some(replay_one(&mut temp, item.block, start, parent)?);
            start += 1;
        }
    }
    if parent != tip.phash {
        return Err(WrongContract);
    }
    let mut d = book.memory.write()?;
    publish(&mut d, temp)
}

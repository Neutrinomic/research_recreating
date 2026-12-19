//! Controller diagnostics project existing, committed chain-0 actions.
//! No second log, new payload, retry, task dispatch or state mutation.
use super::{Action, Control, Data, FEE_HOLD, NO_SEND, PAID, PoolChain, RELEASED};
use cdk_rsx_rechain::{Chain, RecordContract, block};
#[cfg(target_family = "wasm")]
use cdk_rsx_rechain::{ReadContext, TransactionRange};

#[cdk_rsx::dto]
pub struct DebugCursor {
    pub revision: u64,
    pub tip: [u8; 32],
    pub window: u16,
    pub offset: u16,
    pub previous: [u8; 32],
}

#[cdk_rsx::dto]
#[derive(Default)]
pub struct DebugEntry {
    pub index: u64,
    pub committed_at_ns: u64,
    pub hash: [u8; 32],
    pub tag: String,
    pub slot: Option<u32>,
    pub request: Option<u64>,
    pub route: Option<u8>,
    pub leg: Option<u8>,
    pub execution: Option<u64>,
    pub ledger_block: Option<u64>,
    pub position: Option<u64>,
    pub order: Option<u64>,
    // These are current book facts at the pinned revision. For example
    // a paid receipt can be disputed if a different leg owns the block.
    pub decision_at_revision: Option<u8>,
    pub leg_state_at_revision: Option<u8>,
    pub settled_at_revision: Option<bool>,
}

#[cdk_rsx::dto]
pub struct DebugPage {
    pub pool: cdk_rsx::Principal,
    pub revision: u64,
    pub tip: Option<[u8; 32]>,
    pub window: u16,
    pub entries: Vec<DebugEntry>,
    pub next: Option<DebugCursor>,
}

#[derive(cdk_rsx::WireType, serde::Serialize, serde::Deserialize, Debug, PartialEq)]
enum DebugError {
    InvalidPage,
    Stale,
    Unavailable,
}

use DebugError::{InvalidPage, Stale, Unavailable};

fn window(
    revision: u64,
    tip: Option<[u8; 32]>,
    count: Option<u16>,
    cursor: Option<&DebugCursor>,
    limit: u8,
) -> Result<(u16, u16, u16), DebugError> {
    if !(1..=8).contains(&limit) {
        return Err(InvalidPage);
    }
    let size = revision.min(u64::from(count.unwrap_or(1000).min(1000))) as u16;
    let mut offset = 0;
    if let Some(c) = cursor {
        if c.revision != revision || Some(c.tip) != tip {
            return Err(Stale);
        }
        if c.window != size || c.offset == 0 || c.offset >= size {
            return Err(InvalidPage);
        }
        offset = c.offset;
    }
    Ok((size, offset, (size - offset).min(u16::from(limit))))
}

fn entry(d: &Data, index: u64, record: block::ReadBlock) -> Result<DebugEntry, DebugError> {
    let original = record.into_original().map_err(|_| Unavailable)?;
    let c = &original.header.context;
    if c.source != crate::root::source()
        || c.index != index
        || c.chain != PoolChain::ID
        || c.genesis != [0x51; 32]
        || c.contract != RecordContract::IDENTITY
        || c.blinding_epoch != 0
        || !original.header.read_policy.is_empty()
        || original.payload.len() > 2048
    {
        return Err(Unavailable);
    }
    let action: Action = block::decode(&original.payload).map_err(|_| Unavailable)?;
    if block::encode(&action).map_err(|_| Unavailable)? != original.payload {
        return Err(Unavailable);
    }
    let mut e = DebugEntry {
        index,
        committed_at_ns: c.committed_at_ns,
        hash: original.hash(),
        ..Default::default()
    };
    e.tag = match action {
        Action::Configure { .. } => "configure",
        Action::Mode(_, _) => "mode",
        Action::Refresh { .. } => "fees_refreshed",
        Action::Govern { change, .. } => match change {
            Control::Pin(_) => "registry_pinned",
            Control::Activate(_) => "activated",
            Control::Retire { .. } => "retired",
            Control::Rule { .. } => "access_changed",
            Control::Receiver(_) => "receiver_changed",
            Control::Orders(_) => "order_policy",
        },
        Action::Begin { .. } => "order_started",
        Action::Execute { ticket, .. } => {
            e.position = Some(ticket.id);
            e.order = Some(ticket.order);
            "order_executed"
        }
        Action::Collect { .. } => "protocol_collection",
        Action::Liquidity { owner, terms, .. }
        | Action::Continued {
            owner,
            terms,
            command: Some(_),
            ..
        }
        | Action::Expanded {
            owner,
            terms,
            command: Some(_),
            ..
        } => {
            e.slot = Some(d.find(owner, terms.id).ok_or(Unavailable)?);
            "liquidity"
        }
        Action::Admit {
            owner,
            terms,
            execution,
            ..
        }
        | Action::Continued {
            owner,
            terms,
            command: None,
            execution,
            ..
        }
        | Action::Expanded {
            owner,
            terms,
            command: None,
            execution,
            ..
        } => {
            e.slot = Some(d.find(owner, terms.id).ok_or(Unavailable)?);
            e.execution = Some(execution);
            "admitted"
        }
        Action::Renew { owner, terms, .. } => {
            e.slot = Some(
                d.find_renewal(owner, terms.zero_for_one, terms.id)
                    .ok_or(Unavailable)?,
            );
            e.leg = Some(1);
            "withdrawal_renewed"
        }
        Action::ReturnRefused { owner, id, leg } => {
            e.slot = Some(d.find(owner, id).ok_or(Unavailable)?);
            e.leg = Some(leg);
            "refusal_returned"
        }
        Action::Assign {
            slot,
            leg,
            execution,
        }
        | Action::Send {
            slot,
            leg,
            execution,
            ..
        }
        | Action::Finish {
            slot,
            leg,
            execution,
            ..
        } => {
            e.slot = Some(slot);
            e.leg = Some(leg);
            e.execution = Some(execution);
            match action {
                Action::Assign { .. } => "assigned",
                Action::Send { .. } => "send_recorded",
                Action::Finish {
                    verdict: PAID,
                    block,
                    ..
                } => {
                    e.ledger_block = Some(block);
                    "receipt_recorded"
                }
                Action::Finish {
                    verdict: RELEASED, ..
                } => "transfer_refused",
                Action::Finish {
                    verdict: FEE_HOLD, ..
                } => "fee_refused",
                Action::Finish {
                    verdict: NO_SEND, ..
                } => "not_sent",
                _ => return Err(Unavailable),
            }
        }
    }
    .into();
    if let Some(slot) = e.slot {
        let row = d.rows.get(&slot).ok_or(Unavailable)?;
        e.request = Some(row.terms.id);
        e.route = Some(row.terms.route);
        e.position = (row.position != 0).then_some(row.position);
        e.order = (row.order != 0).then_some(row.order);
        e.decision_at_revision = Some(row.decision);
        e.settled_at_revision = Some(row.settled());
        if let Some(leg) = e.leg {
            e.leg_state_at_revision =
                Some(row.legs.get(usize::from(leg)).ok_or(Unavailable)?.state);
        }
    }
    Ok(e)
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn debug_log(
    count: Option<u16>,
    cursor: Option<DebugCursor>,
    limit: u8,
) -> Result<DebugPage, DebugError> {
    crate::root::read(|app| {
        let history = app.history();
        let Some(stats) = history.stats(PoolChain::ID)? else {
            return Ok(Err(Unavailable));
        };
        let revision = stats.next_index;
        let tip = stats.phash;
        let (size, offset, length) = match window(revision, tip, count, cursor.as_ref(), limit) {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        let mut page = DebugPage {
            pool: crate::root::source(),
            revision,
            tip,
            window: size,
            entries: Vec::new(),
            next: None,
        };
        if length == 0 {
            return Ok(Ok(page));
        }
        let Some(head) = tip else {
            return Ok(Err(Unavailable));
        };
        let start = revision - u64::from(size - offset);
        let range = TransactionRange {
            start,
            length: u64::from(length),
        };
        let Ok(raw) = history.get_blocks(PoolChain::ID, &[range], &ReadContext::from_system())?
        else {
            return Ok(Err(Unavailable));
        };
        if raw.chain != PoolChain::ID
            || raw.log_length != revision
            || raw.blocks.len() != usize::from(length)
        {
            return Ok(Err(Unavailable));
        }
        let book = app.book();
        let d = book.memory.read()?;
        let mut previous = cursor.map(|c| c.previous);
        for (i, b) in raw.blocks.into_iter().enumerate() {
            let index = start + i as u64;
            let parent = b.block.header.context.phash;
            if b.id != index
                || (index == 0) != parent.is_none()
                || (previous.is_some() && parent != previous)
            {
                return Ok(Err(Unavailable));
            }
            let Ok(event) = entry(&d, index, b.block) else {
                return Ok(Err(Unavailable));
            };
            previous = Some(event.hash);
            page.entries.push(event);
        }
        let Some(last) = previous else {
            return Ok(Err(Unavailable));
        };
        if offset + length < size {
            page.next = Some(DebugCursor {
                revision,
                tip: head,
                window: size,
                offset: offset + length,
                previous: last,
            });
        } else if last != head {
            return Ok(Err(Unavailable));
        }
        Ok(Ok(page))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_windows() {
        let tip = Some([1; 32]);
        assert_eq!(window(0, None, None, None, 8), Ok((0, 0, 0)));
        assert_eq!(window(1001, tip, None, None, 8), Ok((1000, 0, 8)));
        assert_eq!(
            window(u64::MAX, tip, Some(u16::MAX), None, 8),
            Ok((1000, 0, 8))
        );
        assert_eq!(window(7, tip, Some(0), None, 1), Ok((0, 0, 0)));
        let tail = DebugCursor {
            revision: 1001,
            tip: [1; 32],
            window: 1000,
            offset: 999,
            previous: [2; 32],
        };
        assert_eq!(window(1001, tip, None, Some(&tail), 8), Ok((1000, 999, 1)));
        assert_eq!(
            window(1001, Some([2; 32]), None, Some(&tail), 8),
            Err(Stale)
        );
        assert_eq!(
            window(1001, tip, Some(999), Some(&tail), 8),
            Err(InvalidPage)
        );
        assert_eq!(window(1001, tip, None, None, 9), Err(InvalidPage));
    }
}

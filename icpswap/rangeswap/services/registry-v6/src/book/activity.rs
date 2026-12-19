//! Governance-only view of the existing private Rechain journal.
//! Admission, response and state at the selected revision are separate facts.
use super::{
    Action, Admin, CREATE, DONE, Data, EXISTS, ExitRow, HELD, ISSUE, PENDING, PULL, READY, REFUSED,
    RETURN, RETURNED, Row, SPENT, STAGE, Spend, WITHDRAW, valid,
};
use crate::history::Journal;
use cdk_rsx::{Principal, api};
use cdk_rsx_rechain::{Chain, ReadContext, RecordContract, TransactionRange, block};

const MAX_RECORDS: u32 = 131_072;
const RECENT: u32 = 5_000;

#[cdk_rsx::dto]
pub struct ManagerCursor {
    pub registry: Principal,
    pub revision: u64,
    pub tip: [u8; 32],
    pub window: u32,
    pub offset: u32,
    pub previous: [u8; 32],
}

#[cdk_rsx::dto]
pub struct ManagerPage {
    pub registry: Principal,
    pub ledger: Principal,
    pub revision: u64,
    pub tip: Option<[u8; 32]>,
    pub window: u32,
    pub entries: Vec<ManagerEvent>,
    pub next: Option<ManagerCursor>,
}

#[cdk_rsx::dto]
#[derive(Default)]
pub struct ManagerEvent {
    pub index: u64,
    pub committed_at_ns: u64,
    pub hash: [u8; 32],
    pub parent: Option<[u8; 32]>,
    pub tag: String,
    pub owner: Option<Principal>,
    pub request: Option<u64>,
    pub ticket: Option<u64>,
    pub link: Option<u64>,
    pub amount: Option<u64>,
    pub fee: Option<u64>,
    pub ledger0: Option<Principal>,
    pub ledger1: Option<Principal>,
    pub tier: Option<u32>,
    pub pool: Option<Principal>,
    pub creation: Option<u64>,
    pub recipient: Option<Principal>,
    pub reply: Option<bool>,
    pub ledger_block: Option<u64>,
    pub state_at_revision: Option<u8>,
}

#[derive(cdk_rsx::WireType, serde::Serialize, serde::Deserialize, Debug, PartialEq)]
enum ManagerError {
    Unauthorized,
    InvalidPage,
    Stale,
    Unavailable,
}
use ManagerError::*;

fn window(
    registry: Principal,
    revision: u64,
    tip: Option<[u8; 32]>,
    count: Option<u32>,
    cursor: Option<&ManagerCursor>,
    limit: u8,
) -> Result<(u32, u32, u32), ManagerError> {
    let count = count.unwrap_or(RECENT);
    if count > MAX_RECORDS || !(1..=8).contains(&limit) {
        return Err(InvalidPage);
    }
    if revision > u64::from(MAX_RECORDS) || (revision == 0) != tip.is_none() {
        return Err(Unavailable);
    }
    let size = count.min(revision as u32);
    let offset = if let Some(c) = cursor {
        if c.registry != registry || c.revision != revision || Some(c.tip) != tip {
            return Err(Stale);
        }
        if c.window != size || c.offset == 0 || c.offset >= size {
            return Err(InvalidPage);
        }
        c.offset
    } else {
        0
    };
    Ok((size, offset, (size - offset).min(u32::from(limit))))
}

impl ManagerEvent {
    // Look up immutable terms by ticket for replies, or by the original
    // owner and request for admissions. Never look up today's price.
    fn ordinary(&mut self, d: &Data, row: Row) -> Result<&'static str, ManagerError> {
        let q = row.req;
        self.owner = Some(row.owner);
        self.request = Some(q.id);
        self.ticket = Some(row.ticket);
        self.state_at_revision = Some(row.state);
        let tag = match (q.kind, row.state) {
            (STAGE, PENDING | DONE | REFUSED) => "stage",
            (PULL, PENDING | DONE | REFUSED) => "pull",
            (WITHDRAW, PENDING | DONE | REFUSED) => "withdraw",
            (ISSUE, READY | HELD | SPENT | RETURNED) => "issue",
            (RETURN, DONE) => "return",
            (CREATE, PENDING | DONE | REFUSED | EXISTS) => "create",
            _ => return Err(Unavailable),
        };
        if q.kind <= WITHDRAW {
            self.amount = Some(q.amount);
            self.fee = Some(q.fee);
        } else {
            let code = if q.kind == ISSUE {
                q
            } else {
                self.link = Some(q.link);
                d.item(q.link)
                    .filter(|r| {
                        r.owner == row.owner
                            && r.req.kind == ISSUE
                            && r.ticket == q.link
                            && r.ticket < row.ticket
                    })
                    .ok_or(Unavailable)?
                    .req
            };
            self.amount = Some(code.amount);
            self.ledger0 = Some(code.pair.a);
            self.ledger1 = Some(code.pair.b);
            self.tier = Some(code.pair.tier);
            if q.kind == CREATE {
                self.pool = Some(row.pool);
                self.creation = Some(row.creation);
            }
        }
        Ok(tag)
    }

    fn withdrawal(&mut self, row: ExitRow) {
        self.owner = Some(row.terms.owner);
        self.request = Some(u64::from(row.terms.sequence));
        self.ticket = Some(row.ordinal);
        self.amount = Some(row.terms.gross);
        self.fee = Some(row.terms.fee);
        self.state_at_revision = Some(row.state);
    }

    fn spend(&mut self, governance: Principal, row: Spend) {
        self.owner = Some(governance);
        self.recipient = Some(row.recipient);
        self.request = Some(row.id);
        self.amount = Some(row.gross);
        self.fee = Some(row.fee);
        self.state_at_revision = Some(row.state);
    }

    fn outcome(
        &mut self,
        accepted: bool,
        block: u64,
        saved: u64,
        monetary: bool,
    ) -> Result<(), ManagerError> {
        let expected = if accepted { DONE } else { REFUSED };
        if self.state_at_revision != Some(expected) || block != saved {
            return Err(Unavailable);
        }
        self.reply = Some(accepted);
        // Activation also uses Finish. Its placeholder is never a payment.
        self.ledger_block = (monetary && accepted).then_some(block);
        Ok(())
    }

    fn describe(&mut self, d: &Data, action: Action) -> Result<(), ManagerError> {
        self.tag = match action {
            Action::Submit {
                owner, req, now, ..
            }
            | Action::Expanded {
                owner, req, now, ..
            } => {
                let row = d
                    .request(owner, req.id)
                    .filter(|r| r.req == req && r.owner == owner && r.timestamp == now)
                    .ok_or(Unavailable)?;
                self.ordinary(d, row)?
            }
            Action::Finish {
                ticket,
                accepted,
                block,
            } => {
                let row = d
                    .item(ticket)
                    .filter(|r| {
                        r.ticket == ticket && matches!(r.req.kind, STAGE | PULL | WITHDRAW | CREATE)
                    })
                    .ok_or(Unavailable)?;
                let tag = self.ordinary(d, row)?;
                self.outcome(accepted, block, row.block, row.req.kind != CREATE)?;
                tag
            }
            Action::Exit(owner, q, now) => {
                let row = d
                    .exit_row(owner, q.sequence)
                    .filter(|r| r.terms == q && q.owner == owner && r.created == now)
                    .ok_or(Unavailable)?;
                self.withdrawal(row);
                "exit"
            }
            Action::ExitReply(owner, seq, accepted, block, now) => {
                let row = d
                    .exit_row(owner, seq)
                    .filter(|r| {
                        r.terms.owner == owner && r.terms.sequence == seq && r.resolved == now
                    })
                    .ok_or(Unavailable)?;
                self.withdrawal(row);
                self.outcome(accepted, block, row.block, true)?;
                "exit"
            }
            Action::Treasury(owner, q) => {
                let row = d
                    .spends
                    .iter()
                    .find(|r| {
                        r.id == q.id
                            && q.id != 0
                            && owner == d.governance
                            && q.recipient == r.recipient
                            && q.gross == r.gross
                            && q.fee == r.fee
                            && q.time == r.time
                    })
                    .ok_or(Unavailable)?;
                self.spend(owner, *row);
                "treasury"
            }
            Action::TreasuryReply(id, accepted, block) => {
                let row = d
                    .spends
                    .iter()
                    .find(|r| r.id == id && id != 0)
                    .ok_or(Unavailable)?;
                self.spend(d.governance, *row);
                self.outcome(accepted, block, row.block, true)?;
                "treasury"
            }
            Action::Govern(_, change) => match change {
                Admin::Configure { .. } => "configure",
                Admin::Policy { .. } => "policy",
                Admin::Token { .. } => "token",
                Admin::Fee { .. } => "fee",
                Admin::Staff(..) => "staff",
                Admin::Approve(..) => "approve_hash",
                Admin::Queue(..) => "queue",
                Admin::Remove(..) => "remove",
                Admin::Retire(..) => "retire",
            },
            Action::Retired { .. } => "retired_reply",
            Action::BatchStart(..) => "batch_start",
            Action::BatchSend(..) => "batch_send",
            Action::BatchObserved { .. } => "batch_observed",
            Action::BatchSkip(..) => "batch_skip",
            Action::BatchReply(..) => "batch_reply",
            Action::Provision(..) => "provision",
            Action::Provisioned(..) => "provisioned",
            Action::RecordUpgrade(..)
            | Action::RecordLinkedUpgrade(..)
            | Action::RecordTrailUpgrade(..)
            | Action::RecordSeriesUpgrade(..)
            | Action::RecordChainUpgrade(..) => "pool_upgrade",
        }
        .into();
        Ok(())
    }
}

fn entry(
    d: &Data,
    registry: Principal,
    index: u64,
    raw: block::ReadBlock,
) -> Result<ManagerEvent, ManagerError> {
    let record = raw.into_original().map_err(|_| Unavailable)?;
    let c = &record.header.context;
    if c.source != registry
        || c.index != index
        || c.chain != Journal::ID
        || c.genesis != [0x71; 32]
        || c.contract != RecordContract::IDENTITY
        || c.blinding_epoch != 0
        || !record.header.read_policy.is_empty()
        || record.payload.len() > 2048
    {
        return Err(Unavailable);
    }
    let action: Action = block::decode(&record.payload).map_err(|_| Unavailable)?;
    if block::encode(&action).map_err(|_| Unavailable)? != record.payload {
        return Err(Unavailable);
    }
    let mut event = ManagerEvent {
        index,
        committed_at_ns: c.committed_at_ns,
        parent: c.phash,
        hash: record.hash(),
        ..Default::default()
    };
    event.describe(d, action)?;
    Ok(event)
}

#[cdk_rsx::query]
fn manager_log(
    count: Option<u32>,
    cursor: Option<ManagerCursor>,
    limit: u8,
) -> Result<ManagerPage, ManagerError> {
    let caller = api::msg_caller();
    let registry = api::canister_self();
    crate::root::read(|app| {
        let book = app.book();
        let d = book.memory.read()?;
        if !valid(caller) || caller != d.governance {
            return Ok(Err(Unauthorized));
        }
        let history = app.history();
        let Some(stats) = history.stats(Journal::ID)? else {
            return Ok(Err(Unavailable));
        };
        let revision = stats.next_index;
        let tip = stats.phash;
        let (size, offset, length) =
            match window(registry, revision, tip, count, cursor.as_ref(), limit) {
                Ok(v) => v,
                Err(e) => return Ok(Err(e)),
            };
        let mut page = ManagerPage {
            registry,
            ledger: d.ledger,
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
        let Ok(raw) = history.get_blocks(Journal::ID, &[range], &ReadContext::from_system())?
        else {
            return Ok(Err(Unavailable));
        };
        if raw.chain != Journal::ID
            || raw.log_length != revision
            || raw.blocks.len() != length as usize
        {
            return Ok(Err(Unavailable));
        }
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
            let Ok(event) = entry(&d, registry, index, b.block) else {
                return Ok(Err(Unavailable));
            };
            previous = Some(event.hash);
            page.entries.push(event);
        }
        let Some(last) = previous else {
            return Ok(Err(Unavailable));
        };
        if offset + length < size {
            page.next = Some(ManagerCursor {
                registry,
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
#[path = "activity_tests.rs"]
mod tests;

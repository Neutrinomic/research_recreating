//! Public accounting of internal credits only. The receiver is immutable
//! once bound. Never disclose owners, requests or private Rechain payloads.
use super::{Claim, Data, renewal};
use crate::root;
use cdk_rsx::Principal;

#[cfg(test)]
mod tests;

const LIMIT: u8 = 16;
const _: () = assert!(renewal::PHYSICAL_RECORDS < (u32::MAX - 16) as u64);
const _: () = assert!(size_of::<Claim>() == 24);

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TokenAmountState {
    pub pool: Principal,
    pub creation: u64,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub receiver: Principal,
    pub unindexed_records: u64,
    pub prior_last_ns: u64,
    pub high: u32,
    pub inventory0: u64,
    pub inventory1: u64,
    pub protocol0: u64,
    pub protocol1: u64,
    pub last_collection_ns: u64,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClaimCursor {
    pub pool: Principal,
    pub creation: u64,
    pub unindexed_records: u64,
    pub after: u32,
    pub high: u32,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClaimEntry {
    pub sequence: u32,
    pub timestamp_ns: u64,
    pub amount0: u64,
    pub amount1: u64,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClaimPage {
    pub pool: Principal,
    pub creation: u64,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub receiver: Principal,
    pub unindexed_records: u64,
    pub prior_last_ns: u64,
    pub high: u32,
    pub entries: Vec<ClaimEntry>,
    pub next: Option<ClaimCursor>,
}

#[derive(cdk_rsx::WireType, serde::Serialize, serde::Deserialize, Debug, PartialEq, Eq)]
enum ClaimError {
    InvalidPage,
    WrongPool,
    Unavailable,
}

impl Data {
    pub(super) fn append_claim(&mut self, timestamp_ns: u64) {
        let [amount0, amount1] = self.portfolio.protocol;
        assert!(amount0 != 0 || amount1 != 0);
        // Every entry requires its own committed chain record.
        let sequence = self.claims.len() as u32 + 1;
        let entry = Claim {
            timestamp_ns,
            amount0,
            amount1,
        };
        assert!(self.claims.insert(sequence, entry).is_none());
    }

    fn amount_state(&self, pool: Principal) -> TokenAmountState {
        TokenAmountState {
            pool,
            creation: self.policy.activation.creation,
            ledger0: self.ledgers[0],
            ledger1: self.ledgers[1],
            inventory0: self.inventory[0],
            inventory1: self.inventory[1],
            protocol0: self.portfolio.protocol[0],
            protocol1: self.portfolio.protocol[1],
            receiver: self.policy.receiver,
            last_collection_ns: self.policy.last_collection,
            high: self.claims.len() as u32,
            unindexed_records: self.unindexed_records,
            prior_last_ns: self.prior_last_ns,
        }
    }

    fn claim_page(
        &self,
        pool: Principal,
        cursor: Option<ClaimCursor>,
        limit: u8,
    ) -> Result<ClaimPage, ClaimError> {
        use ClaimError::*;
        if !(1..=LIMIT).contains(&limit) {
            return Err(InvalidPage);
        }
        let creation = self.policy.activation.creation;
        let unindexed_records = self.unindexed_records;
        let count = self.claims.len() as u32;
        let (after, high) = if let Some(c) = cursor {
            if c.pool != pool || c.creation != creation || c.unindexed_records != unindexed_records
            {
                return Err(WrongPool);
            }
            if c.after == 0 || c.after >= c.high || c.high > count {
                return Err(InvalidPage);
            }
            (c.after, c.high)
        } else {
            (0, count)
        };
        let end = high.min(after + u32::from(limit));
        let mut entries = Vec::with_capacity((end - after) as usize);
        for sequence in after + 1..=end {
            let &Claim {
                timestamp_ns,
                amount0,
                amount1,
            } = self.claims.get(&sequence).ok_or(Unavailable)?;
            entries.push(ClaimEntry {
                sequence,
                timestamp_ns,
                amount0,
                amount1,
            });
        }
        Ok(ClaimPage {
            pool,
            creation,
            ledger0: self.ledgers[0],
            ledger1: self.ledgers[1],
            receiver: self.policy.receiver,
            unindexed_records,
            prior_last_ns: self.prior_last_ns,
            high,
            entries,
            next: (end < high).then_some(ClaimCursor {
                pool,
                creation,
                unindexed_records,
                after: end,
                high,
            }),
        })
    }
}

#[cdk_rsx::query]
fn token_amount_state() -> TokenAmountState {
    root::read(|app| Ok(app.book().memory.read()?.amount_state(root::source())))
}

#[cdk_rsx::query]
fn claim_log(cursor: Option<ClaimCursor>, limit: u8) -> Result<ClaimPage, ClaimError> {
    root::read(|app| {
        Ok(app
            .book()
            .memory
            .read()?
            .claim_page(root::source(), cursor, limit))
    })
}

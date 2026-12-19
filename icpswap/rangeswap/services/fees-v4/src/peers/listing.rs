//! Pinned V4 registry reads. A short first page is one complete observation.
//! For a full page, restart under the Rechain counter so a retirement or
//! activation between reads cannot splice two revisions into one listing.
use super::{Call, Deserialize, Entry, Listing, PEER_REPLY, Principal, REGISTRY_PAGE_REPLY, api};
use crate::{DENIED, LIMIT, PEER, REGISTRY_CHANGED, desk::MAX, valid};

const PAGE: u8 = 32;
// At most eight calls. Leave scheduling slack inside the 240 s worker lease.
// The generation check in Desk::refresh is still required on every return.
const TIMEOUT: u32 = 25;

#[allow(dead_code)]
#[derive(Deserialize)]
struct GrowthCapacity {
    row_limit: u32,
    ordinary_limit: u32,
    owner_limit: u32,
    pool_limit: u32,
    rights_limit: u32,
    exit_limit: u32,
    records: u64,
    owners: u32,
    rights: u32,
    ordinary_remaining: u32,
    exit_attempts: u8,
}

async fn revision(registry: Principal) -> Result<u64, u8> {
    let c: GrowthCapacity = Call::bounded_wait(registry, "growth_capacity")
        .change_timeout(TIMEOUT)
        .with_response_limits(PEER_REPLY)
        .await
        .map_err(|_| PEER)?
        .wire()
        .map_err(|_| DENIED)?;
    if c.pool_limit as usize != MAX || c.records == 0 {
        return Err(DENIED);
    }
    Ok(c.records)
}

async fn pool_page(registry: Principal, after: u64, limit: u8) -> Listing {
    Call::bounded_wait(registry, "pools")
        .change_timeout(TIMEOUT)
        .with_response_limits(REGISTRY_PAGE_REPLY)
        .with_args(&(3u8, after, limit))
        .await
        .map_err(|_| PEER)?
        .wire()
        .map_err(|_| DENIED)
}

// This buffer is private to one helper. The desk also checks continuity
// against the identities of every saved route before publishing it.
fn append(
    rows: &mut Vec<Entry>,
    page: Vec<Entry>,
    registry: Principal,
    this: Principal,
) -> Result<(), u8> {
    if page.len() > PAGE as usize || rows.len() + page.len() > MAX {
        return Err(LIMIT);
    }
    for p in page {
        if p.creation <= rows.last().map_or(0, |row| row.creation)
            || p.phase != 3
            || p.hash.len() != 32
            || p.hash.iter().all(|&b| b == 0)
            || !valid(p.creator)
            || ![p.id, p.ledger0, p.ledger1]
                .into_iter()
                .all(|a| valid(a) && a != this && a != registry)
            || [p.ledger0, p.ledger1].contains(&p.id)
            || p.ledger0.to_text() >= p.ledger1.to_text()
            || !matches!((p.tier, p.spacing), (500, 10) | (3000, 60) | (10000, 200))
            || rows.iter().any(|r| {
                r.id == p.id
                    || [r.ledger0, r.ledger1].contains(&p.id)
                    || [p.ledger0, p.ledger1].contains(&r.id)
                    || (r.ledger0, r.ledger1, r.tier) == (p.ledger0, p.ledger1, p.tier)
            })
        {
            return Err(DENIED);
        }
        rows.push(p);
    }
    Ok(())
}

pub async fn pools(registry: Principal) -> Listing {
    let this = api::canister_self();
    let first = pool_page(registry, 0, PAGE).await?;
    let mut rows = Vec::new();
    if first.len() != PAGE as usize {
        append(&mut rows, first, registry, this)?;
        return Ok(rows);
    }
    drop(first);
    let start = revision(registry).await?;
    let mut after = 0;
    while rows.len() < MAX {
        let page = pool_page(registry, after, PAGE).await?;
        let short = page.len() < PAGE as usize;
        append(&mut rows, page, registry, this)?;
        if short {
            break;
        }
        after = rows.last().ok_or(DENIED)?.creation;
    }
    if rows.len() == MAX && !pool_page(registry, after, 1).await?.is_empty() {
        return Err(LIMIT);
    }
    if revision(registry).await? != start {
        return Err(REGISTRY_CHANGED);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn label(i: u16) -> Principal {
        Principal::from_slice(&i.to_be_bytes())
    }
    fn entry(i: u16) -> Entry {
        let mut ledgers = [label(1), label(1000 + i)];
        ledgers.sort_by_key(Principal::to_text);
        Entry {
            id: label(100 + i),
            creation: u64::from(i),
            phase: 3,
            hash: vec![1; 32],
            creator: label(2),
            ledger0: ledgers[0],
            ledger1: ledgers[1],
            tier: 3000,
            spacing: 60,
        }
    }

    fn extend(rows: &mut Vec<Entry>, page: Vec<Entry>) -> Result<(), u8> {
        append(rows, page, label(3), label(4))
    }

    #[test]
    fn four_full_pages_probe_and_tail() {
        let mut rows = vec![];
        assert_eq!(extend(&mut rows, (1..=33).map(entry).collect()), Err(LIMIT));
        for n in 0..4 {
            extend(&mut rows, (1..=32).map(|i| entry(i + n * 32)).collect()).unwrap();
        }
        extend(&mut rows, vec![]).unwrap();
        assert_eq!(rows.len(), 128);
        assert_eq!(extend(&mut rows, vec![entry(129)]), Err(LIMIT));
    }

    #[test]
    fn check_across_page_boundaries_including_distinct_tiers() {
        let mut rows = (1..=32).map(entry).collect();
        let same_pair = || Entry {
            creation: 33,
            id: label(133),
            ..entry(1)
        };
        for bad in [
            same_pair(),
            Entry {
                creation: 32,
                ..entry(33)
            },
            Entry {
                id: entry(2).id,
                ..entry(33)
            },
            Entry {
                id: label(4),
                ..entry(33)
            },
            Entry {
                id: label(3),
                ..entry(33)
            },
            Entry {
                id: label(1001),
                ..entry(33)
            },
            Entry {
                ledger0: entry(2).id,
                ..entry(33)
            },
            Entry {
                ledger0: entry(33).ledger1,
                ledger1: entry(33).ledger0,
                ..entry(33)
            },
            Entry {
                phase: 5,
                ..entry(33)
            },
            Entry {
                creator: Principal::management_canister(),
                ..entry(33)
            },
            Entry {
                hash: vec![0; 32],
                ..entry(33)
            },
            Entry {
                hash: vec![1; 31],
                ..entry(33)
            },
            Entry {
                tier: 500,
                ..entry(33)
            },
            Entry {
                spacing: 200,
                ..entry(33)
            },
        ] {
            assert_eq!(extend(&mut rows, vec![bad]), Err(DENIED));
            assert_eq!(rows.len(), 32);
        }
        extend(
            &mut rows,
            vec![Entry {
                tier: 500,
                spacing: 10,
                ..same_pair()
            }],
        )
        .unwrap();
        extend(
            &mut rows,
            vec![Entry {
                tier: 10000,
                spacing: 200,
                creation: 34,
                id: label(134),
                ..same_pair()
            }],
        )
        .unwrap();
    }
}

use super::*;
use crate::book::{Action, BUSY, EXIT_TRIES, INSUFFICIENT, POLICY, apply, decide};
use cdk_rsx::wire::{
    self,
    evolve::{self, Fixed},
};
use cdk_rsx_rechain::block;

const WEEK: u64 = 604_800_000_000_000;
fn id(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn setup() -> Data {
    let mut d = Data::empty();
    d.ledgers = [id(1), id(2)];
    d.policy.receiver = id(3);
    d.policy.activation.creation = 1;
    d.epoch = 1;
    d.inventory = [1000; 2];
    d
}
fn commit(d: &mut Data, now: u64) -> Result<(), u8> {
    let action = Action::Collect {
        receiver: id(3),
        now,
    };
    let encoded = block::encode(&action).unwrap();
    let delta = decide(d, &block::decode(&encoded).unwrap())?;
    apply(d, delta);
    Ok(())
}

#[test]
fn same_commit_two_credits_no_new_slot_or_external_leg() {
    let mut d = setup();
    let pool = id(4);
    let empty = d.claim_page(pool, None, 1).unwrap();
    assert!(empty.entries.is_empty() && empty.next.is_none());
    d.portfolio.protocol = [2, 3];
    assert_eq!(commit(&mut d, 1), Ok(()));
    assert_eq!(d.accounts[0].available, [2, 3]);
    assert_eq!(d.inventory, [998, 997]);
    assert_eq!(d.accounts[0].reserved, [0; 2]);
    assert_eq!(d.accounts[0].high, 0);
    assert_eq!(d.count, 0);
    assert!(d.pending.is_empty());
    assert_eq!(d.amount_state(pool).last_collection_ns, 1);
    assert_eq!(commit(&mut d, 1), Err(POLICY));
    assert_eq!(commit(&mut d, WEEK + 1), Err(BUSY));
    d.portfolio.protocol = [4, 0];
    assert_eq!(commit(&mut d, WEEK), Err(POLICY));
    assert_eq!(d.claims.len(), 1);
    assert_eq!(commit(&mut d, WEEK + 1), Ok(()));
    d.portfolio.protocol = [0, 5];
    d.policy.retired = true;
    d.mode = 1;
    assert_eq!(commit(&mut d, WEEK + 1), Ok(()));
    assert_eq!(d.accounts[0].available, [6, 8]);
    assert_eq!(d.inventory, [994, 992]);
    assert_eq!(d.portfolio.protocol, [0; 2]);
    let page = d.claim_page(pool, None, 16).unwrap();
    assert_eq!(
        page.entries,
        vec![
            ClaimEntry {
                sequence: 1,
                timestamp_ns: 1,
                amount0: 2,
                amount1: 3
            },
            ClaimEntry {
                sequence: 2,
                timestamp_ns: WEEK + 1,
                amount0: 4,
                amount1: 0
            },
            ClaimEntry {
                sequence: 3,
                timestamp_ns: WEEK + 1,
                amount0: 0,
                amount1: 5
            },
        ]
    );
}

#[test]
fn receiver_permission_inventory_and_exits_gate_publication() {
    let mut d = setup();
    d.portfolio.protocol = [1, 1001];
    let wrong = Action::Collect {
        receiver: id(7),
        now: 5,
    };
    assert_eq!(decide(&d, &wrong).err(), Some(POLICY));
    d.mode = 2;
    assert_eq!(commit(&mut d, 5), Err(POLICY));
    d.mode = 0;
    assert_eq!(commit(&mut d, 5), Err(INSUFFICIENT));
    assert!(d.accounts.is_empty());
    assert!(d.claims.is_empty());
    d.inventory = [2000; 2];
    commit(&mut d, 5).unwrap();
    d.accounts[0].exits[0] = EXIT_TRIES;
    d.portfolio.protocol = [1, 0];
    let prior = d.amount_state(id(4));
    assert_eq!(commit(&mut d, 5 + WEEK), Err(BUSY));
    assert_eq!(d.amount_state(id(4)), prior);
    d.portfolio.protocol = [0, 1];
    commit(&mut d, 5 + WEEK).unwrap();
    assert_eq!(d.accounts[0].available, [1, 1002]);
}

#[test]
fn suffix_pages_remain_pinned_and_dense() {
    use ClaimError::*;
    let mut d = setup();
    let pool = id(4);
    d.unindexed_records = 257;
    d.prior_last_ns = 10;
    d.policy.last_collection = 10;
    d.policy.retired = true;
    for i in 1..=35 {
        d.portfolio.protocol = [i, 0];
        commit(&mut d, 10 + i).unwrap();
    }
    for width in 1..=16 {
        let first = d.claim_page(pool, None, width).unwrap();
        assert_eq!((first.unindexed_records, first.prior_last_ns), (257, 10));
        let high = first.high;
        let mut rows = first.entries;
        let mut cursor = first.next;
        d.portfolio.protocol = [0, 1];
        commit(&mut d, 46 + u64::from(width)).unwrap();
        while let Some(c) = cursor {
            let page = d.claim_page(pool, Some(c), width).unwrap();
            assert_eq!(page.high, high);
            rows.extend(page.entries);
            cursor = page.next;
        }
        assert_eq!(rows.len(), high as usize);
        for (i, e) in rows.iter().enumerate() {
            assert_eq!(e.sequence as usize, i + 1);
            assert_eq!(e.amount0, if i < 35 { i as u64 + 1 } else { 0 });
        }
    }
    for limit in [0, 17, 255] {
        assert_eq!(d.claim_page(pool, None, limit), Err(InvalidPage));
    }
    let c = d.claim_page(pool, None, 16).unwrap().next.unwrap();
    for (after, high) in [(0, 1), (1, 1), (3, 2), (5, u32::MAX)] {
        assert_eq!(
            d.claim_page(pool, Some(ClaimCursor { after, high, ..c }), 2),
            Err(InvalidPage)
        );
    }
    for wrong in [
        ClaimCursor { creation: 0, ..c },
        ClaimCursor { pool: id(7), ..c },
        ClaimCursor {
            unindexed_records: 0,
            ..c
        },
    ] {
        assert_eq!(d.claim_page(pool, Some(wrong), 2), Err(WrongPool));
    }
    d.claims.remove(&1);
    assert_eq!(d.claim_page(pool, None, 1), Err(Unavailable));
}

#[test]
fn full_wire_page_and_continuation_fit_published_caps() {
    #[derive(wire::upstream::Wire)]
    #[wire(crate = "::cdk_rsx::wire::upstream")]
    struct Reply(Fixed<Result<ClaimPage, ClaimError>>);
    #[derive(wire::upstream::Wire)]
    #[wire(crate = "::cdk_rsx::wire::upstream")]
    struct Request(Fixed<Option<ClaimCursor>>, Fixed<u8>);
    let pool = Principal::from_slice(&[255; 29]);
    let n = u64::MAX;
    let high = u32::MAX;
    let cursor = ClaimCursor {
        pool,
        creation: n,
        unindexed_records: n,
        after: high - 1,
        high,
    };
    let entry = ClaimEntry {
        sequence: high,
        timestamp_ns: n,
        amount0: n,
        amount1: n,
    };
    let page = ClaimPage {
        pool,
        creation: n,
        ledger0: pool,
        ledger1: pool,
        receiver: pool,
        high,
        unindexed_records: n,
        prior_last_ns: n,
        entries: vec![entry; 16],
        next: Some(cursor.clone()),
    };
    let b = evolve::encode_payload(&Reply(Fixed(Ok(page.clone()))), wire::DEFAULT_LIMITS).unwrap();
    let Reply(Fixed(decoded)) = evolve::decode_payload(&b, wire::DEFAULT_LIMITS).unwrap();
    assert_eq!(decoded, Ok(page));
    let r = evolve::encode_payload(
        &Request(Fixed(Some(cursor.clone())), Fixed(LIMIT)),
        wire::DEFAULT_LIMITS,
    )
    .unwrap();
    let Request(Fixed(decoded), Fixed(limit)) =
        evolve::decode_payload(&r, wire::DEFAULT_LIMITS).unwrap();
    assert_eq!((decoded, limit), (Some(cursor), 16));
    assert!(r.len() < 128 && b.len() < 1024);
    println!("widest Wire request {} and page {} bytes", r.len(), b.len());
}

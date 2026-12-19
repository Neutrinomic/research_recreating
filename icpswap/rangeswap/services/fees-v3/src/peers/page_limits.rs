use super::{Entry, PEER_REPLY, Principal, REGISTRY_PAGE_REPLY, wire};

fn rows(width: usize, tier: u32, large_ids: bool) -> Vec<Entry> {
    let principal = |n: u8| {
        let mut bytes = [0; 29];
        bytes[0] = n;
        bytes[width - 1] = 1;
        Principal::from_slice(&bytes[..width])
    };
    (0..32u8)
        .map(|i| {
            let mut ledgers = [principal(81), principal(90 + i)];
            ledgers.sort_by_key(Principal::to_text);
            Entry {
                id: principal(1 + i),
                creation: if large_ids {
                    u64::MAX - 31 + u64::from(i)
                } else {
                    10 + 2 * u64::from(i)
                },
                phase: 3,
                hash: vec![0xb0; 32],
                creator: Principal::from_slice(&[2; 29]),
                ledger0: ledgers[0],
                ledger1: ledgers[1],
                tier,
                spacing: match tier {
                    500 => 10,
                    3000 => 60,
                    10000 => 200,
                    _ => unreachable!(),
                },
            }
        })
        .collect()
}

// Reproduce both sides of the old refusal and the full V4 page. These
// thresholds are for the pinned 64-bit decoder and four principal fields.
#[test]
fn all_registry_pages_fit_without_changing_other_peers() {
    assert_eq!(usize::BITS, 64);
    assert_eq!(PEER_REPLY.allocation, 128 * 1024);
    assert_eq!(REGISTRY_PAGE_REPLY.allocation, 256 * 1024);
    for limits in [PEER_REPLY, REGISTRY_PAGE_REPLY] {
        assert_eq!(limits.bytes, 16 * 1024);
        assert_eq!(limits.nodes, 8192);
        assert_eq!(limits.depth, wire::DEFAULT_LIMITS.depth);
    }
    let limited = wire::Error::Limit(wire::LimitKind::Allocation);
    let mut cases = 0;
    for width in 10..=29 {
        for tier in [500, 3000, 10000] {
            for large_ids in [false, true] {
                let page = rows(width, tier, large_ids);
                for n in 0..=32 {
                    let expected = &page[..n];
                    let bytes = wire::encode(expected, wire::DEFAULT_LIMITS).unwrap();
                    assert!(bytes.len() <= 16 + 256 * n);
                    let decode = |limits| wire::decode::<Vec<Entry>>(&bytes, limits);
                    let threshold = 17_344 + n * (6_248 + 24 * (width - 10));
                    assert!(threshold <= 17_344 + n * 6704);
                    let exact = wire::Limits {
                        allocation: threshold,
                        ..REGISTRY_PAGE_REPLY
                    };
                    let short = wire::Limits {
                        allocation: threshold - 1,
                        ..REGISTRY_PAGE_REPLY
                    };
                    assert_eq!(decode(short).unwrap_err(), limited);
                    assert_eq!(decode(exact).unwrap(), expected);
                    assert_eq!(decode(REGISTRY_PAGE_REPLY).unwrap(), expected);
                    if threshold <= PEER_REPLY.allocation {
                        assert_eq!(decode(PEER_REPLY).unwrap(), expected);
                    } else {
                        assert_eq!(decode(PEER_REPLY).unwrap_err(), limited);
                    }
                    cases += 1;
                }
            }
        }
    }
    assert_eq!(cases, 3960);
}

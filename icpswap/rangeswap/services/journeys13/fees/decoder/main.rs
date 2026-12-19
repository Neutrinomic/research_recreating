// Standalone native check for the V4 registry -> fee receiver Wire contract.
// The retained receiver's Response::wire uses the same decode function.
use cdk_rsx_wire as wire;
use ic_principal::Principal;
use serde::{Deserialize, Serialize};

const LEGACY: usize = 128 * 1024;
const PAGE: usize = 256 * 1024;
const DENIED: wire::Error = wire::Error::Limit(wire::LimitKind::Allocation);

#[derive(Debug, Deserialize, Serialize, PartialEq)]
pub struct Entry {
    pub id: Principal,
    pub creation: u64,
    pub phase: u8,
    pub hash: Vec<u8>,
    pub creator: Principal,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub tier: u32,
    pub spacing: i32,
}

fn entry_shape(source: &str) -> &str {
    source
        .split_once("pub struct Entry {")
        .unwrap()
        .1
        .split_once('}')
        .unwrap()
        .0
}

fn limits(allocation: usize) -> wire::Limits {
    wire::Limits {
        bytes: 16 * 1024,
        allocation,
        nodes: 8192,
        ..wire::DEFAULT_LIMITS
    }
}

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

fn run() {
    // Refuse drift between the native DTO and the two retained services.
    let shape = entry_shape(include_str!("main.rs"));
    assert_eq!(
        shape,
        entry_shape(include_str!("../../../registry/src/lib.rs"))
    );
    assert_eq!(
        shape,
        entry_shape(include_str!("../../../fees/src/peers.rs"))
    );
    assert_eq!(
        usize::BITS,
        64,
        "these exact thresholds apply to a 64-bit target"
    );
    let mut cases = 0;
    for width in 10..=29 {
        for tier in [500, 3000, 10000] {
            for large_ids in [false, true] {
                let page = rows(width, tier, large_ids);
                for n in 0..=32 {
                    let expected = &page[..n];
                    let encoded = wire::encode(expected, wire::DEFAULT_LIMITS).unwrap();
                    assert!(encoded.len() <= 5378);
                    let decode =
                        |allowance| wire::decode::<Vec<Entry>>(&encoded, limits(allowance));
                    // Probe both sides of the measured 64-bit allocation boundary.
                    // Each of three variable-length principals adds 8 per octet.
                    let threshold = 17_344 + n * (6_248 + 24 * (width - 10));
                    assert_eq!(decode(threshold - 1).unwrap_err(), DENIED);
                    assert_eq!(decode(threshold).unwrap(), expected);
                    assert_eq!(decode(PAGE).unwrap(), expected);
                    if threshold <= LEGACY {
                        assert_eq!(decode(LEGACY).unwrap(), expected);
                    } else {
                        assert_eq!(decode(LEGACY).unwrap_err(), DENIED);
                    }
                    cases += 1;
                    if (width == 10 && tier == 3000 && !large_ids && matches!(n, 18 | 19 | 32))
                        || (width == 29 && tier == 10000 && large_ids && matches!(n, 16 | 17 | 32))
                    {
                        println!(
                            "principal={width} rows={n} bytes={} minimum={threshold} legacy={} candidate=ok",
                            encoded.len(),
                            if threshold <= LEGACY {
                                "ok"
                            } else {
                                "allocation-limit"
                            }
                        );
                    }
                }
            }
        }
    }
    assert_eq!(cases, 3960);
    println!("verified {cases} pages");
}

fn main() {
    run()
}

#[test]
fn registry_pages() {
    run()
}

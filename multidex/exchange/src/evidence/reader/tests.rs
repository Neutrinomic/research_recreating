use super::*;

fn cid(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn page() -> Page {
    Page {
        log_length: 10,
        blocks: vec![Block {
            id: 8,
            block: Value::Map(vec![("tx".into(), Value::Map(vec![]))]),
        }],
        archived_blocks: vec![],
    }
}

fn remote(target: Principal, name: &str) -> Page {
    Page {
        blocks: vec![],
        archived_blocks: vec![Route {
            args: vec![Range {
                start: 8,
                length: 1,
            }],
            callback: Callback::new(target, name.to_owned()),
        }],
        ..page()
    }
}

#[test]
fn decode_recursive_candid_page_and_callback() {
    let raw = encode_one(remote(cid(3), BLOCKS)).unwrap();
    let result: Page = candid::decode_one(&raw).unwrap();
    assert_eq!(route(&result, cid(1), cid(2), 8), Some(cid(3)));
    let raw = encode_one(page()).unwrap();
    let result: Page = candid::decode_one(&raw).unwrap();
    assert!(exact(result, 8, 0).is_some());
}

#[test]
fn require_exactly_one_requested_global_index() {
    assert!(exact(page(), 7, 0).is_none());
    let mut short = page();
    short.log_length = 8;
    assert!(exact(short, 8, 0).is_none());
    let mut replay = page();
    replay.blocks.extend(page().blocks);
    assert!(exact(replay, 8, 0).is_none());
    let mut shifted = page();
    shifted.log_length = 2;
    assert!(exact(shifted, 8, 7).is_some());
    let mut empty = page();
    empty.blocks.clear();
    assert!(exact(empty, 8, 0).is_none());
    assert!(exact(remote(cid(3), BLOCKS), 8, 0).is_none());
}

#[test]
fn restrict_callbacks_to_one_bounded_ledger_directed_read() {
    let accepted = |p: &Page| route(p, cid(1), cid(2), 8).is_some();
    for target in [
        cid(1),
        cid(2),
        Principal::anonymous(),
        Principal::management_canister(),
        Principal::from_slice(&[6, 2]),
    ] {
        assert!(!accepted(&remote(target, BLOCKS)));
    }
    assert!(!accepted(&remote(cid(3), "other")));
    let mut p = remote(cid(3), BLOCKS);
    p.archived_blocks[0].args[0].length = 2;
    assert!(!accepted(&p));
    let mut p = remote(cid(3), BLOCKS);
    p.archived_blocks[0].args[0].start = 7;
    assert!(!accepted(&p));
    let mut p = remote(cid(3), BLOCKS);
    p.blocks = page().blocks;
    assert!(!accepted(&p));
    let mut p = remote(cid(3), BLOCKS);
    p.archived_blocks
        .extend(remote(cid(3), BLOCKS).archived_blocks);
    assert!(!accepted(&p));
}

#[test]
fn require_directory_membership_and_unambiguous_range() {
    let entry = |n, start, end| Archive {
        canister_id: cid(n),
        start,
        end,
    };
    assert_eq!(listed(&[entry(3, 5, 8)], cid(3), 8), Some(5));
    assert_eq!(listed(&[entry(4, 5, 8)], cid(3), 8), None);
    assert_eq!(listed(&[entry(3, 5, 7)], cid(3), 8), None);
    assert_eq!(listed(&[entry(3, 5, 8), entry(4, 8, 10)], cid(3), 8), None);
    assert_eq!(listed(&[entry(3, 5, 8), entry(4, 9, 8)], cid(3), 8), None);
    assert_eq!(listed(&[], cid(3), 8), None);
}

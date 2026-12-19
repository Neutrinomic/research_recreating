use super::*;
use crate::evidence::reader::{Callback, Route};

fn who(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn page(ids: &[u64], routes: &[(u8, u128, u128)], log_length: u128) -> Page {
    Page {
        log_length,
        blocks: ids
            .iter()
            .map(|id| Block {
                id: (*id).into(),
                block: Value::Nat((*id).into()),
            })
            .collect(),
        archived_blocks: routes
            .iter()
            .map(|&(n, start, length)| Route {
                args: vec![Range { start, length }],
                callback: Callback::new(who(n), BLOCKS.to_owned()),
            })
            .collect(),
    }
}
fn start(p: Page) -> Option<Plan> {
    plan(p, who(1), who(2), 0, None)
}

#[test]
fn join_two_authenticated_archives_to_the_live_tail() {
    let p = start(page(&[4, 5, 6, 7], &[(4, 2, 2), (3, 0, 2)], 13)).unwrap();
    assert_eq!(p.tip, 13);
    assert_eq!(p.live.len(), 4);
    let list = [
        Archive {
            canister_id: who(3),
            start: 0,
            end: 1,
        },
        Archive {
            canister_id: who(4),
            start: 2,
            end: 3,
        },
    ];
    assert_eq!(authorized(&list, &p.archived[0]), Some(0));
    assert_eq!(authorized(&list, &p.archived[1]), Some(2));
    let segment = &p.archived[1];
    assert!(extract(page(&[2, 3], &[], 2), segment, 2).is_some());
    for bad in [
        page(&[2], &[], 2),
        page(&[2, 2], &[], 2),
        page(&[3, 2], &[], 2),
        page(&[2, 3], &[], 1),
        page(&[2, 3], &[(3, 0, 1)], 2),
    ] {
        assert!(extract(bad, segment, 2).is_none());
    }
    let split = [
        Archive {
            canister_id: who(4),
            start: 2,
            end: 2,
        },
        Archive {
            canister_id: who(5),
            start: 3,
            end: 3,
        },
    ];
    assert_eq!(authorized(&split, segment), None);
}

#[test]
fn reject_every_gap_overlap_unlisted_callback_and_out_of_bound_page() {
    for bad in [
        page(&[0, 2], &[], 3),
        page(&[0, 1, 1], &[], 3),
        page(&[1, 2], &[], 2),
        page(&[2], &[(3, 1, 1)], 3),
        page(&[2], &[(3, 0, 2), (4, 1, 1)], 3),
        page(&[1], &[(3, 0, 0)], 2),
        page(&[], &[(3, 0, u128::MAX)], 2),
        page(&[], &[(3, 0, 9)], 9),
        page(&[], &[(1, 0, 1)], 1),
        page(&[], &[(2, 0, 1)], 1),
        page(&[0], &[], u128::MAX),
    ] {
        assert!(start(bad).is_none());
    }
    assert!(start(page(&[], &[], 0)).is_some());
}

#[test]
fn never_extend_a_frozen_end_or_use_an_unanchored_cursor() {
    assert_eq!(width(0, None), Some(8));
    assert_eq!(width(8, Some(11)), Some(3));
    assert_eq!(width(8, None), None);
    assert_eq!(width(8, Some(8)), None);
    assert_eq!(width(9, Some(8)), None);
    let p = plan(page(&[8, 9, 10], &[], 38), who(1), who(2), 8, Some(11)).unwrap();
    assert_eq!(p.tip, 11);
    assert!(plan(page(&[8, 9, 10], &[], 10), who(1), who(2), 8, Some(11)).is_none());
    assert!(plan(page(&[8, 9, 10, 11], &[], 12), who(1), who(2), 8, Some(11)).is_none());
}

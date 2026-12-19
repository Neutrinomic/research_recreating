use super::*;
use crate::{Receipt, state::*};
use cdk_rsx::Principal;

fn fixture(kind: u8, status: u8, attempts: u8) -> (Box<Data>, Transfer, Principal) {
    let owner = Principal::from_slice(&[42, 1]);
    let reserve = Principal::from_slice(&[3, 1]);
    let tx = Transfer {
        kind,
        status,
        attempts,
        owner: 1,
        asset: 0,
        key: 9,
        codec: 1,
        amount: 20_000,
        fee: 1000,
        created: SECOND,
        expires: 61 * SECOND,
        destination: if kind == 2 { owner } else { reserve },
        last_send: 4 * SECOND,
        ..Transfer::default()
    };
    let mut d = Box::new(Data::default());
    d.ledger[0] = Principal::from_slice(&[7, 1]);
    d.count = 1;
    d.moves = 1;
    d.transfers[0] = tx;
    d.user_mut(1).who = owner;
    if kind == 2 {
        d.user_mut(1).locked[0] = tx.amount + tx.fee;
    }
    (d, tx, owner)
}

#[test]
fn negative_proof_is_contiguous_and_pinned_to_the_first_read() {
    for kind in [1, 2] {
        for status in [2, 3] {
            for attempts in [1, 2] {
                let (d, tx, who) = fixture(kind, status, attempts);
                let now = tx.created + DELAY + 1;
                let start = page(&tx, who, now, 8, 11);
                for (fault, error) in [
                    (
                        Action {
                            when: now - 1,
                            ..start
                        },
                        12,
                    ),
                    (Action { side: 0, ..start }, 9),
                    (
                        Action {
                            amount: tx.amount + 1,
                            ..start
                        },
                        15,
                    ),
                    (
                        Action {
                            profile: 2,
                            ..start
                        },
                        15,
                    ),
                    (
                        Action {
                            target_price: 0,
                            ..start
                        },
                        15,
                    ),
                    (Action { index: 8, ..start }, 9),
                    (Action { price: 7, ..start }, 15),
                    (page(&tx, who, now, 11, 11), 15),
                    (Action { op: 21, ..start }, 15),
                ] {
                    assert_eq!(engine::decide(&d, &fault).err(), Some(error));
                }
                let middle = engine::decide(&d, &start).unwrap();
                let t = middle.transfers[0];
                assert_eq!(t.status, status);
                assert_eq!(Receipt::from(t).block, 0);
                assert_eq!(middle.user(1).locked, d.user(1).locked);
                assert_eq!(engine::decide(&middle, &start).err(), Some(9));
                for bad_end in [8, 9, 12] {
                    let bad = page(&t, who, now, bad_end, bad_end);
                    assert_eq!(engine::decide(&middle, &bad).err(), Some(15));
                }
                let last = page(&t, who, now, 11, 11);
                let absent = engine::decide(&middle, &last).unwrap();
                assert_eq!(absent.transfers[0].status, 7);
                assert_eq!(absent.user(1).locked[0], 0);
                assert_eq!(absent.user(1).free[0], if kind == 2 { 21_000 } else { 0 });
                assert_eq!(engine::decide(&absent, &last).err(), Some(9));
                let paid = Action {
                    index: 9,
                    ..Action::new(who, 6, 9)
                };
                assert_eq!(engine::decide(&absent, &paid).err(), Some(15));

                // A concurrent independently authenticated posting wins.
                let posted = engine::decide(&middle, &paid).unwrap();
                assert_eq!(posted.transfers[0].block, 9);
                assert_eq!(engine::decide(&posted, &last).err(), Some(9));
                assert_eq!(
                    posted.user(1).free[0],
                    if kind == 1 { tx.amount } else { 0 }
                );
            }
        }
    }
}

#[test]
fn only_an_exchange_send_can_be_closed_by_an_ordered_read() {
    for (kind, status, attempts) in [
        (3, 1, 0),
        (2, 1, 0),
        (2, 4, 1),
        (2, 5, 1),
        (2, 6, 0),
        (2, 7, 1),
    ] {
        let (d, t, who) = fixture(kind, status, attempts);
        let action = page(&t, who, t.created + DELAY + 1, 0, 0);
        assert_eq!(engine::decide(&d, &action).err(), Some(9));
    }
}

use super::*;
use crate::evidence::tests::{alice, block, fields, request, reserve};
use Value::{Blob, Map, Nat, Text};

fn genesis() -> Value {
    Map(vec![
        ("ts".into(), Nat(600)),
        (
            "tx".into(),
            Map(vec![
                ("op".into(), Text("mint".into())),
                ("amt".into(), Nat(1234)),
                ("to".into(), account(alice(), None)),
                ("ts".into(), Nat(600)),
            ]),
        ),
    ])
}

fn approve() -> Value {
    let mut tx = fields(1);
    tx.retain(|(k, _)| k != "to");
    tx[0].1 = Text("approve".into());
    tx.push(("expires_at".into(), Nat(10000)));
    tx.push(("expected_allowance".into(), Nat(0)));
    block(tx)
}

fn page(rows: &[Value], start: u64, end: u64, kind: u8) -> Option<Scan> {
    classify(rows, start, end, reserve(), alice(), &request(kind))
}

#[test]
fn identify_pinned_pull_and_payout_across_other_operations() {
    for kind in [1, 2] {
        let rows = [genesis(), approve(), block(fields(kind)), approve()];
        assert_eq!(page(&rows, 0, 4, kind), Some(Scan::Found(2)));
        assert_eq!(
            page(&rows, 0, 4, 3 - kind),
            Some(Scan::Progress { next: 4, tip: 4 })
        );
        assert_eq!(page(&rows, 0, 4, 3), None);
    }
    let burn = block(vec![
        ("op".into(), Text("burn".into())),
        ("amt".into(), Nat(10)),
        ("from".into(), account(alice(), None)),
    ]);
    assert_eq!(
        page(&[burn], 1, 2, 1),
        Some(Scan::Progress { next: 2, tip: 2 })
    );
}

#[test]
fn advance_only_with_complete_unambiguous_history() {
    let mut rows = vec![genesis()];
    rows.extend((1..PAGE).map(|_| approve()));
    assert_eq!(
        page(&rows, 0, 13, 1),
        Some(Scan::Progress { next: 8, tip: 13 })
    );
    rows.pop();
    assert_eq!(page(&rows, 0, 13, 1), None);
    assert_eq!(page(&[], 0, 0, 1), Some(Scan::Progress { next: 0, tip: 0 }));
    assert_eq!(page(&[block(fields(2)), block(fields(2))], 9, 11, 2), None);
    assert_eq!(page(&[block(fields(2)), Map(vec![])], 9, 11, 2), None);
    assert_eq!(page(&[block(fields(1))], 8, 9, 1), Some(Scan::Found(8)));
    assert_eq!(page(&[genesis()], 8, 9, 1), None);
}

#[test]
fn ambiguous_fees_omitted_fields_and_unrecognized_rows_block_absence() {
    for kind in [1, 2] {
        for name in ["memo", "fee", "ts", "from", "to", "amt", "op", "spender"] {
            if name == "spender" && kind == 2 {
                continue;
            }
            let mut row = fields(kind);
            row.retain(|(k, _)| k != name);
            assert_eq!(page(&[block(row)], 1, 2, kind), None, "{kind} {name}");
        }
        for (name, value) in [
            ("fee", Nat(999)),
            ("fee", Value::Int(10)),
            ("op", Text("new".into())),
            ("to", Value::Array(vec![])),
            ("ts", Nat(u128::MAX)),
            ("memo", Blob(vec![0; 33])),
        ] {
            let mut row = fields(kind);
            row.iter_mut().find(|(k, _)| k == name).unwrap().1 = value;
            assert_eq!(page(&[block(row)], 1, 2, kind), None, "{kind} {name}");
        }
        let mut row = fields(kind);
        row.push(("amt".into(), Nat(3)));
        assert_eq!(page(&[block(row)], 1, 2, kind), None);
        let mut tx = request(kind);
        tx.codec = 2;
        assert_eq!(classify(&[genesis()], 0, 1, reserve(), alice(), &tx), None);
    }
}

#[test]
fn valid_different_transfers_do_not_count_as_the_saved_attempt() {
    for (name, value) in [("memo", Blob(vec![1])), ("ts", Nat(999)), ("amt", Nat(103))] {
        let mut row = fields(2);
        row.iter_mut().find(|(k, _)| k == name).unwrap().1 = value;
        assert_eq!(
            page(&[block(row)], 1, 2, 2),
            Some(Scan::Progress { next: 2, tip: 2 })
        );
    }
    let mut row = fields(2);
    row.retain(|(k, _)| k != "fee");
    let Map(mut rows) = block(row) else {
        unreachable!()
    };
    rows.push(("fee".into(), Nat(10)));
    assert_eq!(page(&[Map(rows)], 1, 2, 2), None);
}

// An ICRC-1 transfer between the very same accounts, with no optional
// metadata, can use either an explicit fee or the ledger's default fee.
fn direct(kind: u8, explicit_fee: bool) -> Value {
    let mut row = fields(kind);
    row.retain(|(k, _)| !matches!(k.as_str(), "spender" | "memo" | "ts"));
    if explicit_fee {
        return block(row);
    }
    row.retain(|(k, _)| k != "fee");
    let Map(mut fields) = block(row) else {
        unreachable!()
    };
    fields.push(("fee".into(), Nat(10)));
    Map(fields)
}

#[test]
fn ordinary_direct_transfer_is_distinct_from_the_delegated_pull() {
    for explicit in [false, true] {
        assert_eq!(
            page(&[direct(1, explicit)], 4, 5, 1),
            Some(Scan::Progress { next: 5, tip: 5 })
        );
        assert_eq!(
            page(&[direct(1, explicit), block(fields(1))], 4, 6, 1),
            Some(Scan::Found(5))
        );
        // Payouts use the direct method too. Missing metadata stays ambiguous.
        assert_eq!(page(&[direct(2, explicit)], 4, 5, 2), None);
    }
    // Even one surviving V1 identifier could indicate incomplete evidence.
    for keep in ["spender", "memo", "ts"] {
        let mut row = fields(1);
        row.retain(|(k, _)| k == keep || !matches!(k.as_str(), "spender" | "memo" | "ts"));
        assert_eq!(page(&[block(row)], 4, 5, 1), None, "{keep}");
    }
}

#[test]
fn only_nonzero_well_formed_subaccounts_distinguish_the_same_owner() {
    for kind in [1, 2] {
        for name in ["from", "to"] {
            for (sub, different) in [
                (vec![0; 32], false),
                (vec![1; 31], false),
                (vec![1; 33], false),
                (ledger::spender(1).to_vec(), true),
            ] {
                let mut row = fields(kind);
                let Value::Array(account) = &mut row.iter_mut().find(|(k, _)| k == name).unwrap().1
                else {
                    unreachable!()
                };
                account.push(Blob(sub));
                assert_eq!(
                    page(&[block(row)], 4, 5, kind),
                    different.then_some(Scan::Progress { next: 5, tip: 5 }),
                    "kind {kind} {name}"
                );
            }
        }
    }
}

#[test]
fn malformed_direct_transfer_still_blocks_the_whole_page() {
    for (name, value) in [
        ("spender", Value::Array(vec![])),
        ("memo", Blob(vec![0; 33])),
        ("to", account(reserve(), Some([7; 32]))),
        ("unknown", Nat(1)),
    ] {
        let Map(mut map) = direct(1, false) else {
            unreachable!()
        };
        let Map(row) = &mut map.iter_mut().find(|(k, _)| k == "tx").unwrap().1 else {
            unreachable!()
        };
        // Adding a second "to" is invalid, regardless of its subaccount.
        row.push((name.into(), value));
        assert_eq!(page(&[block(fields(1)), Map(map)], 4, 6, 1), None, "{name}");
    }
}

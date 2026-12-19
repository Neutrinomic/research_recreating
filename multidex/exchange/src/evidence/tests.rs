use super::*;
use Value::{Array, Blob, Map, Nat, Text};

pub(super) fn alice() -> Principal {
    Principal::from_slice(&[42, 2])
}

pub(super) fn reserve() -> Principal {
    Principal::from_slice(&[7, 1])
}

pub(super) fn request(kind: u8) -> Transfer {
    Transfer {
        asset: 1,
        codec: 1,
        fee: 10,
        amount: 4_567,
        key: 0x1234,
        destination: if kind == 2 { alice() } else { reserve() },
        kind,
        created: 987,
        ..Transfer::default()
    }
}

// Independent fixture following the installed ledger's ICRC-3 map shape.
pub(super) fn fields(kind: u8) -> Vec<(String, Value)> {
    let source = if kind == 2 { reserve() } else { alice() };
    let destination = if kind == 2 { alice() } else { reserve() };
    let mut fields = vec![
        ("op".into(), Text("xfer".into())),
        ("amt".into(), Nat(4567)),
        ("fee".into(), Nat(10)),
        ("from".into(), Array(vec![Blob(source.as_slice().to_vec())])),
        (
            "to".into(),
            Array(vec![Blob(destination.as_slice().to_vec())]),
        ),
        (
            "memo".into(),
            Blob(b"MDX1\x00\x00\x00\x00\x00\x00\x12\x34".to_vec()),
        ),
        ("ts".into(), Nat(987)),
    ];
    if kind == 1 {
        let mut sub = vec![0; 32];
        sub[30..].copy_from_slice(&[0x12, 0x34]);
        fields.push((
            "spender".into(),
            Array(vec![Blob(reserve().as_slice().to_vec()), Blob(sub)]),
        ));
    }
    fields
}

pub(super) fn block(tx: Vec<(String, Value)>) -> Value {
    Map(vec![
        ("phash".into(), Blob(vec![15; 32])),
        ("ts".into(), Nat(1000)),
        ("tx".into(), Map(tx)),
    ])
}

fn accepts(tx: Vec<(String, Value)>, req: Transfer) -> bool {
    matches_transfer(&block(tx), 1, reserve(), alice(), &req)
}

#[test]
fn three_transfer_shapes_are_mutually_exclusive() {
    for kind in 1..=3 {
        for attempted in 1..=3 {
            assert_eq!(accepts(fields(kind), request(attempted)), kind == attempted);
        }
        let mut altered = request(kind);
        altered.created += 1;
        assert_eq!(accepts(fields(kind), altered), kind == 3);
        assert!(!matches_transfer(
            &block(fields(kind)),
            1,
            reserve(),
            Principal::from_slice(&[4, 2]),
            &request(kind)
        ));
    }
}

#[test]
fn prepared_push_binds_creation_time_and_unprepared_push_still_requires_it() {
    let mut tx = request(3);
    tx.expires = 1200;
    assert!(accepts(fields(3), tx));
    tx.created += 1;
    assert!(!accepts(fields(3), tx));
    tx.expires = 0;
    assert!(accepts(fields(3), tx));
    for bad in [Nat(0), Nat(u128::MAX), Value::Int(987)] {
        let mut row = fields(3);
        row.iter_mut().find(|(k, _)| k == "ts").unwrap().1 = bad;
        assert!(!accepts(row, tx));
    }
}

#[test]
fn match_the_fee_recorded_before_a_schedule_change() {
    for kind in 1..=3 {
        let mut old = request(kind);
        old.fee = 7;
        let mut historical = fields(kind);
        historical.iter_mut().find(|(k, _)| k == "fee").unwrap().1 = Nat(old.fee);
        assert!(accepts(historical, old));
        assert!(!accepts(fields(kind), old));
    }
}

#[test]
fn reject_missing_or_unknown_transfer_codec() {
    for kind in 1..=3 {
        for codec in [0, 2, u8::MAX] {
            let tx = Transfer {
                codec,
                ..request(kind)
            };
            assert!(!accepts(fields(kind), tx));
        }
    }
}

#[test]
fn refuse_partial_or_ambiguous_evidence() {
    for kind in 1..=3 {
        let req = request(kind);
        for i in 0..fields(kind).len() {
            let mut short = fields(kind);
            short.remove(i);
            assert!(!accepts(short, req));
            let mut duplicate = fields(kind);
            duplicate[i] = fields(kind).swap_remove((i + 1) % duplicate.len());
            assert!(!accepts(duplicate, req));
        }
        let mut extra = fields(kind);
        extra.push(("op".into(), Text("xfer".into())));
        assert!(!accepts(extra, req));
    }
}

#[test]
fn reject_wrong_kind_amount_fee_accounts_memo_and_timestamp() {
    for (name, value) in [
        ("op", Text("approve".into())),
        ("amt", Nat(4568)),
        ("fee", Nat(9)),
        ("fee", Value::Int(10)),
        ("memo", Blob(vec![0; 12])),
        ("from", account(alice(), Some([0; 32]))),
        ("to", account(reserve(), Some([5; 32]))),
        ("spender", account(reserve(), Some([7; 32]))),
        ("ts", Nat(988)),
        ("ts", Nat(u128::MAX)),
    ] {
        let mut changed = fields(1);
        changed.iter_mut().find(|(k, _)| k == name).unwrap().1 = value;
        assert!(!accepts(changed, request(1)), "{name}");
    }
    let mut altered = request(3);
    altered.asset = u8::MAX;
    assert!(!accepts(fields(3), altered));
    for kind in 1..=3 {
        let mut other = request(kind);
        other.destination = Principal::from_slice(&[9, 1]);
        assert!(!accepts(fields(kind), other));
    }
}

#[test]
fn transfer_schema_is_closed_and_genesis_has_no_parent() {
    let req = request(3);
    let Map(mut rows) = block(fields(3)) else {
        unreachable!()
    };
    rows[0].1 = Blob(vec![0; 31]);
    assert!(!matches_transfer(&Map(rows), 1, reserve(), alice(), &req));
    let Map(mut rows) = block(fields(3)) else {
        unreachable!()
    };
    rows.remove(0);
    let genesis = Map(rows);
    assert!(matches_transfer(&genesis, 0, reserve(), alice(), &req));
    assert!(!matches_transfer(&genesis, 1, reserve(), alice(), &req));
    let Map(mut rows) = block(fields(3)) else {
        unreachable!()
    };
    rows.push(("btype".into(), Text("1mint".into())));
    assert!(!matches_transfer(&Map(rows), 1, reserve(), alice(), &req));
}

use super::*;

fn who(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn fixture() -> (Data, Key, Terms) {
    let k = Key {
        owner: who(1),
        ledger: who(4),
        asset: None,
    };
    let mut d = Data::empty();
    assert!(d.set_trust(k.ledger, true));
    (
        d,
        k,
        Terms {
            id: 1,
            gross: 100,
            fee: 2,
            expires: 1000,
        },
    )
}

fn start(d: &mut Data, k: Key, t: Terms) -> (usize, Entry) {
    let p = d.probe(k, Some(t), 1, true, 10).ok().unwrap();
    d.begin(p, (100, 2), 1, 10).ok().unwrap()
}

#[test]
fn same_window_for_both_methods_and_exact_rollover() {
    let (mut d, k, t) = fixture();
    for i in 0..10 {
        assert!(d.probe(k, (i % 2 == 0).then_some(t), 1, true, i).is_ok());
    }
    assert_eq!(
        d.probe(k, None, 1, true, MINUTE - 1).err().unwrap().code,
        LIMIT
    );
    assert!(
        d.probe(Key { owner: who(2), ..k }, None, 1, true, MINUTE - 1)
            .is_ok()
    );
    assert!(d.probe(k, None, 1, true, MINUTE).is_ok());
    assert_eq!(d.quota[0].calls, 1);
}

#[test]
fn stale_observations_and_policy_cannot_dispatch() {
    let (mut d, k, t) = fixture();
    let p = d.probe(k, Some(t), 1, true, 0).ok().unwrap();
    for (gross, fee, epoch, now) in [
        (101, 2, 1, 9),
        (100, 1, 1, 9),
        (100, 2, 2, 9),
        (100, 2, 1, t.expires),
    ] {
        assert_eq!(
            d.begin(p, (gross, fee), epoch, now).err().unwrap().code,
            STALE
        );
    }
    assert!(d.set_trust(k.ledger, false));
    assert!(d.set_trust(k.ledger, true));
    assert_eq!(d.begin(p, (100, 2), 1, 9).err().unwrap().code, STALE);
    assert!(d.lookup(k).is_none());
}

#[test]
fn late_block_zero_prevents_overwrite_and_late_callback() {
    let (mut d, k, t) = fixture();
    let next = Terms { id: 2, ..t };
    let race = d.probe(k, Some(next), 1, true, 9).ok().unwrap();
    let (i, e) = start(&mut d, k, t);
    assert_eq!(d.begin(race, (100, 2), 1, 10).err().unwrap().code, BUSY);
    assert_eq!(d.finish(i, e, Outcome::Unknown).state, UNKNOWN);
    assert_eq!(
        d.probe(k, Some(t), 1, true, 11).err().unwrap().state,
        UNKNOWN
    );
    assert_eq!(
        d.probe(k, Some(next), 1, true, 11).err().unwrap().code,
        BUSY
    );
    assert_eq!(d.finish(i, e, Outcome::Paid(0)).block, Some(0));
    assert_eq!(d.finish(i, e, Outcome::Unknown).state, PAID);
    let (n, f) = start(&mut d, k, next);
    assert_eq!(i, n);
    assert_ne!(e.transfer(who(6), i).memo, f.transfer(who(6), n).memo);
    assert_eq!(d.finish(i, e, Outcome::Paid(0)).code, STALE);
    assert_eq!(d.finish(n, f, Outcome::Refused).state, REFUSED);
    let (a, b) = start(&mut d, k, Terms { id: 3, ..t });
    assert_eq!(d.finish(a, b, Outcome::Paid(0)).state, DISPUTED);
    assert_eq!(
        d.probe(k, Some(t), 1, true, 12).err().unwrap().code,
        CONFLICT
    );
}

#[test]
fn pin_destination_and_quarantine_reused_block() {
    let (mut d, k, t) = fixture();
    let pool = who(8);
    assert!(!k.valid(pool, [k.ledger, who(9)]));
    assert!(
        !Key {
            owner: Principal::from_slice(&[]),
            ..k
        }
        .valid(pool, [who(3), who(9)])
    );
    assert!(
        !Key {
            owner: Principal::anonymous(),
            ..k
        }
        .valid(pool, [who(3), who(9)])
    );
    let (i, e) = start(&mut d, k, t);
    let transfer = e.transfer(pool, i);
    assert_eq!(
        (
            transfer.kind,
            transfer.owner,
            transfer.subaccount,
            transfer.amount
        ),
        (3, k.owner, None, 98)
    );
    assert_eq!(d.finish(i, e, Outcome::Paid(0)).state, PAID);
    let (j, f) = start(&mut d, Key { owner: who(2), ..k }, t);
    assert_ne!(transfer.memo, f.transfer(pool, j).memo);
    assert_eq!(d.finish(j, f, Outcome::Paid(0)).state, DISPUTED);
    assert_eq!(
        d.entries[i],
        Entry {
            state: PAID,
            has_receipt: true,
            ..e
        }
    );
}

#[test]
fn independent_pair_indices_and_payment_history() {
    let (mut d, k, t) = fixture();
    let pair = [who(10), who(11)];
    let a = Key {
        ledger: pair[0],
        asset: Some(0),
        ..k
    };
    let b = Key {
        ledger: pair[1],
        asset: Some(1),
        ..k
    };
    let pool = who(20);
    assert!(a.valid(pool, pair));
    assert!(b.valid(pool, pair));
    assert!(!Key { asset: None, ..a }.valid(pool, pair));
    assert!(
        !Key {
            asset: Some(1),
            ..a
        }
        .valid(pool, pair)
    );
    assert!(
        !Key {
            owner: Principal::from_slice(&[]),
            ..a
        }
        .valid(pool, pair)
    );
    assert!(!Key { owner: pool, ..b }.valid(pool, pair));

    // The full foreign table and its live quota windows do not reserve either
    // pair token's slots. Each return has its own memo and receipt domain.
    for i in 1..=128 {
        let (index, entry) = start(&mut d, Key { owner: who(i), ..k }, t);
        assert_eq!(d.finish(index, entry, Outcome::Paid(i.into())).state, PAID);
    }
    let (i, one) = start(&mut d, a, t);
    let (j, two) = start(&mut d, b, t);
    assert_ne!(one.transfer(pool, i).memo, two.transfer(pool, j).memo);
    assert_eq!(d.finish(i, one, Outcome::Unknown).state, UNKNOWN);
    assert_eq!(d.finish(j, two, Outcome::Paid(0)).state, PAID);
    assert_eq!(d.finish(i, one, Outcome::Paid(0)).state, PAID);
    let (n, later) = start(&mut d, a, Terms { id: 2, ..t });
    assert_eq!(n, i);
    assert_eq!(d.finish(i, one, Outcome::Refused).code, STALE);
    assert_eq!(d.finish(n, later, Outcome::Paid(1)).state, PAID);
    let (m, other) = start(&mut d, Key { owner: who(2), ..a }, t);
    assert_eq!(d.finish(m, other, Outcome::Paid(1)).state, DISPUTED);
    assert_eq!(d.lookup(b).unwrap().1.block, 0);
    assert_eq!(d.lookup(a).unwrap().1.block, 1);
    assert_eq!(d.lookup(k).unwrap().1.block, 1);
}

#[test]
fn only_current_trust_generation_can_prove_a_foreign_return() {
    let (mut d, k, _) = fixture();
    let before = d.version;
    assert!(d.authorized(k, before));
    assert!(d.set_trust(k.ledger, false));
    assert!(!d.authorized(k, before));
    assert!(d.set_trust(k.ledger, true));
    assert!(!d.authorized(k, before));
    assert!(d.authorized(k, d.version));
}

use super::*;
use crate::book::{Action, DEPOSIT_FROM, PAID, RELEASED, Terms, apply, decide};
use cdk_rsx_rechain::block;

fn principal(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn append(d: &mut Data, event: Action) {
    let bytes = block::encode(&event).unwrap();
    let delta = decide(d, &block::decode(&bytes).unwrap()).unwrap();
    apply(d, delta);
}

fn start() -> Data {
    let mut d = Data::empty();
    append(
        &mut d,
        Action::Configure {
            ledgers: [principal(2), principal(3)],
            fees: [2, 3],
        },
    );
    d
}

fn admit(d: &mut Data, slot: u32) {
    assert_eq!(d.count, slot);
    let id = u64::from(slot / 2 + 1);
    let owner = principal(5 + (slot % 2) as u8);
    append(
        d,
        Action::Admit {
            owner,
            terms: Terms {
                id,
                route: DEPOSIT_FROM,
                amount: 10,
                fees: [2, 3],
                expires: 1000,
                zero_for_one: true,
                ..Default::default()
            },
            now: 1,
            execution: u64::from(slot + 1),
        },
    );
    append(
        d,
        Action::Send {
            slot,
            leg: 0,
            execution: u64::from(slot + 1),
            now: 2,
            args: vec![1],
        },
    );
}

fn finish(d: &mut Data, slot: u32, paid: bool) {
    append(
        d,
        Action::Finish {
            slot,
            leg: 0,
            execution: u64::from(slot + 1),
            now: 3,
            verdict: if paid { PAID } else { RELEASED },
            block: u64::from(slot),
        },
    );
}

fn numbers(rows: &[Transaction]) -> Vec<u32> {
    rows.iter().map(|r| r.transaction).collect()
}

#[test]
fn old_unknown_settles_before_at_or_after_scan_without_reordering_the_cut() {
    for advance in 0..=3 {
        for paid in [true, false] {
            let mut d = start();
            for slot in 0..3 {
                admit(&mut d, slot);
            }
            finish(&mut d, 2, true);
            finish(&mut d, 0, true);
            assert_eq!(numbers(&d.transactions_page(None, None)), [3, 1]);
            assert_eq!(d.pending.len(), 1);
            // Simulate the C12 conversion. The old book has no export state.
            d.transactions = Queue::new(3, 2);
            d.index_transactions(advance);
            admit(&mut d, 3);
            finish(&mut d, 3, true);
            finish(&mut d, 1, paid);
            let visible = d.transactions.visible();
            assert_eq!(visible, [0, 1, 1, 4][advance as usize]);
            assert_eq!(d.transactions_page(None, None).len(), visible as usize);
            if advance < 3 {
                assert!(d.export_record(3).is_none());
            }
            d.index_transactions(u32::MAX);
            assert_eq!(numbers(&d.transactions_page(None, None)), [1, 3, 4, 2]);
            assert!(d.transactions.late.is_empty());
            assert_eq!(d.transactions.completed, 4);
            let saved = d.transactions_page(Some(0), None);
            assert!(d.acknowledge(principal(1), principal(1), 0, &saved[1..3]));
            d.index_transactions(100);
            assert_eq!(numbers(&d.transactions_page(None, None)), [1, 2]);
            assert_eq!(saved, d.transactions_page(Some(0), None));
            assert_eq!(d.accounts[1].available[0], if paid { 20 } else { 10 });
        }
    }
}

#[test]
fn sparse_echo_rolls_back_whole_batch_and_preserves_credit_and_saved_receipts() {
    let mut d = start();
    let pool = principal(1);
    for slot in 0..105 {
        admit(&mut d, slot);
        finish(&mut d, slot, true);
    }
    for limit in [None, Some(100), Some(u32::MAX)] {
        assert_eq!(d.transactions_page(None, limit).len(), 100);
    }
    assert!(d.transactions_page(None, Some(0)).is_empty());
    assert!(d.transactions_page(Some(u32::MAX), None).is_empty());
    let saved = d.transactions_page(None, None);
    let full = d.transactions_page(Some(100), None);
    assert_eq!(numbers(&full), [101, 102, 103, 104, 105]);
    let counts = (
        d.accounts[0].available,
        d.accounts[1].available,
        d.receipts.len(),
        d.count,
    );
    assert!(!d.acknowledge(pool, principal(8), 0, &saved));
    assert!(!d.acknowledge(pool, pool, 1, &saved));
    assert!(!d.acknowledge(pool, pool, 0, &vec![saved[1].clone(); 101]));
    let mut bad = saved.clone();
    bad[99].record = saved[0].record.clone();
    assert!(!d.acknowledge(pool, pool, 0, &bad));
    bad[99] = saved[99].clone();
    bad[99].transaction = 1;
    assert!(!d.acknowledge(pool, pool, 0, &bad));
    bad[99].sequence = u32::MAX;
    assert!(!d.acknowledge(pool, pool, 0, &bad));
    assert_eq!(d.transactions_page(None, None), saved);
    assert!(d.acknowledge(pool, pool, 0, &[]));
    assert!(d.acknowledge(
        pool,
        pool,
        0,
        &[saved[99].clone(), saved[2].clone(), saved[2].clone()]
    ));
    assert_eq!(d.transactions.acknowledged, 2);
    assert_eq!(numbers(&d.transactions_page(None, Some(4))), [1, 2, 4, 5]);
    assert!(d.acknowledge(pool, pool, 0, &saved));
    assert!(d.acknowledge(pool, pool, 0, &saved));
    assert_eq!(d.transactions.acknowledged, 100);
    assert_eq!(d.transactions_page(None, None), full);
    assert_eq!(d.transactions_page(Some(0), None), saved);
    assert_eq!(
        counts,
        (
            d.accounts[0].available,
            d.accounts[1].available,
            d.receipts.len(),
            d.count
        )
    );
}

#[test]
fn hidden_tail_is_exposed_only_once_after_bounded_legacy_scan() {
    let mut d = start();
    for slot in 0..101 {
        admit(&mut d, slot);
    }
    d.transactions = Queue::new(101, 0);
    finish(&mut d, 100, false);
    d.index_transactions(0);
    assert_eq!(d.transactions.scanned, 0);
    d.index_transactions(u32::MAX);
    assert_eq!(d.transactions.scanned, 100);
    assert_eq!(d.transactions.visible(), 0);
    assert_eq!(d.transactions.completed, 1);
    d.index_transactions(1);
    assert_eq!(numbers(&d.transactions_page(None, None)), [101]);
    finish(&mut d, 0, true);
    assert_eq!(numbers(&d.transactions_page(None, None)), [101, 1]);
    assert_eq!(d.pending.len(), 99);
}

use super::*;
use cdk_rsx::Principal;

// Exercise the actual C12 indexes, including the shared renewal counter.
// The prefix before this owner's last ordinary withdrawal is immaterial.
fn predecessor() -> v2::Data {
    let mut d = v4::Data::empty();
    let mut a = v2::Account::empty(Principal::from_slice(&[42, 1]));
    a.high = u64::MAX;
    a.exits[0] = v2::EXIT_TRIES;
    for slot in 0..=9 {
        let mut row = v2::Row {
            terms: v2::Terms {
                route: if slot == 0 {
                    v2::WITHDRAW
                } else {
                    renewal::ROUTE
                },
                id: if slot == 0 { u64::MAX } else { u64::from(slot) },
                amount: 25,
                fees: [2, 3],
                zero_for_one: true,
                ..Default::default()
            },
            decision: v2::WITHDRAWING,
            ..Default::default()
        };
        row.legs[1] = v2::Payment {
            state: if slot == 9 { v2::SENT } else { v2::RELEASED },
            gross: 25,
            fee: 2,
            execution: u64::from(slot) + 1,
            ..Default::default()
        };
        d.save_row(slot, row, a);
    }
    v2::Data {
        expanded: true,
        market: d.market,
        portfolio: d.portfolio,
        policy: d.policy,
        work: d.work,
        work_epoch: d.work_epoch,
        ledgers: d.ledgers,
        fees: d.fees,
        mode: d.mode,
        epoch: d.epoch,
        accounts: d.accounts,
        owners: d.owners,
        requests: d.requests,
        receipts: d.receipts,
        order_exits: d.order_exits,
        rows: d.rows,
        count: d.count,
        worker_turns: d.worker_turns,
        pending: d.pending,
        oldest: d.oldest,
        open_count: d.open_count,
        open_gross: d.open_gross,
        inventory: d.inventory,
    }
}

#[test]
fn c12_pending_renewal_retains_its_reservation_and_has_no_legacy_ordinal() {
    let old = predecessor();
    assert_eq!(legacy_bounds(&old).unwrap(), (10, 9));
    let account = old.accounts[0];
    let sent = old.rows[&9];
    let mut d = retain(old).unwrap();
    assert!(d.expanded);
    assert_eq!(d.find(account.owner, u64::MAX), Some(0));
    assert_eq!(d.find_renewal(account.owner, true, 9), Some(9));
    assert!(d.export_record(1).is_none());
    d.index_transactions(10);
    assert_eq!(d.export_record(9).unwrap().transaction, 9);
    assert!(d.export_record(10).is_none());
    assert_eq!(d.accounts[0], account);
    assert_eq!(d.accounts[0].reserved, [25, 0]);
    assert_eq!(d.rows[&9], sent);
    assert!(d.pending.contains_key(&9));
    assert_eq!(d.requests[&renewal::TOTAL], 9);
    assert_eq!(d.requests[&renewal::USED], 1);
}

#[test]
fn c12_inconsistent_retained_counts_prevent_opening_the_next_root() {
    let mut old = predecessor();
    old.requests.insert(renewal::USED, 10);
    assert!(legacy_bounds(&old).is_err());
    old.requests.insert(renewal::USED, 1);
    old.requests.insert(renewal::TOTAL, 11);
    assert!(legacy_bounds(&old).is_err());
    old.requests.insert(renewal::TOTAL, 9);
    old.open_count = [0; 36];
    assert!(retain(old).is_err());
    let mut old = predecessor();
    old.pending.remove(&9);
    assert!(retain(old).is_err());
    let mut old = predecessor();
    old.count -= 1;
    assert!(retain(old).is_err());
}

#[test]
fn checkpoint_requires_the_retained_chain_tip_and_rejects_replacement() {
    let mut tip = Stats {
        chain: 0,
        first_index: 0,
        next_index: 0,
        local_records: 0,
        local_bytes: 0,
        phash: None,
        recorded: true,
    };
    checkpoint(&mut v4::Data::empty(), tip.clone()).unwrap();
    let mut d = retain(predecessor()).unwrap();
    assert!(checkpoint(&mut d, tip.clone()).is_err());
    tip.next_index = 40;
    tip.local_records = 40;
    tip.local_bytes = 4_000;
    assert!(checkpoint(&mut d, tip.clone()).is_err());
    tip.phash = Some([42; 32]);
    tip.local_records -= 1;
    assert!(checkpoint(&mut d, tip.clone()).is_err());
    tip.local_records += 1;
    tip.chain = 1;
    assert!(checkpoint(&mut d, tip.clone()).is_err());
    tip.chain = 0;
    checkpoint(&mut d, tip.clone()).unwrap();
    tip.phash = Some([12; 32]);
    assert!(checkpoint(&mut d, tip).is_err());
    assert_eq!(d.transactions_height, 40);
    assert_eq!(d.transactions_hash, [42; 32]);
}

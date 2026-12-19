use super::*;
use crate::state::{Action, DRIFT_NS, WINDOW_NS};
use icrc_ledger_types::icrc::generic_value::ICRC3Value as Value;

#[test]
fn candid_interface() {
    let did = __export_service();
    if std::env::var_os("WRITE_DID").is_some() {
        std::fs::write("ledger.did", &did).unwrap();
    }
    assert_eq!(did, std::fs::read_to_string("ledger.did").unwrap());
}

fn account(id: u8) -> Account {
    Principal::from_slice(&[id, 1]).into()
}

fn ledger() -> Ledger {
    let mut ledger = Ledger::default();
    ledger.fee = 2u8.into();
    ledger.mint(account(1), 1000u32.into());
    ledger
}

fn transfer() -> Tx {
    Tx::transfer(
        account(1).owner,
        TransferArg {
            from_subaccount: None,
            to: account(2),
            fee: Some(2u8.into()),
            amount: 100u8.into(),
            memo: Some(Memo::from(1)),
            created_at_time: Some(WINDOW_NS),
        },
    )
}

#[test]
fn dedup_deadline_drift_and_missing_timestamp() {
    let mut ledger = ledger();
    let tx = transfer();
    let future = WINDOW_NS - DRIFT_NS - 1;
    assert_eq!(
        ledger.apply(tx.clone(), future).unwrap_err(),
        Refusal::Future(future)
    );
    assert_eq!(ledger.apply(tx.clone(), future + 1).unwrap().block, 0u8);
    assert_eq!(
        ledger.apply(tx.clone(), 2 * WINDOW_NS).unwrap_err(),
        Refusal::Duplicate(0u8.into())
    );
    assert_eq!(
        ledger.apply(tx.clone(), 2 * WINDOW_NS + 1).unwrap_err(),
        Refusal::TooOld
    );
    assert_eq!(ledger.balance(account(2)), 100u8);
    let no_time = Tx {
        created_at_time: None,
        ..tx
    };
    for block in 1u8..=2 {
        assert_eq!(
            ledger
                .apply(no_time.clone(), 2 * WINDOW_NS + 2)
                .unwrap()
                .block,
            block
        );
    }
    assert_eq!(ledger.balance(account(2)), 300u32);
    assert_eq!(ledger.supply, 994u32);
    assert!(
        ledger
            .history
            .lookup(account(1).owner, Memo::from(1))
            .is_none()
    );
}

#[test]
fn staged_balance_and_raw_default_subaccount() {
    let mut ledger = ledger();
    let mut staged = account(2);
    staged.subaccount = Some([9; 32]);
    let mut explicit = account(2);
    explicit.subaccount = Some([0; 32]);
    ledger.mint(staged, 102u8.into());
    let sweep = Tx {
        from: staged,
        action: Action::Send {
            to: explicit,
            spender: None,
        },
        ..transfer()
    };
    ledger.apply(sweep.clone(), WINDOW_NS).unwrap();
    let competing = Tx {
        memo: Some(Memo::from(2)),
        ..sweep
    };
    assert_eq!(
        ledger.apply(competing, WINDOW_NS).unwrap_err(),
        Refusal::Funds(0u8.into())
    );
    assert_eq!(ledger.balance(staged), 0u8);
    assert_eq!(ledger.balance(account(2)), 100u8);
    let receipt = ledger
        .history
        .lookup(account(2).owner, Memo::from(1))
        .unwrap();
    assert_eq!(receipt.from.subaccount, staged.subaccount);
    assert_eq!(receipt.to.subaccount, Some([0; 32]));
    ledger.apply(transfer(), WINDOW_NS).unwrap();
    // Another principal's transfer used an identical memo.
    assert_eq!(
        ledger
            .history
            .lookup(account(2).owner, Memo::from(1))
            .unwrap()
            .block,
        0u8
    );
    assert_eq!(
        ledger
            .history
            .lookup(account(1).owner, Memo::from(1))
            .unwrap()
            .block,
        1u8
    );
}

#[test]
fn fee_change_decline_and_same_account_transfer() {
    let mut ledger = ledger();
    ledger.next_fault = Fault::Refuse;
    ledger.fee = 3u8.into();
    let mut tx = transfer();
    assert_eq!(
        ledger.apply(tx.clone(), WINDOW_NS).unwrap_err(),
        Refusal::BadFee(3u8.into())
    );
    assert_eq!(ledger.next_fault, Fault::Refuse);
    tx.fee = None;
    tx.action = Action::Send {
        to: account(1),
        spender: None,
    };
    assert!(matches!(
        ledger.apply(tx.clone(), WINDOW_NS),
        Err(Refusal::Invalid(_))
    ));
    assert_eq!(ledger.balance(account(1)), 1000u32);
    assert_eq!(ledger.apply(tx, WINDOW_NS).unwrap().block, 0u8);
    assert_eq!(ledger.balance(account(1)), 997u32);
    assert_eq!(ledger.supply, 997u32);
}

#[test]
fn allowance_scoped_to_spender_with_revocation_and_expiry() {
    let mut ledger = ledger();
    let owner = account(1);
    let pool = account(2);
    let now = WINDOW_NS;
    let approval = |expected: u8, amount: u8, expires_at| {
        Tx::approve(
            owner.owner,
            ApproveArgs {
                from_subaccount: None,
                spender: pool,
                amount: amount.into(),
                expected_allowance: Some(expected.into()),
                expires_at: Some(expires_at),
                fee: None,
                memo: None,
                created_at_time: None,
            },
        )
    };
    let pull = |spender: Account| {
        Tx::pull(
            spender.owner,
            TransferFromArgs {
                from: owner,
                to: pool,
                spender_subaccount: spender.subaccount,
                amount: 100u8.into(),
                fee: None,
                created_at_time: Some(now),
                memo: None,
            },
        )
    };
    let grant = |ledger: &Ledger, now| ledger.allowance(owner, pool, now).allowance;
    assert_eq!(
        ledger.apply(approval(0, 102, now), now).unwrap_err(),
        Refusal::Expired(now)
    );
    ledger.apply(approval(0, 101, now + 1), now).unwrap();
    assert_eq!(
        ledger.apply(pull(pool), now).unwrap_err(),
        Refusal::Allowance(101u8.into())
    );
    assert_eq!(
        ledger.apply(approval(0, 102, now + 1), now).unwrap_err(),
        Refusal::Changed(101u8.into())
    );
    assert_eq!(grant(&ledger, now), 101u8);
    assert_eq!(grant(&ledger, now + 1), 0u8);
    ledger.apply(approval(0, 102, now + 10), now + 1).unwrap();
    for other in [
        account(3),
        Account {
            subaccount: Some([7; 32]),
            ..pool
        },
    ] {
        assert_eq!(
            ledger.apply(pull(other), now + 1).unwrap_err(),
            Refusal::Allowance(0u8.into())
        );
    }
    ledger.apply(approval(102, 0, now + 10), now + 2).unwrap();
    assert_eq!(
        ledger.apply(pull(pool), now + 2).unwrap_err(),
        Refusal::Allowance(0u8.into())
    );
    assert_eq!(ledger.balance(owner), 994u32);
    assert_eq!(ledger.balance(pool), 0u8);
}

#[test]
fn contiguous_bounded_local_history() {
    let mut ledger = ledger();
    let dest = account(2);
    for id in 0u64..=100 {
        let tx = Tx {
            amount: 1u8.into(),
            memo: Some(Memo::from(id)),
            ..transfer()
        };
        assert_eq!(ledger.apply(tx, WINDOW_NS + id).unwrap().block, id);
    }
    let page = |start: u64| {
        ledger.history.page(vec![GetBlocksRequest {
            start: start.into(),
            length: u64::MAX.into(),
        }])
    };
    let first = page(0);
    assert_eq!(first.log_length, 101u8);
    assert_eq!(first.blocks.len(), 100);
    assert_eq!(first.blocks.last().unwrap().id, 99u8);
    let second = page(100);
    assert_eq!(second.blocks.len(), 1);
    let Value::Map(fields) = &second.blocks[0].block else {
        panic!("expected map")
    };
    let prev_hash = first.blocks.last().unwrap().block.clone().hash();
    assert_eq!(fields["phash"], Value::Blob(prev_hash.to_vec().into()));
    assert!(page(u64::MAX).blocks.is_empty());
    assert_eq!(ledger.balance(dest), 101u8);
}

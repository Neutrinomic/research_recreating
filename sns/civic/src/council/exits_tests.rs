use super::*;
use crate::{council, types::Stats};

fn fixture() -> (Data, Terms, Neuron) {
    cdk_rsx_engine_nyxus::initialize().unwrap();
    let owner = Principal::from_slice(&[1]);
    let terms = Terms {
        owner,
        governance: Principal::from_slice(&[2]),
        token: Principal::from_slice(&[3]),
        fee: 1,
        at: 10,
    };
    let member = Neuron {
        id: 1,
        owner,
        stake: 200,
        fees: 20,
        held: 0,
        delay: 10,
        since: 0,
        unlock: 10,
        follow: 0,
        followers: vec![],
        withdrawing: false,
    };
    let mut data = Data::default();
    data.stats = pack(&Stats {
        live: true,
        neurons: 1,
        ..Stats::default()
    });
    data.owners.insert(owner, member.id);
    data.neurons.insert(member.id, member.clone().into());
    (data, terms, member)
}

fn commit(data: &mut Data, change: Change) -> Result<i32, String> {
    let cmd = Command::Exit(change);
    let plan = council::decide(data, &cmd)?;
    council::apply(data, plan);
    Ok(council::audit(&cmd).2)
}

fn reserve(data: &mut Data, terms: Terms, operation: u64, intent: &Intent) -> Result<i32, String> {
    let expected = data.epoch.get(&terms.owner).copied().unwrap_or_default();
    let paired = last(data, terms.owner).is_some_and(|e| e.fee_paid());
    commit(
        data,
        Change::Reserve {
            terms,
            operation,
            expected,
            intent: intent.clone(),
            paired,
        },
    )
}

fn evidence(data: &Data, owner: Principal) -> Payment {
    proof(last(data, owner).unwrap())
}

fn proof(e: Exit) -> Payment {
    let i = e.intent;
    Payment {
        id: e.operation,
        sender: e.governance,
        ledger: i.ledger,
        from: i.from,
        to: i.to,
        sub: i.sub,
        gross: i.gross,
        fee: i.fee,
        memo: crate::funds::memo(e.operation),
        created_at_time: e.reserved_at * 1_000_000_000 + 1,
        attempts: 1,
        last_attempt: e.reserved_at * 1_000_000_000 + 1,
        block: Some(100 + e.operation),
        failed: false,
    }
}

fn settle(data: &mut Data, key: Key, payment: Payment) -> Result<i32, String> {
    commit(
        data,
        Change::Settle {
            key,
            payment,
            at: 10,
        },
    )
}

#[test]
fn pending_withdrawal_can_revoke_and_payout_releases_only_a_live_key() {
    for revoke in [false, true] {
        let (mut data, t, mut n) = fixture();
        n.fees = 0;
        data.neurons.insert(n.id, n.clone().into());
        let signer = Principal::from_slice(&[42]);
        let update = |expected, principal| {
            Command::MotionKey(motion_key::Change {
                owner: t.owner,
                expected,
                had_key: expected != 0,
                principal,
            })
        };
        let grant = update(0, Some(signer));
        let plan = council::decide(&data, &grant).unwrap();
        council::apply(&mut data, plan);
        assert_eq!(council::audit(&grant).2, 1);
        let payout = quote(t, Some(&n), None, None).unwrap();
        assert_eq!(reserve(&mut data, t, 3, &payout), Ok(1));
        assert!(council::decide(&data, &update(1, Some(t.token))).is_err());
        if revoke {
            let remove = update(1, None);
            let plan = council::decide(&data, &remove).unwrap();
            council::apply(&mut data, plan);
            assert_eq!(council::audit(&remove).2, -1);
        }
        let paid = evidence(&data, t.owner);
        let combined = Change::SettleAndRevoke {
            key: payout.key,
            payment: paid.clone(),
            at: t.at,
        };
        if revoke {
            assert!(commit(&mut data, combined).is_err());
            assert_eq!(settle(&mut data, payout.key, paid), Ok(-1));
        } else {
            assert!(settle(&mut data, payout.key, paid).is_err());
            assert_eq!(commit(&mut data, combined), Ok(-2));
        }
        assert!(!motion_key::assigned(&data, t.owner));
        let row: motion_key::MotionKey = unpack(&data.motion_keys[&n.id]);
        assert_eq!(row.revision, if revoke { 3 } else { 2 });
        assert!(inactive(member_of(&data, t.owner).as_ref()));
    }
}

#[test]
fn fee_and_owner_payment_consume_four_distinct_records() {
    let (mut data, t, n) = fixture();
    let owner = t.owner;
    let fee = quote(t, Some(&n), None, None).unwrap();
    assert_eq!(
        (fee.key, fee.to, fee.gross),
        (Key::Fees(owner, 1), t.governance, 20)
    );
    assert_eq!(reserve(&mut data, t, 8, &fee), Ok(3));
    let receipt = evidence(&data, owner);
    let mut entry = Entry {
        key: fee.key,
        payment: receipt.clone(),
        flow: Flow::Payment(12),
        bytes: ledger::encode(&receipt).unwrap(),
        deadline: fee.deadline,
    };
    assert!(authorized(&data, &entry));
    entry.payment.gross += 1;
    assert!(!authorized(&data, &entry));
    entry.payment.gross -= 1;
    assert_eq!(settle(&mut data, fee.key, receipt.clone()), Ok(-1));
    assert!(!authorized(&data, &entry));
    assert!(settle(&mut data, fee.key, receipt.clone()).is_err());
    let after = member_of(&data, owner).unwrap();
    assert!(after.withdrawing && pending(&data, owner));
    assert_eq!((after.stake, after.fees), (180, 0));
    let payout = quote(t, Some(&after), last(&data, owner).as_ref(), None).unwrap();
    assert_eq!(
        (payout.key, payout.to, payout.gross),
        (Key::Disburse(owner, 2), owner, 180)
    );
    assert_eq!(reserve(&mut data, t, 9, &payout), Ok(-1));
    assert!(settle(&mut data, fee.key, receipt).is_err());
    let paid = evidence(&data, owner);
    assert_eq!(settle(&mut data, payout.key, paid.clone()), Ok(-1));
    assert!(settle(&mut data, payout.key, paid).is_err());
    assert!(inactive(member_of(&data, owner).as_ref()));
    assert_eq!(last(&data, owner).unwrap().paid, Some(payout.key));
}

#[test]
fn direct_payout_replays_across_surplus_refunds_but_not_restaking() {
    let (mut data, t, mut n) = fixture();
    n.fees = 0;
    data.neurons.insert(n.id, n.clone().into());
    let payout = quote(t, Some(&n), None, None).unwrap();
    assert_eq!(
        (payout.key, payout.gross),
        (Key::Disburse(t.owner, 1), n.stake)
    );
    assert_eq!(reserve(&mut data, t, 3, &payout), Ok(1));
    let current = last(&data, t.owner).unwrap();
    assert_eq!(current.payout_key(Some(&n)), Some(payout.key));
    let payment = evidence(&data, t.owner);
    assert_eq!(settle(&mut data, payout.key, payment), Ok(-1));
    let empty = member_of(&data, t.owner);
    let previous = last(&data, t.owner);
    let extra = quote(t, empty.as_ref(), previous.as_ref(), Some(30)).unwrap();
    data.reads.insert(t.owner, [1, t.at]);
    assert_eq!(
        commit(
            &mut data,
            Change::Reserve {
                terms: t,
                operation: 4,
                expected: 1,
                intent: extra.clone(),
                paired: false,
            }
        ),
        Ok(0)
    );
    let payment = evidence(&data, t.owner);
    assert_eq!(settle(&mut data, extra.key, payment), Ok(-1));
    let previous = last(&data, t.owner).unwrap();
    assert_eq!(previous.payout_key(empty.as_ref()), Some(payout.key));
    assert_eq!(previous.payout_key(Some(&n)), None);
    assert_eq!(
        quote(t, Some(&n), Some(&previous), None).unwrap().key,
        Key::Disburse(t.owner, 3)
    );
}

#[test]
fn uncertainty_and_foreign_receipts_cannot_release_the_stake() {
    let (mut data, t, mut n) = fixture();
    assert!(quote(Terms { at: 9, ..t }, Some(&n), None, None).is_err());
    n.held = 2;
    assert!(quote(t, Some(&n), None, None).is_err());
    n.held = 0;
    let fee = quote(t, Some(&n), None, None).unwrap();
    let mut redirected = fee.clone();
    redirected.to = t.owner;
    assert!(reserve(&mut data, t, 1, &redirected).is_err());
    assert_eq!(reserve(&mut data, t, 1, &fee), Ok(3));
    let p = evidence(&data, t.owner);
    for wrong in [
        Payment {
            block: None,
            ..p.clone()
        },
        Payment { id: 2, ..p.clone() },
        Payment {
            to: t.owner,
            ..p.clone()
        },
        Payment {
            gross: 1,
            ..p.clone()
        },
        Payment {
            failed: true,
            ..p.clone()
        },
    ] {
        assert!(settle(&mut data, fee.key, wrong).is_err());
        assert!(pending(&data, t.owner));
        assert!(reserve(&mut data, t, 2, &fee).is_err());
    }
    assert_eq!(
        settle(
            &mut data,
            fee.key,
            Payment {
                failed: true,
                block: None,
                ..p
            }
        ),
        Ok(-3)
    );
    assert_eq!(member_of(&data, t.owner), Some(n.clone()));
    let retry = quote(t, Some(&n), last(&data, t.owner).as_ref(), None).unwrap();
    assert_eq!(retry.key, Key::Fees(t.owner, 2));
}

#[test]
fn surplus_requires_an_inactive_account_and_current_balance_read() {
    let (mut data, t, n) = fixture();
    assert!(quote(t, Some(&n), None, Some(300)).is_err());
    let t = Terms {
        owner: Principal::from_slice(&[5]),
        ..t
    };
    assert!(quote(t, None, None, Some(t.fee)).is_err());
    let i = quote(t, None, None, Some(20)).unwrap();
    assert_eq!((i.from.clone(), i.to), (ledger::staking(t.owner), t.owner));
    data.reads.insert(t.owner, [2, 100]);
    let refund = |expected| Change::Reserve {
        terms: t,
        operation: 6,
        expected,
        intent: i.clone(),
        paired: false,
    };
    assert!(commit(&mut data, refund(1)).is_err());
    assert_eq!(commit(&mut data, refund(2)), Ok(0));
    assert!(!data.reads.contains_key(&t.owner));
    assert!(pending(&data, t.owner));
    assert!(commit(&mut data, refund(2)).is_err());
    let p = evidence(&data, t.owner);
    assert_eq!(settle(&mut data, i.key, p), Ok(-1));
    assert!(!pending(&data, t.owner));
    assert_eq!(member_of(&data, n.owner), Some(n));
}
fn selection(t: Terms, id: u64, generation: u64, gross: Option<u64>) -> Selection {
    Selection {
        id,
        owner: t.owner,
        generation,
        request: Request::Payout {
            gross,
            recipient: None,
        },
        config: Network::from(crate::types::Config {
            governance: t.governance,
            token: t.token,
            root: Principal::from_slice(&[4]),
            icp: Principal::from_slice(&[5]),
            swap: Principal::from_slice(&[6]),
            apps: vec![],
            opens: 0,
            closes: 10,
            pool: 1_000_000_000_000,
            reserve: 100_000_000_000,
            min_raise: 20,
            min_buyers: 2,
            min_bid: 10,
            max_bid: 10,
            cap: 20,
            token_fee: t.fee,
            icp_fee: 1,
        }),
        at: t.at,
    }
}

fn reserve_selected(
    data: &mut Data,
    selection: Selection,
    operation: u64,
) -> Result<(Key, i32), String> {
    let offer = selection.offer(data)?;
    let key = offer.intent.key;
    let epoch = data
        .epoch
        .get(&selection.owner)
        .copied()
        .unwrap_or_default();
    let delta = commit(
        data,
        Change::Selected {
            selection,
            operation,
            epoch,
            offer,
        },
    )?;
    Ok((key, delta))
}

#[test]
fn portion_is_available_exactly_in_the_spendable_interval() {
    // All gross amounts through the full balance, including the boundary
    // where a second transfer would yield zero, with and without fees.
    for debt in [0, 20] {
        let (mut data, t, mut n) = fixture();
        n.fees = debt;
        data.neurons.insert(1, n.clone().into());
        let net = n.stake - debt;
        for amount in 0..=n.stake + 1 {
            let req = selection(t, 1, 0, Some(amount));
            let allowed = amount > t.fee && (amount == net || amount < net - t.fee);
            let result = req.offer(&data);
            assert_eq!(result.is_ok(), allowed, "debt={debt}, amount={amount}");
            if let Ok(offer) = result {
                assert_eq!(offer.partial, amount != net);
                assert_eq!(offer.intent.gross, if debt == 0 { amount } else { debt });
                let cmd = Change::Selected {
                    selection: req,
                    operation: 1,
                    epoch: 0,
                    offer,
                };
                assert_eq!(
                    audit(&cmd).0,
                    match (debt > 0, amount == net) {
                        (true, true) => 80,
                        (false, true) => 81,
                        (true, false) => 70,
                        (false, false) => 71,
                    }
                );
            }
        }
        let mut req = selection(t, 1, 0, Some(3));
        req.at = t.at - 1;
        assert!(req.offer(&data).is_err());
        req.at = t.at;
        req.owner = Principal::from_slice(&[9]);
        assert!(req.offer(&data).is_err());
        req.owner = t.owner;
        n.held = 1;
        data.neurons.insert(1, n.clone().into());
        assert!(req.offer(&data).is_err());
    }
}

#[test]
fn primary_portion_validates_the_recipient_before_charging_and_binds_the_receipt() {
    let (mut data, t, n) = fixture();
    let mut req = selection(t, 1, 0, Some(30));
    let receiver = Principal::from_slice(&[90]);
    for (to, subaccount) in [
        (Principal::anonymous(), None),
        (t.governance, Some(ledger::mint())),
        (t.governance, Some(ledger::staking(t.owner))),
        (receiver, Some(vec![0; 31])),
    ] {
        req.request = Request::Payout {
            gross: Some(30),
            recipient: Some(Recipient {
                owner: to,
                subaccount,
            }),
        };
        assert!(req.offer(&data).is_err());
        assert!(last(&data, t.owner).is_none());
    }
    let chosen = || Request::Payout {
        gross: Some(30),
        recipient: Some(Recipient {
            owner: receiver,
            subaccount: Some(vec![8; 32]),
        }),
    };
    req.request = chosen();
    assert_eq!(req.offer(&data).unwrap().intent.to, t.governance);
    let (k, d) = reserve_selected(&mut data, req, 1).unwrap();
    assert_eq!((k, d), (Key::Fees(t.owner, 1), 3));
    let fee = evidence(&data, t.owner);
    assert_eq!((fee.to, fee.gross), (t.governance, n.fees));
    assert_eq!(settle(&mut data, k, fee), Ok(-1));
    let mut req = selection(t, 1, 1, None);
    req.request = chosen();
    let mut tampered = req.offer(&data).unwrap();
    tampered.intent.sub.clear();
    assert!(
        commit(
            &mut data,
            Change::Selected {
                selection: req,
                operation: 2,
                epoch: 1,
                offer: tampered
            }
        )
        .is_err()
    );
    let mut req = selection(t, 1, 1, None);
    req.request = chosen();
    let (k, d) = reserve_selected(&mut data, req, 2).unwrap();
    assert_eq!((k, d), (Key::PrimaryPay(t.owner, 2), -1));
    let p = evidence(&data, t.owner);
    assert_eq!(p.from, ledger::staking(t.owner));
    assert_eq!(p.to, receiver);
    assert_eq!(p.sub, vec![8; 32]);
    assert_eq!(p.gross, 30);
    for incorrect in [
        Payment {
            sub: vec![9; 32],
            ..p.clone()
        },
        Payment {
            to: t.owner,
            ..p.clone()
        },
        Payment {
            memo: crate::funds::memo(1),
            ..p.clone()
        },
        Payment {
            created_at_time: p.created_at_time + 1_000_000_000,
            ..p.clone()
        },
        Payment {
            from: ledger::child(t.owner, 3),
            ..p.clone()
        },
        Payment {
            block: None,
            ..p.clone()
        },
    ] {
        assert!(settle(&mut data, k, incorrect).is_err());
        assert_eq!(member_of(&data, t.owner).unwrap().stake, 180);
        assert!(pending(&data, t.owner));
    }
    assert_eq!(settle(&mut data, k, p.clone()), Ok(-1));
    assert!(settle(&mut data, k, p).is_err());
    let after = member_of(&data, t.owner).unwrap();
    assert_eq!(
        (after.stake, after.unlock, after.withdrawing),
        (150, n.unlock, false)
    );
    assert!(!pending(&data, t.owner));
    assert!(reserve_selected(&mut data, selection(t, 1, 1, Some(30)), 3).is_err());
    let remainder = quote(t, Some(&after), last(&data, t.owner).as_ref(), None).unwrap();
    assert_eq!(
        (remainder.key, remainder.gross),
        (Key::Disburse(t.owner, 3), 150)
    );
    assert_eq!(reserve(&mut data, t, 3, &remainder), Ok(1));
    let pay = evidence(&data, t.owner);
    assert_eq!(settle(&mut data, remainder.key, pay), Ok(-1));
    assert!(inactive(member_of(&data, t.owner).as_ref()));
}

fn sibling() -> (Data, Terms, Neuron) {
    let (mut data, t, mut primary) = fixture();
    primary.followers.push(2);
    primary.unlock = 0;
    primary.fees = 0;
    data.neurons.insert(1, primary.clone().into());
    let child = Neuron {
        id: 2,
        unlock: 10,
        fees: 20,
        follow: 1,
        followers: vec![],
        ..primary.clone()
    };
    data.neurons.insert(2, child.into());
    data.accounts
        .insert(2, ledger::child(t.owner, 99).into_iter().collect());
    data.children.insert((t.owner, 2), 1);
    data.stats = pack(&Stats {
        live: true,
        neurons: 2,
        ..Stats::default()
    });
    data.motion_keys.insert(
        2,
        pack(&motion_key::MotionKey {
            revision: 1,
            principal: Some(Principal::from_slice(&[43])),
            last_old_proposal: 0,
        }),
    );
    (data, t, primary)
}

#[test]
fn child_can_drain_in_stages_without_borrowing_sibling_stake_or_authority() {
    let (mut data, t, primary) = sibling();
    let account = Vault::Child(2);
    let original = account.member(&data).unwrap();
    let (k, d) = reserve_selected(&mut data, selection(t, 2, 0, Some(178)), 1).unwrap();
    assert_eq!((k, d), (Key::ChildFees(2, 1), 3));
    assert!(!pending(&data, t.owner));
    assert!(last(&data, t.owner).is_none());
    let fee = proof(account.last(&data).unwrap());
    assert_eq!((fee.to, fee.gross), (t.governance, 20));
    assert_eq!(fee.from, ledger::child(t.owner, 99));
    assert_eq!(settle(&mut data, k, fee), Ok(-1));
    // A read on the primary must not block child admission or settlement.
    data.reads.insert(t.owner, [5, 10]);
    let (k, d) = reserve_selected(&mut data, selection(t, 2, 1, Some(178)), 2).unwrap();
    assert_eq!((k, d), (Key::ChildPay(2, 2), -1));
    let pay = proof(account.last(&data).unwrap());
    let entry = Entry {
        key: k,
        payment: pay.clone(),
        flow: Flow::Payment(7),
        bytes: ledger::encode(&pay).unwrap(),
        deadline: u64::MAX,
    };
    assert!(authorized(&data, &entry));
    assert!(settle(&mut data, Key::Disburse(t.owner, 2), pay.clone()).is_err());
    assert_eq!(settle(&mut data, k, pay), Ok(-1));
    data.reads.remove(&t.owner);
    assert!(!authorized(&data, &entry));
    let child = account.member(&data).unwrap();
    assert_eq!(
        child,
        Neuron {
            stake: 2,
            fees: 0,
            ..original
        }
    );
    assert_eq!(member_of(&data, t.owner), Some(primary.clone()));
    assert!(motion_key::assigned_neuron(&data, 2));
    assert!(reserve_selected(&mut data, selection(t, 2, 1, None), 3).is_err());
    let (last_key, d) = reserve_selected(&mut data, selection(t, 2, 2, None), 3).unwrap();
    assert_eq!((last_key, d), (Key::ChildPay(2, 3), 1));
    let p = proof(account.last(&data).unwrap());
    assert_eq!(p.gross, 2);
    assert!(settle(&mut data, last_key, p.clone()).is_err());
    assert_eq!(
        commit(
            &mut data,
            Change::SettleAndRevoke {
                key: last_key,
                payment: p,
                at: 10
            }
        ),
        Ok(-2)
    );
    assert!(!motion_key::assigned_neuron(&data, 2));
    assert_eq!(
        member_of(&data, t.owner),
        Some(Neuron {
            followers: vec![],
            ..primary
        })
    );
    assert!(inactive(account.member(&data).as_ref()));
    let surplus = || Selection {
        request: Request::ChildSurplus { balance: 12 },
        ..selection(t, 2, 3, None)
    };
    let (k, d) = reserve_selected(&mut data, surplus(), 4).unwrap();
    assert_eq!((k, d), (Key::ChildExtra(2, 4), 1));
    assert!(reserve_selected(&mut data, surplus(), 5).is_err());
    let p = proof(account.last(&data).unwrap());
    assert_eq!(p.from, ledger::child(t.owner, 99));
    assert_eq!((p.to, p.gross), (t.owner, 12));
    assert_eq!(settle(&mut data, k, p), Ok(-1));
    assert!(reserve_selected(&mut data, surplus(), 5).is_err());
    assert!(last(&data, t.owner).is_none());
}

#[test]
fn child_requires_a_distinct_account_and_releases_only_a_confirmed_decline() {
    let (mut data, t, _) = sibling();
    let account = Vault::Child(2);
    let original = account.member(&data).unwrap();
    for invalid in [
        vec![0; 32],
        ledger::staking(t.owner),
        ledger::mint(),
        vec![1; 31],
    ] {
        data.accounts.insert(2, invalid.into_iter().collect());
        assert!(reserve_selected(&mut data, selection(t, 2, 0, None), 1).is_err());
    }
    data.accounts.remove(&2);
    assert!(reserve_selected(&mut data, selection(t, 2, 0, None), 1).is_err());
    data.accounts
        .insert(2, ledger::child(t.owner, 99).into_iter().collect());
    let (k, d) = reserve_selected(&mut data, selection(t, 2, 0, None), 1).unwrap();
    assert_eq!((k, d), (Key::ChildFees(2, 1), 3));
    let mut p = proof(account.last(&data).unwrap());
    p.block = None;
    assert!(settle(&mut data, k, p.clone()).is_err());
    p.failed = true;
    assert_eq!(settle(&mut data, k, p), Ok(-3));
    assert_eq!(account.member(&data).unwrap(), original);
    assert!(motion_key::assigned_neuron(&data, 2));
    assert!(reserve_selected(&mut data, selection(t, 2, 0, None), 2).is_err());
    let retry = selection(t, 2, 1, None).offer(&data).unwrap();
    assert_eq!(retry.intent.key, Key::ChildFees(2, 2));
    assert!(!retry.partial);
}

#[test]
fn old_primary_fee_hold_replays_byte_for_byte_and_can_pay_a_portion() {
    // The original V1 postcard row is a sequence of the old fields.
    // Include a prior full payout as well as a just-confirmed fee sweep.
    use crate::funds::Key as OldKey;
    let (mut d, t, n) = fixture();
    let old = (
        OldKey::Fees(t.owner, 4),
        t.token,
        ledger::staking(t.owner),
        t.governance,
        Vec::<u8>::new(),
        n.fees,
        t.fee,
        u64::MAX,
    );
    let bytes = pack(&(
        &old,
        t.governance,
        8_u64,
        t.at,
        Receipt::Paid(61),
        Some(OldKey::Disburse(t.owner, 3)),
    ));
    d.exits.insert(t.owner, bytes);
    d.neurons.insert(
        1,
        Neuron {
            stake: n.stake - n.fees,
            fees: 0,
            withdrawing: true,
            ..n.clone()
        }
        .into(),
    );
    let held = last(&d, t.owner).unwrap();
    assert!(held.fee_paid());
    assert_eq!(held.paid, Some(Key::Disburse(t.owner, 3)));
    assert_eq!(pack(&held).as_slice(), d.exits[&t.owner].as_slice());

    let original = Change::Reserve {
        terms: t,
        operation: 8,
        expected: 3,
        intent: held.intent,
        paired: false,
    };
    assert_eq!(
        pack(&original).as_slice(),
        pack(&(0u8, t, 8_u64, 3_u64, &old, false)).as_slice()
    );
    let (k, diff) = reserve_selected(&mut d, selection(t, 1, 4, Some(90)), 9).unwrap();
    assert_eq!((k, diff), (Key::Disburse(t.owner, 5), -1));
    let p = evidence(&d, t.owner);
    assert_eq!(settle(&mut d, k, p), Ok(-1));
    assert_eq!(member_of(&d, t.owner).unwrap().stake, 90);
    assert!(last(&d, t.owner).unwrap().paid.is_none());
}

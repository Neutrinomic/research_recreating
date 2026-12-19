use super::*;
use cdk_rsx_rechain::block;
fn p(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn auth() -> Authority {
    Authority {
        caller: p(1),
        controller: true,
    }
}
fn commit(d: &mut Data, x: Action) {
    let encoded = block::encode(&x).unwrap();
    assert!(encoded.len() <= 2048);
    let next = decide(d, &block::decode(&encoded).unwrap()).unwrap();
    apply(d, next);
}
fn checked(id: u8) -> Checked {
    Checked {
        id: p(id),
        governance: p(1),
        hash: [5; 32],
    }
}
fn init() -> Box<Data> {
    let mut d = Box::new(Data::empty());
    for admin in [
        Admin::Configure {
            ledger: p(10),
            price: 3,
            fee: 2,
            governance: p(1),
        },
        Admin::Policy {
            price: 3,
            enabled: true,
            ready: true,
            operator: p(2),
        },
        Admin::Token {
            ledger: p(11),
            fee: 1,
            enabled: true,
        },
        Admin::Token {
            ledger: p(12),
            fee: 3,
            enabled: true,
        },
        Admin::Approve([5; 32]),
        Admin::Queue(checked(13)),
        Admin::Queue(checked(14)),
    ] {
        commit(&mut d, Action::Govern(auth(), admin));
    }
    d
}
fn action(owner: u8, id: u64, kind: u8, link: u64) -> Action {
    let mut req = Request {
        id,
        kind,
        link,
        expires: 100,
        ..Request::default()
    };
    match kind {
        STAGE | PULL | WITHDRAW => {
            req.amount = 8;
            req.fee = 2;
        }
        ISSUE => {
            req.pair = canonical(p(12), p(11), 3000).unwrap();
            req.amount = 3;
        }
        CREATE => req.sqrt = [0, 1 << 32, 0],
        _ => {}
    }
    Action::Submit {
        owner: p(owner),
        req,
        now: 1,
        checked: (kind == CREATE).then(|| checked(13)),
        funding: matches!(kind, STAGE | PULL).then(|| Funding {
            owner: p(owner),
            ledger: p(10),
            route: kind,
            high: id - 1,
            balance: 10,
            allowance: 10,
            expires: None,
            fee: 2,
        }),
    }
}
fn done(ticket: u64, accepted: bool, block: u64) -> Action {
    Action::Finish {
        ticket,
        accepted,
        block,
    }
}
fn wallet(d: &Data, n: u8) -> u64 {
    d.users[d.account(p(n)).unwrap()].free
}
fn pair() -> Pair {
    canonical(p(11), p(12), 3000).unwrap()
}

#[test]
fn original_price_applies_even_after_disable_and_replay() {
    let mut d = init();
    let issue = action(3, 2, ISSUE, 0);
    for a in [action(3, 1, PULL, 0), done(1, true, 0), issue] {
        commit(&mut d, a);
    }
    assert_eq!(wallet(&d, 3), 5);
    assert_eq!(decide(&d, &issue).err(), Some(REPLAY));
    assert_eq!(decide(&d, &action(3, 2, RETURN, 2)).err(), Some(CONFLICT));
    commit(
        &mut d,
        Action::Govern(
            auth(),
            Admin::Policy {
                price: 5,
                enabled: false,
                ready: false,
                operator: p(2),
            },
        ),
    );
    assert_eq!(decide(&d, &action(3, 3, CREATE, 2)).err(), Some(DISABLED));
    assert_eq!(decide(&d, &action(4, 3, RETURN, 2)).err(), Some(MISSING));
    let give_back = action(3, 3, RETURN, 2);
    commit(&mut d, give_back);
    assert_eq!(d.item(2).unwrap().state, RETURNED);
    assert_eq!(decide(&d, &give_back).err(), Some(REPLAY));
    assert_eq!(decide(&d, &action(3, 4, RETURN, 2)).err(), Some(USED));
    assert_eq!(wallet(&d, 3), 8);
}
#[test]
fn one_key_one_publication_even_after_late_reply() {
    for accepted in [false, true] {
        let mut d = init();
        for a in [
            action(3, 1, PULL, 0),
            done(1, true, 0),
            action(4, 1, PULL, 0),
            done(2, true, 1),
            action(3, 2, ISSUE, 0),
            action(4, 2, ISSUE, 0),
            action(3, 3, CREATE, 3),
        ] {
            commit(&mut d, a);
        }
        assert_eq!(d.find(pair()).unwrap().phase, ACTIVATING);
        let mut second = action(4, 3, CREATE, 4);
        if let Action::Submit { now, req, .. } = &mut second {
            *now = 700_000_000_001;
            req.expires = *now + 100;
        }
        assert_eq!(decide(&d, &second).err(), Some(BUSY));
        assert_eq!(decide(&d, &action(3, 4, RETURN, 3)).err(), Some(USED));
        commit(&mut d, done(5, accepted, 0));
        assert_eq!(decide(&d, &done(5, !accepted, 0)).err(), Some(USED));
        commit(&mut d, second);
        let (winner, other, code) = if accepted {
            assert_eq!(d.item(6).unwrap().state, EXISTS);
            (3, 4, 4)
        } else {
            commit(&mut d, done(6, true, 0));
            (4, 3, 3)
        };
        assert_eq!(d.find(pair()).unwrap().creator, p(winner));
        assert_eq!(d.pools.iter().filter(|x| x.phase == ACTIVE).count(), 1);
        assert_eq!(
            decide(&d, &action(winner, 4, RETURN, winner as u64)).err(),
            Some(USED)
        );
        commit(&mut d, action(other, 4, RETURN, code));
        assert_eq!(wallet(&d, winner), 5);
        assert_eq!(wallet(&d, other), 8);
        let creation = d.find(pair()).unwrap().creation;
        let operator = Authority {
            caller: p(2),
            controller: false,
        };
        assert_eq!(
            decide(&d, &Action::Govern(operator, Admin::Retire(creation))).err(),
            Some(UNAUTHORIZED)
        );
        commit(&mut d, Action::Govern(auth(), Admin::Retire(creation)));
        assert_eq!(
            decide(
                &d,
                &Action::Retired {
                    creation: creation + 1,
                    accepted: true
                }
            )
            .err(),
            Some(MISSING)
        );
        commit(
            &mut d,
            Action::Retired {
                creation,
                accepted: true,
            },
        );
        assert_eq!(d.find(pair()).unwrap().phase, RETIRED);
    }
}
#[test]
fn reserved_withdrawal_survives_unknown_and_foreign_receipts() {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 0),
        action(3, 2, WITHDRAW, 0),
    ] {
        commit(&mut d, a);
    }
    assert_eq!(wallet(&d, 3), 0);
    assert_eq!(
        decide(&d, &action(3, 3, WITHDRAW, 0)).err(),
        Some(INSUFFICIENT)
    );
    assert_eq!(decide(&d, &done(2, true, 0)).err(), Some(CONFLICT));
    assert_eq!(d.item(2).unwrap().state, PENDING);
    commit(&mut d, done(2, false, 0));
    assert_eq!(wallet(&d, 3), 8);
    assert_eq!(decide(&d, &done(2, false, 0)).err(), Some(USED));
}
#[test]
fn boundary_prices_and_supported_tiers() {
    for (tier, space) in [(500, 10), (3000, 60), (10000, 200)] {
        assert_eq!(spacing(tier), Some(space));
        assert_eq!(canonical(p(12), p(11), tier), canonical(p(11), p(12), tier));
    }
    assert!(canonical(p(11), p(11), 3000).is_none());
    assert!(canonical(p(11), p(12), 100).is_none());
    assert!(!price_in_range([4_295_128_738, 0, 0]));
    assert!(price_in_range([4_295_128_739, 0, 0]));
    assert!(price_in_range([
        0x5d951d5263988d25,
        0xefd1fc6a50648849,
        0xfffd8963
    ]));
    assert!(!price_in_range([
        0x5d951d5263988d26,
        0xefd1fc6a50648849,
        0xfffd8963
    ]));
}
#[test]
fn saturated_admissions_preserve_return_and_exit() {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 0),
        action(3, 2, ISSUE, 0),
    ] {
        commit(&mut d, a);
    }
    for id in 3..=memory::v1::GENERAL as u64 {
        commit(&mut d, action(3, id, PULL, 0));
        commit(&mut d, done(id, false, 0));
    }
    assert_eq!(decide(&d, &action(3, 129, PULL, 0)).err(), Some(BUSY));
    commit(&mut d, action(3, 129, RETURN, 2));
    commit(&mut d, action(3, 130, WITHDRAW, 0));
    commit(&mut d, done(130, true, 1));
    assert_eq!(wallet(&d, 3), 0);
}

#[test]
fn management_observation_does_not_authorize_another_candidate() {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 0),
        action(3, 2, ISSUE, 0),
    ] {
        commit(&mut d, a);
    }
    let stale = action(3, 3, CREATE, 2);
    commit(&mut d, Action::Govern(auth(), Admin::Remove(p(13))));
    assert_eq!(decide(&d, &stale).err(), Some(DISABLED));
    assert_eq!(d.item(2).unwrap().state, READY);
    let mut updated = stale;
    if let Action::Submit { checked: pin, .. } = &mut updated {
        *pin = Some(checked(14));
    }
    assert!(decide(&d, &updated).is_ok());
    commit(&mut d, Action::Govern(auth(), Admin::Approve([6; 32])));
    assert_eq!(decide(&d, &updated).err(), Some(DISABLED));
}
#[test]
fn provision_sender_and_evidence_are_generation_bound() {
    use crate::book::provision::*;
    let mut d = init();
    let release = Release {
        version: 7,
        hash: [5; 32],
        size: CHUNK + 1,
        parts: 2,
        hashes: std::array::from_fn(|i| if i < 2 { [i as u8 + 1; 32] } else { [0; 32] }),
    };
    let cmd = |step| Action::Provision(auth(), step);
    let evt = |event| Action::Provisioned(event);
    commit(&mut d, cmd(Step::Release(release)));
    let begin = cmd(Step::Create {
        id: 1,
        version: 7,
        weight: 4,
        cycles: 7,
    });
    let operator = Authority {
        caller: p(2),
        controller: false,
    };
    assert_eq!(
        decide(
            &d,
            &Action::Provision(
                operator,
                Step::Create {
                    id: 1,
                    version: 7,
                    weight: 4,
                    cycles: 7
                }
            )
        )
        .err(),
        Some(UNAUTHORIZED)
    );
    assert_eq!(
        decide(
            &d,
            &cmd(Step::Create {
                id: 1,
                version: 6,
                weight: 4,
                cycles: 7
            })
        )
        .err(),
        Some(CONFLICT)
    );
    commit(&mut d, begin);
    assert_eq!(decide(&d, &begin).err(), Some(REPLAY));
    assert_eq!(
        decide(
            &d,
            &cmd(Step::Create {
                id: 2,
                version: 7,
                weight: 4,
                cycles: 7
            })
        )
        .err(),
        Some(BUSY)
    );
    let created = evt(Event::Created {
        id: 1,
        target: p(70),
    });
    commit(&mut d, created);
    assert_eq!(decide(&d, &created).err(), Some(CONFLICT));
    for part in 0..2 {
        let hash = release.hashes[part as usize];
        let size = if part == 0 { CHUNK } else { 1 };
        let chunk = cmd(Step::Chunk {
            id: 1,
            index: part,
            hash,
            size,
        });
        assert_eq!(
            decide(
                &d,
                &cmd(Step::Chunk {
                    id: 1,
                    index: part,
                    hash: [4; 32],
                    size
                })
            )
            .err(),
            Some(INVALID)
        );
        commit(&mut d, chunk);
        assert!(decide(&d, &chunk).is_err());
        let reply = evt(Event::Uploaded {
            id: 1,
            target: p(70),
            index: part,
            hash,
        });
        commit(&mut d, reply);
        assert!(decide(&d, &reply).is_err());
    }
    let install = cmd(Step::Install {
        id: 1,
        target: p(70),
        before: 22,
    });
    commit(&mut d, install);
    assert!(decide(&d, &install).is_err());
    assert_eq!(decide(&d, &begin).err(), Some(REPLAY));
    let done = cmd(Step::Finish {
        id: 1,
        checked: checked(70),
        after: 25,
    });
    assert_eq!(
        decide(
            &d,
            &cmd(Step::Finish {
                id: 1,
                checked: checked(12),
                after: 25
            })
        )
        .err(),
        Some(CONFLICT)
    );
    assert_eq!(
        decide(
            &d,
            &cmd(Step::Finish {
                id: 1,
                checked: checked(70),
                after: 22
            })
        )
        .err(),
        Some(CONFLICT)
    );
    commit(&mut d, Action::Govern(auth(), Admin::Approve([8; 32])));
    assert!(decide(&d, &done).is_err());
    commit(&mut d, Action::Govern(auth(), Admin::Approve([5; 32])));
    commit(&mut d, done);
    assert!(decide(&d, &done).is_err());
    assert_eq!(d.pools[d.next_pool().unwrap()].id, p(70));
    commit(
        &mut d,
        cmd(Step::Weight {
            target: p(14),
            weight: 9,
        }),
    );
    assert_eq!(d.pools[d.next_pool().unwrap()].id, p(14));
}

#[test]
fn older_hash_does_not_shadow_an_approved_candidate() {
    use crate::book::provision::*;
    let mut d = init();
    let highest = Action::Provision(
        auth(),
        Step::Weight {
            target: p(13),
            weight: u32::MAX,
        },
    );
    commit(&mut d, highest);
    assert_eq!(d.pools[d.next_pool().unwrap()].id, p(13));
    commit(&mut d, Action::Govern(auth(), Admin::Approve([2; 32])));
    assert!(d.next_pool().is_none());
    commit(
        &mut d,
        Action::Govern(
            auth(),
            Admin::Queue(Checked {
                hash: [2; 32],
                ..checked(15)
            }),
        ),
    );
    assert_eq!(d.pools[d.next_pool().unwrap()].id, p(15));
    commit(&mut d, Action::Govern(auth(), Admin::Approve([5; 32])));
    assert_eq!(d.pools[d.next_pool().unwrap()].id, p(13));
}

#[test]
fn malformed_release_cannot_start_a_job() {
    use crate::book::provision::*;
    let mut d = init();
    let release = Release {
        version: 1,
        hash: [5; 32],
        size: CHUNK * 8,
        parts: 8,
        hashes: [[7; 32]; 8],
    };
    let cmd = |r| Action::Provision(auth(), Step::Release(r));
    for r in [
        Release {
            parts: 255,
            ..release
        },
        Release { size: 0, ..release },
        Release {
            size: CHUNK * 8 + 1,
            ..release
        },
        Release {
            hash: [6; 32],
            ..release
        },
        Release {
            version: 0,
            ..release
        },
        Release {
            hashes: [[0; 32]; 8],
            ..release
        },
    ] {
        assert_eq!(decide(&d, &cmd(r)).err(), Some(INVALID));
    }
    commit(&mut d, cmd(release));
    assert_eq!(decide(&d, &cmd(release)).err(), Some(INVALID));
    assert_eq!(d.release.chunk_size(8), None);
    assert_eq!(d.release.chunk_size(7), Some(CHUNK));
}

fn live() -> Box<Data> {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 1),
        action(4, 1, PULL, 0),
        done(2, true, 2),
        action(3, 2, ISSUE, 0),
        action(4, 2, ISSUE, 0),
        action(3, 3, CREATE, 3),
        done(5, true, 0),
    ] {
        commit(&mut d, a);
    }
    d
}

#[test]
fn guarded_batches_require_current_authority_and_exact_versions() {
    use super::governance::*;
    let mut d = live();
    let roles = Roles::new(&[p(6)], &[p(7)]).unwrap();
    commit(&mut d, Action::Govern(auth(), Admin::Staff(roles)));
    let operator = Authority {
        caller: p(6),
        controller: false,
    };
    let validator = Authority {
        caller: p(7),
        controller: false,
    };
    let cmd = Proposal::new(1, d.changes, ORDERS, 0, Principal::anonymous(), &[5], &[33]).unwrap();
    assert!(d.proposal(validator, cmd, true).is_ok());
    assert_eq!(d.proposal(validator, cmd, false).err(), Some(UNAUTHORIZED));
    assert!(d.proposal(operator, cmd, false).is_ok());
    let access = Proposal::new(1, d.changes, ACCESS, 3, p(9), &[5], &[33]).unwrap();
    assert_eq!(
        d.proposal(operator, access, false).err(),
        Some(UNAUTHORIZED)
    );
    assert!(
        Proposal::new(
            1,
            d.changes,
            ORDERS,
            0,
            Principal::anonymous(),
            &[5, 5],
            &[33, 33]
        )
        .is_err()
    );
    let open = Action::BatchStart(operator, cmd);
    commit(&mut d, open);
    assert_eq!(decide(&d, &open).err(), Some(REPLAY));
    let attempt =
        |actor, version, target| Action::BatchSend(actor, 1, 0, checked(target), version, 0);
    assert!(decide(&d, &attempt(operator, 34, 13)).is_err());
    assert!(decide(&d, &attempt(operator, 33, 14)).is_err());
    assert!(decide(&d, &attempt(validator, 33, 13)).is_err());
    assert!(decide(&d, &Action::Govern(auth(), Admin::Retire(5))).is_err());
    commit(
        &mut d,
        Action::Govern(auth(), Admin::Staff(Roles::default())),
    );
    assert!(decide(&d, &attempt(operator, 33, 13)).is_err());
    commit(&mut d, Action::BatchSkip(1));
    let next = Proposal::new(2, d.changes, ORDERS, 0, Principal::anonymous(), &[5], &[33]).unwrap();
    commit(&mut d, Action::BatchStart(auth(), next));
    let send = Action::BatchSend(auth(), 2, 0, checked(13), 33, 0);
    commit(&mut d, send);
    assert!(decide(&d, &send).is_err());
    commit(&mut d, Action::BatchReply(2, 0, true));
    assert_eq!(d.batches[1].states[0], APPLIED);
    assert!(decide(&d, &Action::BatchReply(2, 0, false)).is_err());
}

#[test]
fn treasury_cannot_spend_refundable_or_unknown_funds() {
    let mut d = live();
    let t = d.totals().unwrap();
    assert_eq!((t.free, t.rights, t.earned, t.paid), (10, 3, 3, 0));
    let payment = Spend {
        id: 1,
        recipient: p(80),
        gross: 3,
        fee: 2,
        stamp: d.count,
        balance: 16,
        time: 10,
        ..Spend::default()
    };
    let send = |s| Action::Treasury(p(1), s);
    assert_eq!(
        decide(&d, &Action::Treasury(p(3), payment)).err(),
        Some(UNAUTHORIZED)
    );
    assert_eq!(
        decide(
            &d,
            &send(Spend {
                gross: 4,
                balance: 100,
                ..payment
            })
        )
        .err(),
        Some(INSUFFICIENT)
    );
    assert_eq!(
        decide(
            &d,
            &send(Spend {
                balance: 15,
                ..payment
            })
        )
        .err(),
        Some(INSUFFICIENT)
    );
    commit(&mut d, action(4, 3, RETURN, 4));
    assert_eq!(decide(&d, &send(payment)).err(), Some(CONFLICT));
    let payment = Spend {
        stamp: d.count,
        ..payment
    };
    commit(&mut d, send(payment));
    assert_eq!(decide(&d, &send(payment)).err(), Some(REPLAY));
    assert!(decide(&d, &Action::TreasuryReply(1, true, 1)).is_err());
    assert!(decide(&d, &send(Spend { id: 2, ..payment })).is_err());
    commit(&mut d, Action::TreasuryReply(1, true, 3));
    assert!(decide(&d, &Action::TreasuryReply(1, false, 0)).is_err());
    assert_eq!(d.totals().unwrap().paid, 3);
    assert_eq!(
        decide(&d, &send(Spend { id: 2, ..payment })).err(),
        Some(INSUFFICIENT)
    );
    commit(&mut d, action(4, 4, WITHDRAW, 0));
    assert!(decide(&d, &done(7, true, 3)).is_err());
    commit(&mut d, done(7, true, 4));
}

#[test]
fn unknown_batch_locks_only_the_sent_target_and_retains_earlier_effects() {
    use super::governance::*;
    let mut d = live();
    // Two additional active creations from the same authorized registry.
    for (i, id) in [(1usize, 6u64), (2, 7)] {
        d.pools[i] = Pool {
            id: p(13 + i as u8),
            creation: id,
            ..d.pools[0]
        };
    }
    let cmd = Proposal::new(
        1,
        d.changes,
        RETIRE,
        0,
        Principal::anonymous(),
        &[5, 6, 7],
        &[10, 11, 12],
    )
    .unwrap();
    commit(&mut d, Action::BatchStart(auth(), cmd));
    assert!(decide(&d, &Action::BatchSend(auth(), 1, 1, checked(14), 11, 0)).is_err());
    commit(&mut d, Action::BatchSend(auth(), 1, 0, checked(13), 10, 0));
    commit(&mut d, Action::BatchReply(1, 0, true));
    commit(&mut d, Action::BatchSend(auth(), 1, 1, checked(14), 11, 0));
    commit(&mut d, Action::BatchSkip(1));
    assert_eq!(&d.batches[0].states[..3], &[APPLIED, SENT, SKIPPED]);
    assert!(d.locked(6));
    assert!(!d.locked(5) && !d.locked(7));
    assert!(decide(&d, &Action::BatchSend(auth(), 1, 1, checked(14), 11, 0)).is_err());
    assert_eq!(
        [d.pools[0].phase, d.pools[1].phase, d.pools[2].phase],
        [RETIRED, RETIRING, ACTIVE]
    );
    commit(
        &mut d,
        Action::Retired {
            creation: 6,
            accepted: true,
        },
    );
    assert_eq!(d.batches[0].states[1], APPLIED);
    assert!(!d.locked(6));
    assert!(decide(&d, &Action::BatchReply(1, 1, false)).is_err());
}

#[test]
fn replacing_a_retired_key_keeps_both_generations_and_exact_replays() {
    let mut d = live();
    let old = d.find(pair()).unwrap();
    commit(&mut d, Action::Govern(auth(), Admin::Retire(old.creation)));
    assert!(decide(&d, &action(3, 4, ISSUE, 0)).is_err());
    commit(
        &mut d,
        Action::Retired {
            creation: old.creation,
            accepted: true,
        },
    );
    assert_eq!(d.find(pair()).unwrap().id, old.id);
    assert_eq!(decide(&d, &action(3, 3, CREATE, 3)).err(), Some(REPLAY));
    commit(&mut d, action(3, 4, ISSUE, 0));
    let mut start = action(3, 5, CREATE, 6);
    if let Action::Submit { checked: pin, .. } = &mut start {
        *pin = Some(checked(14));
    }
    commit(&mut d, start);
    assert_eq!(d.find(pair()).unwrap().phase, ACTIVATING);
    assert!(
        decide(
            &d,
            &Action::Retired {
                creation: old.creation,
                accepted: false
            }
        )
        .is_err()
    );
    commit(&mut d, done(7, true, 0));
    let current = d.find(pair()).unwrap();
    assert_eq!(
        (current.phase, current.id, current.creation),
        (ACTIVE, p(14), 7)
    );
    assert_eq!(d.by_creation(old.creation).unwrap().phase, RETIRED);
    assert_eq!(d.by_creation(old.creation).unwrap().id, old.id);
    assert_eq!(decide(&d, &action(3, 3, CREATE, 3)).err(), Some(REPLAY));
    commit(&mut d, Action::Govern(auth(), Admin::Retire(7)));
    commit(
        &mut d,
        Action::Retired {
            creation: 7,
            accepted: true,
        },
    );
    assert_eq!(d.find(pair()).unwrap().creation, 7);
    assert!(decide(&d, &Action::Govern(auth(), Admin::Queue(checked(13)))).is_err());
}

#[test]
fn failed_preflights_and_first_refusals_do_not_own_wallet_slots() {
    let mut d = init();
    let seed = action(3, 1, PULL, 0);
    for who in 3..70 {
        let mut a = action(who, 1, PULL, 0);
        if let Action::Submit {
            funding: Some(f), ..
        } = &mut a
        {
            f.balance = 9;
        }
        assert_eq!(decide(&d, &a).err(), Some(INSUFFICIENT));
        assert!(d.account(p(who)).is_none());
    }
    for error in 0..5 {
        let mut bad = seed;
        if let Action::Submit {
            funding: Some(f), ..
        } = &mut bad
        {
            match error {
                0 => f.allowance = 9,
                1 => f.expires = Some(1),
                2 => f.owner = p(7),
                3 => f.ledger = p(40),
                _ => f.fee = 5,
            }
        }
        assert!(decide(&d, &bad).is_err());
    }
    commit(&mut d, seed);
    assert!(decide(&d, &action(3, 2, PULL, 0)).is_err());
    commit(&mut d, done(1, false, 0));
    assert!(d.account(p(3)).is_none());
    assert_eq!(d.high(p(3)), 1);
    assert_eq!(decide(&d, &seed).err(), Some(REPLAY));
    commit(&mut d, action(3, 2, PULL, 0));
    commit(&mut d, done(2, true, 1));
    assert_eq!(wallet(&d, 3), 8);
}

#[test]
fn fee_refresh_never_reprices_a_pending_move_or_replayed_treasury_request() {
    let mut d = live();
    let spend = Spend {
        id: 1,
        recipient: p(80),
        gross: 3,
        fee: 2,
        stamp: d.count,
        balance: 16,
        time: 10,
        ..Spend::default()
    };
    commit(&mut d, Action::Treasury(p(1), spend));
    commit(&mut d, Action::TreasuryReply(1, true, 3));
    let deposit = action(3, 4, PULL, 0);
    commit(&mut d, deposit);
    let refresh = Admin::Fee {
        ledger: p(10),
        revision: d.changes,
        fee: 4,
    };
    assert_eq!(
        decide(
            &d,
            &Action::Govern(
                Authority {
                    caller: p(2),
                    controller: false
                },
                refresh
            )
        )
        .err(),
        Some(UNAUTHORIZED)
    );
    assert!(
        decide(
            &d,
            &Action::Govern(
                auth(),
                Admin::Fee {
                    ledger: p(11),
                    revision: d.changes,
                    fee: 4
                }
            )
        )
        .is_err()
    );
    commit(&mut d, Action::Govern(auth(), refresh));
    assert!(decide(&d, &Action::Govern(auth(), refresh)).is_err());
    assert_eq!(decide(&d, &deposit).err(), Some(REPLAY));
    assert_eq!(
        decide(&d, &Action::Treasury(p(1), spend)).err(),
        Some(REPLAY)
    );
    assert_eq!(d.item(6).unwrap().transfer(p(100), p(10)).fee, 2);
    commit(&mut d, done(6, true, 4));
    assert_eq!(d.item(6).unwrap().req.fee, 2);
    assert!(decide(&d, &action(3, 5, WITHDRAW, 0)).is_err());
}

#[test]
fn only_locked_current_evidence_can_complete_a_sent_command() {
    use crate::observation::{CANDIDATE8, CANDIDATE9, EXPANDED6, UPGRADE89};
    let reviewed = [
        EXPANDED6,
        CANDIDATE8,
        CANDIDATE9,
        UPGRADE89,
        crate::observation::UPGRADE910,
        crate::observation::CANDIDATE10,
        crate::observation::CANDIDATE11,
        crate::observation::UPGRADE1011,
        crate::observation::UPGRADE911,
        crate::observation::CANDIDATE12,
        crate::observation::UPGRADE1112,
        crate::observation::UPGRADE101112,
        crate::observation::UPGRADE91112,
        crate::observation::CANDIDATE13,
        crate::observation::UPGRADE1213,
        crate::observation::UPGRADE111213,
        crate::observation::UPGRADE10111213,
        crate::observation::UPGRADE9111213,
        crate::observation::CANDIDATE14,
        crate::observation::CANDIDATE15,
        crate::observation::UPGRADE121314,
        crate::observation::UPGRADE11121314,
        crate::observation::UPGRADE1011121314,
        crate::observation::UPGRADE911121314,
    ];
    for hash in reviewed {
        for other in reviewed.into_iter().filter(|v| *v != hash) {
            check_pinned_command(hash, other);
        }
    }
}

fn check_pinned_command(hash: [u8; 32], other: [u8; 32]) {
    use super::governance::*;
    let mut d = live();
    d.pools[0].hash = hash;
    let cmd = Proposal::new(1, d.changes, MODE, 0, Principal::anonymous(), &[5], &[22]).unwrap();
    commit(&mut d, Action::BatchStart(auth(), cmd));
    let target = Checked {
        hash,
        ..checked(13)
    };
    for stale in [22, 24] {
        assert!(decide(&d, &Action::BatchSend(auth(), 1, 0, target, stale, 17)).is_err());
    }
    let send = Action::BatchSend(auth(), 1, 0, target, 23, 17);
    commit(&mut d, send);
    assert!(d.locked(5));
    let observed = |auth, checked, index| Action::BatchObserved {
        auth,
        id: 1,
        step: 0,
        checked,
        index,
        digest: [42; 32],
    };
    let denied = Authority {
        caller: p(99),
        controller: false,
    };
    for wrong in [
        observed(denied, target, 17),
        observed(auth(), target, 16),
        observed(
            auth(),
            Checked {
                id: p(14),
                ..target
            },
            17,
        ),
        observed(auth(), checked(13), 17),
        observed(
            auth(),
            Checked {
                hash: other,
                ..target
            },
            17,
        ),
    ] {
        assert!(decide(&d, &wrong).is_err());
    }
    assert!(decide(&d, &send).is_err());
    commit(&mut d, observed(auth(), target, 20));
    assert!(!d.locked(5));
    assert_eq!(d.batches[0].states[0], APPLIED);
    assert_eq!(d.batches[0].observed[0], 20);
    assert!(decide(&d, &observed(auth(), target, 21)).is_err());
    assert!(decide(&d, &Action::BatchReply(1, 0, false)).is_err());
}

#[test]
fn old_direct_commands_never_acquire_a_history_cursor() {
    for hash in [
        crate::observation::CANDIDATE8,
        crate::observation::CANDIDATE9,
        crate::observation::UPGRADE89,
        crate::observation::UPGRADE910,
        crate::observation::CANDIDATE10,
        crate::observation::CANDIDATE11,
        crate::observation::UPGRADE1011,
        crate::observation::UPGRADE911,
        crate::observation::CANDIDATE12,
        crate::observation::UPGRADE1112,
        crate::observation::UPGRADE101112,
        crate::observation::UPGRADE91112,
        crate::observation::CANDIDATE13,
        crate::observation::UPGRADE1213,
        crate::observation::UPGRADE111213,
        crate::observation::UPGRADE10111213,
        crate::observation::UPGRADE9111213,
        crate::observation::CANDIDATE14,
        crate::observation::CANDIDATE15,
        crate::observation::UPGRADE121314,
        crate::observation::UPGRADE11121314,
        crate::observation::UPGRADE1011121314,
        crate::observation::UPGRADE911121314,
    ] {
        check_old_direct(hash);
    }
}
fn check_old_direct(hash: [u8; 32]) {
    use super::governance::*;
    let mut d = live();
    let mut unreviewed = hash;
    unreviewed[31] ^= 1;
    assert!(!crate::observation::supports(unreviewed));
    let cmd = Proposal::new(1, d.changes, MODE, 0, Principal::anonymous(), &[5], &[22]).unwrap();
    commit(&mut d, Action::BatchStart(auth(), cmd));
    let mut target = checked(13);
    d.pools[0].hash = unreviewed;
    target.hash = unreviewed;
    assert!(decide(&d, &Action::BatchSend(auth(), 1, 0, target, 23, 17)).is_err());
    target.hash = hash;
    d.pools[0].hash = target.hash;
    commit(&mut d, Action::BatchSend(auth(), 1, 0, target, 22, 0));
    assert_eq!(d.batches[0].floor[0], 0);
    let observed = Action::BatchObserved {
        auth: auth(),
        id: 1,
        step: 0,
        checked: target,
        index: 17,
        digest: [42; 32],
    };
    assert!(decide(&d, &observed).is_err());
    commit(&mut d, Action::BatchReply(1, 0, true));
    assert_eq!(d.batches[0].states[0], APPLIED);
}

#[test]
fn private_preview_retains_linked_price_and_activation_terms() {
    use super::consent::Intent;
    let mut d = init();
    let owner = p(3);
    commit(&mut d, action(3, 1, PULL, 0));
    commit(&mut d, done(1, true, 2));
    commit(&mut d, action(3, 2, ISSUE, 0));
    commit(
        &mut d,
        Action::Govern(
            auth(),
            Admin::Policy {
                price: 5,
                enabled: true,
                ready: true,
                operator: p(2),
            },
        ),
    );
    let make = action(3, 3, CREATE, 2);
    let Action::Submit { req, .. } = make else {
        unreachable!()
    };
    for other in [p(4), Principal::anonymous()] {
        assert!(d.review(other, Intent::New(req), 2).is_err());
    }
    let snapshot = d.review(owner, Intent::New(req), 2).unwrap();
    assert_eq!(snapshot.req.amount, 3);
    assert_eq!(snapshot.req.pair, pair());
    assert_eq!(d.item(2).unwrap().state, READY);
    assert_eq!(wallet(&d, 3), 5);
    commit(&mut d, make);
    assert!(d.review(owner, Intent::New(req), 2).is_err());
    commit(
        &mut d,
        Action::Govern(
            auth(),
            Admin::Token {
                ledger: p(11),
                fee: 21,
                enabled: true,
            },
        ),
    );
    let recover = || Intent::Recover { id: 3, hint: None };
    assert!(d.review(p(4), recover(), 2).is_err());
    assert!(
        d.review(
            owner,
            Intent::Recover {
                id: 3,
                hint: Some(0)
            },
            2
        )
        .is_err()
    );
    let saved = d.review(owner, recover(), 1000).unwrap();
    assert_eq!(saved.req.amount, 3);
    assert_eq!(saved.token_fees, snapshot.token_fees);
    assert_eq!(saved.recovery.unwrap().0.pool, p(13));
    assert_eq!(d.item(2).unwrap().state, HELD);
    commit(&mut d, done(3, true, 0));
    assert!(d.review(owner, recover(), 1000).is_err());
}

#[test]
fn creator_preview_keeps_signed_fee_distinct_from_current_fee() {
    use super::consent::Intent;
    let mut d = init();
    let owner = p(3);
    let pull = action(3, 1, PULL, 0);
    let Action::Submit { req, .. } = pull else {
        unreachable!()
    };
    assert!(
        d.review(Principal::anonymous(), Intent::New(req), 2)
            .is_ok()
    );
    assert!(d.review(owner, Intent::New(req), 2).is_ok());
    assert_eq!(d.count, 0);
    commit(&mut d, pull);
    let revision = d.changes;
    commit(
        &mut d,
        Action::Govern(
            auth(),
            Admin::Fee {
                ledger: p(10),
                revision,
                fee: 5,
            },
        ),
    );
    let new = Request { id: 2, ..req };
    assert!(
        d.review(Principal::anonymous(), Intent::New(new), 2)
            .is_err()
    );
    let held = d
        .review(
            owner,
            Intent::Recover {
                id: 1,
                hint: Some(0),
            },
            1000,
        )
        .unwrap();
    assert_eq!(held.req.fee, 2);
    assert_eq!(held.recovery.unwrap().1, Some(0));
    assert_eq!(d.count, 1);
    assert_eq!(wallet(&d, 3), 0);
    assert_eq!(d.item(1).unwrap().state, PENDING);
}

#[test]
fn upgrade_preserves_prior_action_encodings_and_rechecks_at_commit() {
    use crate::observation::{CANDIDATE8, CANDIDATE9};
    for (target, other) in [(CANDIDATE8, CANDIDATE9), (CANDIDATE9, CANDIDATE8)] {
        check_rotation_target(target, other)
    }
}
fn check_rotation_target(target: [u8; 32], other: [u8; 32]) {
    use rotation::{Evidence, RequestPin};
    // Original private records captured before adding RecordUpgrade.
    let old = [12, 5, 1, 0];
    assert!(matches!(
        block::decode::<Action>(&old).unwrap(),
        Action::Retired {
            creation: 5,
            accepted: true
        }
    ));
    let approval = [&[9, 2, 1, 1, 1, 5][..], &[5; 32], &[0]].concat();
    let send = [
        &[1, 2, 1, 1, 1, 1, 0, 2, 13, 1][..],
        &[5; 32],
        &[2, 1, 1, 22, 0, 0],
    ]
    .concat();
    assert_eq!(
        block::encode(&Action::Govern(auth(), Admin::Approve([5; 32]))).unwrap(),
        approval
    );
    assert_eq!(
        block::encode(&Action::BatchSend(auth(), 1, 0, checked(13), 22, 0)).unwrap(),
        send
    );
    let mut d = live();
    let approve = Action::Govern(auth(), Admin::Approve(target));
    commit(&mut d, approve);
    let r = RequestPin {
        revision: d.changes,
        creation: 5,
        pool: p(13),
        from: [5; 32],
        to: target,
    };
    let e = Evidence {
        checked: Checked {
            hash: target,
            ..checked(13)
        },
        prior_hash: r.from,
        prior_at: 0,
        upgraded_at: 2,
        upgraded_by: p(1),
        deployed_version: 5,
        before: 8,
        after: 9,
        activation: 5,
    };
    let submit = |a, r, e| Action::RecordUpgrade(a, r, e);
    let good = submit(auth(), r, e);
    for case in 0..24 {
        let mut a = auth();
        let mut request = r;
        let mut proof = e;
        let mut state = d.clone();
        match case {
            0 => {
                a = Authority {
                    caller: p(2),
                    controller: false,
                }
            }
            1 => request.from = [0; 32],
            2 => request.from = target,
            3 => request.from = [6; 32],
            4 => request.creation = 6,
            5 => request.pool = p(14),
            6 => request.revision -= 1,
            7 => proof.before = 7,
            8 => proof.checked.id = p(14),
            9 => proof.checked.governance = p(2),
            10 => proof.checked.hash = [7; 32],
            11 => proof.prior_hash = [7; 32],
            12 => proof.upgraded_by = p(7),
            13 => proof.activation = 7,
            14 => proof.deployed_version = 9,
            15 => {
                request.to = [8; 32];
                state.hash = request.to;
                proof.checked.hash = request.to;
            }
            16 => state.hash = [3; 32],
            17 => state.pools[0].phase = RETIRING,
            18 => state.pools[0].phase = RETIRED,
            19 => {
                state.changes = EDITS;
                request.revision = EDITS;
            }
            20 => proof.prior_at = 1,
            21 => {
                request.to = crate::observation::EXPANDED6;
                state.hash = request.to;
                proof.checked.hash = request.to;
            }
            22 => proof.checked.hash = other,
            _ => state.hash = other,
        }
        assert!(
            decide(&state, &submit(a, request, proof)).is_err(),
            "variant {case}"
        );
    }
    let mut busy = d.clone();
    let plan = Proposal::new(
        1,
        r.revision,
        governance::MODE,
        0,
        Principal::anonymous(),
        &[5],
        &[22],
    )
    .unwrap();
    commit(&mut busy, Action::BatchStart(auth(), plan));
    assert_eq!(decide(&busy, &good).err(), Some(BUSY));
    commit(&mut busy, block::decode(&send).unwrap());
    assert_eq!(decide(&busy, &good).err(), Some(BUSY));

    let mut replay = live();
    for a in [
        approve,
        good,
        Action::Govern(auth(), Admin::Retire(5)),
        block::decode(&old).unwrap(),
    ] {
        commit(&mut replay, a);
    }
    assert_eq!(replay.by_creation(5).unwrap().phase, RETIRED);
    assert_eq!(replay.by_creation(5).unwrap().hash, target);
    commit(&mut d, good);
    assert_eq!(d.changes, r.revision + 1);
    assert_eq!(d.find(pair()).unwrap().hash, target);
    assert_eq!(wallet(&d, 3), 5);
    assert_eq!(d.item(3).unwrap().state, SPENT);
    assert_eq!(decide(&d, &good).err(), Some(CONFLICT));
    assert_eq!(
        decide(&d, &Action::BatchStart(auth(), plan)).err(),
        Some(CONFLICT)
    );
}

#[test]
fn live_mode_grants_expire_without_reinterpreting_delegated_history() {
    use super::governance::*;
    let mut d = live();
    let roles = Roles::new(&[p(6)], &[p(7)]).unwrap();
    commit(&mut d, Action::Govern(auth(), Admin::Staff(roles)));
    let actor = |n, controller| Authority {
        caller: p(n),
        controller,
    };
    let admin = actor(6, false);
    let promoted = actor(6, true);
    let governor = actor(1, false);
    let plan = |op, val| {
        Proposal::new(1, d.changes, op, val, Principal::anonymous(), &[5], &[22]).unwrap()
    };
    assert!(d.live_permission(admin, plan(ORDERS, 1)).is_ok());
    for mode in 0..=2 {
        let cmd = plan(MODE, mode);
        for who in [admin, actor(2, false), actor(7, false), actor(8, false)] {
            assert_eq!(d.live_permission(who, cmd), Err(UNAUTHORIZED));
        }
        assert!(d.live_permission(promoted, cmd).is_ok());
        assert!(d.live_permission(governor, cmd).is_ok());
        assert_eq!(d.proposal(admin, cmd, true).is_ok(), mode < 2);
        // Replay the historical action bytes into a fresh copy. Applying
        // former grants remains deterministic but cannot authorize a new call.
        if mode < 2 {
            let mut past = d.clone();
            for action in [
                Action::BatchStart(admin, cmd),
                Action::BatchSend(admin, 1, 0, checked(13), 22, 0),
                Action::BatchReply(1, 0, true),
            ] {
                commit(&mut past, action);
            }
            assert_eq!(past.batches[0].states[0], APPLIED);
            assert_eq!(past.live_permission(admin, cmd), Err(UNAUTHORIZED));
            let mut race = d.clone();
            commit(&mut race, Action::BatchStart(promoted, cmd));
            assert_eq!(race.live_permission(admin, cmd), Err(UNAUTHORIZED));
            commit(&mut race, Action::BatchSkip(1));
            assert_eq!(race.batches[0].states[0], SKIPPED);
            assert!(!race.locked(5));
        }
    }
}

#[test]
fn supported_successor_requires_the_original_candidate8_predecessor() {
    use crate::observation::{CANDIDATE8, CANDIDATE9, EXPANDED6, UPGRADE89};
    use rotation::{Evidence, RequestPin};
    for from in [CANDIDATE8, CANDIDATE9, EXPANDED6, [5; 32]] {
        let mut d = live();
        d.pools[0].hash = from;
        commit(&mut d, Action::Govern(auth(), Admin::Approve(UPGRADE89)));
        let r = RequestPin {
            revision: d.changes,
            creation: 5,
            pool: p(13),
            from,
            to: UPGRADE89,
        };
        let e = Evidence {
            checked: Checked {
                hash: UPGRADE89,
                ..checked(13)
            },
            prior_hash: from,
            prior_at: 0,
            upgraded_at: 2,
            upgraded_by: p(1),
            deployed_version: 5,
            before: 8,
            after: 9,
            activation: 5,
        };
        let record = Action::RecordUpgrade(auth(), r, e);
        if from == CANDIDATE8 {
            commit(&mut d, record);
            assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE89);
            assert_eq!(decide(&d, &record).err(), Some(CONFLICT));
        } else {
            assert_eq!(decide(&d, &record).err(), Some(DISABLED));
            assert_eq!(d.by_creation(5).unwrap().hash, from);
        }
    }
}

// Compare the relevant owner projection after *every* accepted action.
// This SHA-256 of a test-only native encoding is not a chain commitment.
fn release9_projection(d: &Data) -> String {
    use sha2::{Digest, Sha256};
    let mut sha = Sha256::new();
    sha.update(
        block::encode(&(
            d.changes,
            d.count,
            d.hash,
            d.price,
            d.fee,
            d.governance,
            d.operator,
            d.ready,
            d.enabled,
        ))
        .unwrap(),
    );
    for i in 0..memory::v1::USERS {
        let a = d.users.get(i).copied().unwrap_or_default();
        sha.update(block::encode(&(a.owner, a.free, a.high)).unwrap());
    }
    for p in &d.pools[..memory::v1::POOLS] {
        sha.update(block::encode(&(p.id, p.hash, p.creator, p.creation, p.phase, p.pair)).unwrap());
    }
    for r in &d.rows[..d.count as usize] {
        sha.update(
            block::encode(&(
                r.req,
                r.owner,
                r.ticket,
                r.state,
                r.timestamp,
                r.block,
                r.slot,
                r.creation,
                r.pool,
                r.fees,
            ))
            .unwrap(),
        );
    }
    for b in &d.batches {
        sha.update(block::encode(&(b.plan, b.states, b.caller, b.observed, b.floor)).unwrap());
    }
    format!("{:x}", sha.finalize())
}
// Exported by the prior guarded9 reducer with synthetic release digests.
// The old registry allowed direct batches on unknown images and a return
// to candidate9. A new live request for that return must be refused.
#[test]
fn guarded9_owned_state_survives_replay_including_direct_only_send() {
    replay_guarded(false);
}

#[test]
fn guarded10_observed_upgrade_and_followup_survive_replay() {
    replay_guarded(true);
}

fn replay_guarded(v10: bool) {
    use crate::observation::{CANDIDATE9, UPGRADE910};
    let mut d = Box::new(Data::empty());
    let mut count = 0;
    let history = if v10 {
        include_str!("guarded10.trace")
    } else {
        include_str!("guarded9.trace")
    };
    for (i, line) in history.lines().enumerate() {
        let (payload, expected) = line.split_once(' ').unwrap();
        assert_eq!(payload.len() % 2, 0);
        let bytes: Vec<_> = (0..payload.len())
            .step_by(2)
            .map(|p| u8::from_str_radix(&payload[p..p + 2], 16).unwrap())
            .collect();
        let event: Action = block::decode(&bytes).unwrap();
        assert_eq!(block::encode(&event).unwrap(), bytes);
        if let Action::RecordUpgrade(a, r, _) = event {
            if v10 {
                assert_eq!((r.from, r.to), (CANDIDATE9, UPGRADE910));
                assert!(d.check_live_upgrade(a, r).is_ok());
            } else {
                assert_eq!((r.from, r.to), (UPGRADE910, CANDIDATE9));
                assert_eq!(d.check_live_upgrade(a, r), Err(DISABLED));
            }
        }
        let next = decide(&d, &event).unwrap();
        apply(&mut d, next);
        assert_eq!(release9_projection(&d), expected, "legacy prefix {}", i + 1);
        count += 1;
    }
    assert_eq!(count, 23);
    let first = if v10 { 9 } else { 0 };
    assert_eq!(d.batches[0].floor[0], first);
    assert_eq!(d.batches[0].observed[0], first);
    assert_eq!(d.batches[1].observed[0], 17);
    assert_eq!(
        d.by_creation(5).unwrap().hash,
        if v10 { UPGRADE910 } else { CANDIDATE9 }
    );
}

#[test]
fn only_exact_reviewed_pairs_can_receive_a_new_pin() {
    use crate::observation::{
        CANDIDATE8, CANDIDATE9, CANDIDATE10, CANDIDATE11, CANDIDATE12, CANDIDATE13, CANDIDATE14,
        CANDIDATE15, EXPANDED6, FIXTURE8, FIXTURE9, UPGRADE89, UPGRADE910, UPGRADE911, UPGRADE1011,
        UPGRADE1112, UPGRADE1213, UPGRADE91112, UPGRADE101112, UPGRADE111213, UPGRADE121314,
        UPGRADE9111213, UPGRADE10111213, UPGRADE11121314, UPGRADE911121314, UPGRADE1011121314,
    };
    use rotation::{Evidence, RequestPin};
    let mut wrong = UPGRADE910;
    wrong[7] ^= 1;
    let images = [
        EXPANDED6,
        CANDIDATE8,
        CANDIDATE9,
        UPGRADE89,
        CANDIDATE10,
        UPGRADE910,
        wrong,
        CANDIDATE11,
        UPGRADE1011,
        UPGRADE911,
        CANDIDATE12,
        UPGRADE1112,
        UPGRADE101112,
        UPGRADE91112,
        CANDIDATE13,
        UPGRADE1213,
        UPGRADE111213,
        UPGRADE10111213,
        UPGRADE9111213,
        FIXTURE8,
        CANDIDATE14,
        CANDIDATE15,
        UPGRADE121314,
        UPGRADE11121314,
        UPGRADE1011121314,
        UPGRADE911121314,
        FIXTURE9,
    ];
    for from in images {
        for to in images {
            if from == to {
                continue;
            }
            let mut d = live();
            d.pools[0].hash = from;
            commit(&mut d, Action::Govern(auth(), Admin::Approve(to)));
            let r = RequestPin {
                revision: d.changes,
                creation: 5,
                pool: p(13),
                from,
                to,
            };
            let e = Evidence {
                checked: Checked {
                    hash: to,
                    ..checked(13)
                },
                prior_hash: from,
                prior_at: 0,
                upgraded_at: 2,
                upgraded_by: p(1),
                deployed_version: 5,
                before: 8,
                after: 9,
                activation: 5,
            };
            let admissible = matches!(
                (from, to),
                (FIXTURE8, CANDIDATE8)
                    | (FIXTURE9, CANDIDATE9)
                    | (CANDIDATE8, UPGRADE89)
                    | (CANDIDATE9, UPGRADE910)
                    | (CANDIDATE10, UPGRADE1011)
                    | (UPGRADE910, UPGRADE911)
                    | (CANDIDATE11, UPGRADE1112)
                    | (UPGRADE1011, UPGRADE101112)
                    | (UPGRADE911, UPGRADE91112)
                    | (CANDIDATE12, UPGRADE1213)
                    | (UPGRADE1112, UPGRADE111213)
                    | (UPGRADE101112, UPGRADE10111213)
                    | (UPGRADE91112, UPGRADE9111213)
                    | (CANDIDATE13, CANDIDATE14)
                    | (CANDIDATE14, CANDIDATE15)
                    | (UPGRADE1213, UPGRADE121314)
                    | (UPGRADE111213, UPGRADE11121314)
                    | (UPGRADE10111213, UPGRADE1011121314)
                    | (UPGRADE9111213, UPGRADE911121314)
            );
            assert_eq!(d.check_live_upgrade(auth(), r).is_ok(), admissible);
            if admissible {
                let x = Action::RecordUpgrade(auth(), r, e);
                commit(&mut d, x);
                assert_eq!(d.by_creation(5).unwrap().hash, to);
                assert_eq!(decide(&d, &x).err(), Some(CONFLICT));
            } else {
                assert_eq!(d.by_creation(5).unwrap().hash, from);
                if matches!(
                    to,
                    UPGRADE910
                        | CANDIDATE10
                        | CANDIDATE11
                        | UPGRADE1011
                        | UPGRADE911
                        | CANDIDATE12
                        | UPGRADE1112
                        | UPGRADE101112
                        | UPGRADE91112
                        | CANDIDATE13
                        | UPGRADE1213
                        | UPGRADE111213
                        | UPGRADE10111213
                        | UPGRADE9111213
                        | CANDIDATE14
                        | CANDIDATE15
                        | UPGRADE121314
                        | UPGRADE11121314
                        | UPGRADE1011121314
                        | UPGRADE911121314
                ) {
                    assert_eq!(
                        decide(&d, &Action::RecordUpgrade(auth(), r, e)).err(),
                        Some(DISABLED)
                    );
                }
            }
        }
    }
}
#[test]
fn build15_only_accepts_exact_anchored_c13_c14_c15() {
    use crate::observation::{CANDIDATE12, CANDIDATE13, CANDIDATE14, CANDIDATE15};
    use rotation::{Evidence, Link, RequestPin};
    let mut d = live();
    d.pools[0].hash = CANDIDATE13;
    commit(&mut d, Action::Govern(auth(), Admin::Approve(CANDIDATE15)));
    let skip = RequestPin {
        revision: d.changes,
        creation: 5,
        pool: p(13),
        from: CANDIDATE13,
        to: CANDIDATE15,
    };
    assert_eq!(d.check_live_upgrade(auth(), skip).err(), Some(DISABLED));
    commit(&mut d, Action::Govern(auth(), Admin::Approve(CANDIDATE14)));
    let direct = RequestPin {
        revision: d.changes,
        to: CANDIDATE14,
        ..skip
    };
    let first = Evidence {
        checked: Checked {
            hash: CANDIDATE14,
            ..checked(13)
        },
        prior_hash: CANDIDATE13,
        prior_at: 0,
        upgraded_at: 2,
        upgraded_by: p(1),
        deployed_version: 5,
        before: 8,
        after: 9,
        activation: 5,
    };
    commit(&mut d, Action::RecordUpgrade(auth(), direct, first));
    commit(&mut d, Action::Govern(auth(), Admin::Approve(CANDIDATE15)));
    let pin = RequestPin {
        revision: d.changes,
        from: CANDIDATE14,
        ..skip
    };
    let ev = Evidence {
        checked: Checked {
            hash: CANDIDATE15,
            ..checked(13)
        },
        prior_hash: CANDIDATE14,
        prior_at: 2,
        upgraded_at: 3,
        deployed_version: 8,
        before: 10,
        after: 11,
        ..first
    };
    let link = Link {
        initial_hash: CANDIDATE13,
        initial_at: 0,
        initial_version: 1,
        prior_version: 5,
        prior_by: p(1),
    };
    assert_eq!(
        decide(&d, &Action::RecordUpgrade(auth(), pin, ev)).err(),
        Some(CONFLICT)
    );
    for initial_hash in [CANDIDATE12, CANDIDATE14, [0xaa; 32]] {
        let changed = Link {
            initial_hash,
            ..link
        };
        assert_eq!(
            decide(&d, &Action::RecordLinkedUpgrade(auth(), pin, ev, changed)).err(),
            Some(CONFLICT)
        );
    }
    let event = Action::RecordLinkedUpgrade(auth(), pin, ev, link);
    commit(&mut d, event);
    assert_eq!(d.by_creation(5).unwrap().hash, CANDIDATE15);
    assert_eq!(decide(&d, &event).err(), Some(CONFLICT));
}

#[test]
fn chained_successor_requires_governance_and_exact_anchored_timeline() {
    use crate::observation::{CANDIDATE9, UPGRADE910, UPGRADE911};
    use rotation::{Evidence, Link, RequestPin};
    let mut d = live();
    d.pools[0].hash = UPGRADE910;
    commit(&mut d, Action::Govern(auth(), Admin::Approve(UPGRADE911)));
    let pin = RequestPin {
        revision: d.changes,
        creation: 5,
        pool: p(13),
        from: UPGRADE910,
        to: UPGRADE911,
    };
    let link = Link {
        initial_hash: CANDIDATE9,
        initial_at: 0,
        initial_version: 3,
        prior_version: 6,
        prior_by: p(1),
    };
    let ev = Evidence {
        checked: Checked {
            hash: UPGRADE911,
            ..checked(13)
        },
        prior_hash: UPGRADE910,
        prior_at: 2,
        upgraded_at: 4,
        upgraded_by: p(1),
        deployed_version: 8,
        before: 9,
        after: 10,
        activation: 5,
    };
    assert_eq!(
        decide(&d, &Action::RecordUpgrade(auth(), pin, ev)).err(),
        Some(CONFLICT)
    );
    for case in 0..10 {
        let (mut l, mut e) = (link, ev);
        match case {
            0 => l.initial_hash[0] ^= 1,
            1 => l.initial_at = 1,
            2 => l.prior_version = l.initial_version,
            3 => l.prior_version = e.deployed_version,
            4 => l.prior_by = p(2),
            5 => e.prior_at = 1,
            6 => e.prior_at = e.upgraded_at,
            7 => e.upgraded_by = p(9),
            8 => e.prior_hash = CANDIDATE9,
            _ => l.initial_version = 0,
        }
        assert!(decide(&d, &Action::RecordLinkedUpgrade(auth(), pin, e, l)).is_err());
    }
    let event = Action::RecordLinkedUpgrade(auth(), pin, ev, link);
    commit(&mut d, event);
    assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE911);
    assert_eq!(decide(&d, &event).err(), Some(CONFLICT));
}

#[path = "growth_tests.rs"]
mod growth_tests;

// Captured from the prior V2 reducer using synthetic creator data. The
// record bytes include Expanded, both governance acknowledgements and both
// predecessor pin changes. No remote call executes on replay.
fn replay_guarded11() -> Box<Data> {
    let mut d = Box::new(Data::empty());
    let mut events = 0;
    for (index, line) in include_str!("guarded11.trace").lines().enumerate() {
        let (payload, expected) = line.split_once(' ').unwrap();
        assert_eq!(payload.len() % 2, 0);
        let bytes: Vec<_> = (0..payload.len())
            .step_by(2)
            .map(|p| u8::from_str_radix(&payload[p..p + 2], 16).unwrap())
            .collect();
        let event: Action = block::decode(&bytes).unwrap();
        assert_eq!(block::encode(&event).unwrap(), bytes);
        let delta = decide(&d, &event).unwrap();
        apply(&mut d, delta);
        assert_eq!(
            release9_projection(&d),
            expected,
            "legacy prefix {}",
            index + 1
        );
        events += 1;
    }
    assert_eq!(events, 25);
    assert_eq!(
        d.by_creation(5).unwrap().hash,
        crate::observation::UPGRADE911
    );
    assert_eq!(d.batches[1].observed[0], 10);
    d
}

#[test]
fn guarded11_replay_extends_only_with_two_ordered_verified_predecessors() {
    use crate::observation::{CANDIDATE9, UPGRADE910, UPGRADE911, UPGRADE91112};
    use rotation::{Evidence, Hop, Link, RequestPin};
    let mut d = replay_guarded11();
    commit(&mut d, Action::Govern(auth(), Admin::Approve(UPGRADE91112)));
    let pin = RequestPin {
        revision: d.changes,
        creation: 5,
        pool: p(13),
        from: UPGRADE911,
        to: UPGRADE91112,
    };
    let link = Link {
        initial_hash: CANDIDATE9,
        initial_at: 0,
        initial_version: 1,
        prior_version: 80,
        prior_by: p(1),
    };
    let mid = Hop {
        hash: UPGRADE910,
        at: 2,
        version: 40,
        by: p(1),
    };
    let ev = Evidence {
        checked: Checked {
            hash: UPGRADE91112,
            ..checked(13)
        },
        prior_hash: UPGRADE911,
        prior_at: 4,
        upgraded_at: 6,
        upgraded_by: p(1),
        deployed_version: 120,
        before: 128,
        after: 129,
        activation: 5,
    };
    assert_eq!(
        decide(&d, &Action::RecordUpgrade(auth(), pin, ev)).err(),
        Some(CONFLICT)
    );
    assert_eq!(
        decide(&d, &Action::RecordLinkedUpgrade(auth(), pin, ev, link)).err(),
        Some(CONFLICT)
    );
    for case in 0..12 {
        let (mut l, mut e, mut h) = (link, ev, mid);
        match case {
            0 => l.initial_hash[0] ^= 1,
            1 => l.initial_at = 1,
            2 => h.version = l.initial_version,
            3 => h.version = l.prior_version,
            4 => l.prior_by = p(2),
            5 => h.at = 1,
            6 => h.at = e.prior_at,
            7 => e.upgraded_by = p(9),
            8 => e.prior_hash = CANDIDATE9,
            9 => l.initial_version = 0,
            10 => h.by = p(2),
            _ => h.hash = UPGRADE911,
        }
        assert!(decide(&d, &Action::RecordTrailUpgrade(auth(), pin, e, l, h)).is_err());
    }
    let event = Action::RecordTrailUpgrade(auth(), pin, ev, link, mid);
    let encoded = block::encode(&event).unwrap();
    assert_eq!(encoded[0], 16);
    commit(&mut d, event);
    assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE91112);
    assert_eq!(decide(&d, &event).err(), Some(CONFLICT));
}

// Captured by the strict V3 reducer for registry 617404e8. This extends
// the earlier projection with the retained indexes, gross totals, ordinary
// high-water marks and both terminal payments. Never dispatch during replay.
fn release12_projection(d: &Data) -> String {
    use sha2::{Digest, Sha256};
    let mut sha = Sha256::new();
    sha.update(release9_projection(d));
    sha.update(
        block::encode(&(
            d.free,
            d.escrow,
            d.earned,
            d.transfers,
            d.shared_used,
            d.stamp(),
            d.ledger,
        ))
        .unwrap(),
    );
    sha.update(
        block::encode(&(
            d.owners.iter().collect::<Vec<_>>(),
            d.vacant.iter().collect::<Vec<_>>(),
            d.requests.iter().collect::<Vec<_>>(),
            d.filtered.iter().collect::<Vec<_>>(),
            d.rights.iter().collect::<Vec<_>>(),
            d.receipts.iter().collect::<Vec<_>>(),
            d.latest.iter().collect::<Vec<_>>(),
        ))
        .unwrap(),
    );
    for (owner, s) in &d.stats {
        sha.update(
            block::encode(&(
                owner, s.high, s.pending, s.rights, s.exits, s.funding, s.funded,
            ))
            .unwrap(),
        );
    }
    for (key, r) in &d.exits {
        sha.update(
            block::encode(&(
                key, r.terms, r.ordinal, r.state, r.created, r.resolved, r.block,
            ))
            .unwrap(),
        );
    }
    format!("{:x}", sha.finalize())
}

fn replay_guarded12() -> Box<Data> {
    use crate::observation::{UPGRADE910, UPGRADE911, UPGRADE91112};
    let mut d = Box::new(Data::empty());
    let mut count = 0;
    for (i, line) in include_str!("guarded12.trace").lines().enumerate() {
        let (payload, expected) = line.split_once(' ').unwrap();
        assert_eq!(payload.len() % 2, 0);
        let bytes: Vec<_> = (0..payload.len())
            .step_by(2)
            .map(|p| u8::from_str_radix(&payload[p..p + 2], 16).unwrap())
            .collect();
        let event: Action = block::decode(&bytes).unwrap();
        assert_eq!(block::encode(&event).unwrap(), bytes);
        let delta = decide(&d, &event).unwrap();
        apply(&mut d, delta);
        count = i + 1;
        assert_eq!(
            release12_projection(&d),
            expected,
            "strict V3 prefix {count}"
        );
        match count {
            20 => assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE910),
            25 => assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE911),
            27 => assert_eq!(
                (bytes[0], d.by_creation(5).unwrap().hash),
                (16, UPGRADE91112)
            ),
            37 | 39 => {
                assert_eq!((bytes[0], wallet(&d, 4), d.transfers), (17, 0, 1));
                assert_eq!(decide(&d, &event).err(), Some(REPLAY));
            }
            38 | 40 => {
                assert_eq!((bytes[0], d.transfers), (18, 0));
                assert_eq!(decide(&d, &event).err(), Some(USED));
            }
            _ => {}
        }
    }
    assert_eq!(count, 40);
    d
}

#[test]
fn guarded12_keeps_three_upgrades_and_terminal_owner_receipts() {
    use crate::observation::UPGRADE91112;
    let d = replay_guarded12();
    let owner = p(4);
    let pool = d.by_creation(5).unwrap();
    assert_eq!(
        (pool.id, pool.creator, pool.phase, pool.hash),
        (p(13), p(3), ACTIVE, UPGRADE91112)
    );
    assert_eq!(d.item(4).unwrap().state, RETURNED);
    assert_eq!(d.request(owner, u64::MAX).unwrap().state, REFUSED);
    assert_eq!(d.exit_row(owner, 1).unwrap().state, REFUSED);
    let paid = d.exit_row(owner, 2).unwrap();
    assert_eq!((paid.state, paid.block), (DONE, 3));
    assert!(d.block_seen(3));
    assert_eq!(d.exit_row(pool.creator, 2), None);
    assert_eq!(
        (wallet(&d, 3), wallet(&d, 4), d.free, d.earned, d.escrow),
        (5, 0, 5, 3, 0)
    );
    assert_eq!(
        (d.stamp(), d.count, d.transfers, d.shared_used),
        (12, 10, 0, 0)
    );
    assert_eq!(d.batches[1].observed[0], 10);
}

#[test]
fn guarded12_admits_the_fourth_upgrade_only_on_the_original_approved_chain() {
    use crate::observation::{CANDIDATE9, UPGRADE910, UPGRADE911, UPGRADE91112, UPGRADE9111213};
    use rotation::{Evidence, Hop, Link, RequestPin};
    let mut d = replay_guarded12();
    let paid = d.exit_row(p(4), 2);
    commit(
        &mut d,
        Action::Govern(auth(), Admin::Approve(UPGRADE9111213)),
    );
    let pin = RequestPin {
        revision: d.changes,
        creation: 5,
        pool: p(13),
        from: UPGRADE91112,
        to: UPGRADE9111213,
    };
    let link = Link {
        initial_hash: CANDIDATE9,
        initial_at: 0,
        initial_version: 1,
        prior_version: 120,
        prior_by: p(1),
    };
    let hops = [
        Hop {
            hash: UPGRADE911,
            at: 4,
            version: 80,
            by: p(1),
        },
        Hop {
            hash: UPGRADE910,
            at: 2,
            version: 40,
            by: p(1),
        },
    ];
    let ev = Evidence {
        checked: Checked {
            hash: UPGRADE9111213,
            ..checked(13)
        },
        prior_hash: UPGRADE91112,
        prior_at: 6,
        upgraded_at: 8,
        upgraded_by: p(1),
        deployed_version: 160,
        before: 161,
        after: 162,
        activation: 5,
    };
    let prior = release12_projection(&d);
    for skipped in [
        Action::RecordUpgrade(auth(), pin, ev),
        Action::RecordLinkedUpgrade(auth(), pin, ev, link),
        Action::RecordTrailUpgrade(auth(), pin, ev, link, hops[0]),
        Action::RecordTrailUpgrade(auth(), pin, ev, link, hops[1]),
    ] {
        assert_eq!(decide(&d, &skipped).err(), Some(CONFLICT));
    }
    for i in 0..2 {
        for fault in 0..13 {
            let (mut chain, mut first, mut evidence) = (hops, link, ev);
            match fault {
                0 => chain[i].hash[0] ^= 1,
                1 => chain[i].by = p(2),
                2 => chain[i].at = 1,
                3 => chain[i].at = ev.prior_at,
                4 => chain[i].version = link.initial_version,
                5 => chain[i].version = link.prior_version,
                6 => chain[i] = hops[1 - i],
                7 => chain.swap(0, 1),
                8 => first.initial_hash = hops[i].hash,
                9 => evidence.after += 1,
                10 => first.prior_by = p(2),
                11 => chain[i].at = hops[1 - i].at,
                _ => chain[i].version = hops[1 - i].version,
            }
            assert_eq!(
                decide(
                    &d,
                    &Action::RecordSeriesUpgrade(auth(), pin, evidence, first, chain)
                )
                .err(),
                Some(CONFLICT)
            );
        }
    }
    assert_eq!(release12_projection(&d), prior);
    let event = Action::RecordSeriesUpgrade(auth(), pin, ev, link, hops);
    assert_eq!(block::encode(&event).unwrap()[0], 19);

    // Check journal headroom with full-length principals, digests and
    // integer encodings. These are size probes, not admitted commands.
    let principal = Principal::from_slice(&[0xff; 29]);
    let hash = [0xff; 32];
    let max = u64::MAX;
    let step = Hop {
        hash,
        at: max,
        version: max,
        by: principal,
    };
    let largest = Action::RecordSeriesUpgrade(
        Authority {
            caller: principal,
            controller: true,
        },
        RequestPin {
            revision: u16::MAX,
            creation: max,
            pool: principal,
            from: hash,
            to: hash,
        },
        Evidence {
            checked: Checked {
                id: principal,
                hash,
                governance: principal,
            },
            prior_hash: hash,
            prior_at: max,
            upgraded_at: max,
            upgraded_by: principal,
            deployed_version: max,
            before: max,
            after: max,
            activation: max,
        },
        Link {
            initial_hash: hash,
            initial_at: max,
            initial_version: max,
            prior_version: max,
            prior_by: principal,
        },
        [step; 2],
    );
    let encoded = block::encode(&largest).unwrap();
    assert!(
        encoded.len() <= 1024,
        "{} bytes of the 2048-byte payload budget",
        encoded.len()
    );
    assert_eq!(
        block::encode(&block::decode::<Action>(&encoded).unwrap()).unwrap(),
        encoded
    );

    commit(&mut d, event);
    assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE9111213);
    assert_eq!(d.exit_row(p(4), 2), paid);
    assert_eq!(decide(&d, &event).err(), Some(CONFLICT));
}

#[path = "rotation14_tests.rs"]
mod rotation14_tests;

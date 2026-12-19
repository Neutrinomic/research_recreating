use super::*;

// All requests use the production reducer and serialized journal actions.
fn projected_v2(d: Data) -> memory::v2::Data {
    assert!(d.exits.is_empty());
    memory::v2::Data {
        controls: d.controls,
        count: d.count,
        rows: d.rows,
        users: d.users,
        vacant: d.vacant,
        owners: d.owners,
        stats: d.stats,
        requests: d.requests,
        filtered: d.filtered,
        receipts: d.receipts,
        rights: d.rights,
        free: d.free,
        escrow: d.escrow,
        earned: d.earned,
        transfers: d.transfers,
    }
}

fn terminal(d: &mut Data, owner: Principal, block: u64) {
    let before = u64::from(d.count);
    commit(d, new_command(owner, 1, PULL, 0));
    commit(d, done(before + 1, true, block));
    commit(d, new_command(owner, u64::MAX - 5, ISSUE, 0));
    commit(d, new_command(owner, u64::MAX - 4, RETURN, before + 2));
    for n in 1..=4 {
        commit(d, new_command(owner, u64::MAX - (4 - n), WITHDRAW, 0));
        commit(d, done(before + 3 + n, false, 0));
    }
}

fn signed(d: &Data, owner: Principal) -> (ExitTerms, u64) {
    let s = d.exit_status(owner, 0).unwrap();
    (
        ExitTerms {
            owner,
            sequence: s.next_sequence,
            ledger: s.ledger,
            gross: s.available,
            fee: s.fee,
            revision: s.revision,
            anchor: s.anchor,
            expires: s.retry_after + exit::LIFETIME,
        },
        s.retry_after,
    )
}

#[test]
fn supplemental_exit_requires_terminal_state_authority_and_exact_terms() {
    let mut d = init();
    let owner = person(0);
    terminal(&mut d, owner, 0);
    let (q, now) = signed(&d, owner);
    let prior = d.request(owner, u64::MAX).unwrap();
    let stored = projected_v2(*d);
    let mut bad = stored.clone();
    bad.count += 1;
    assert!(upgrade::retain(bad).is_err());
    let mut d = upgrade::retain(stored).unwrap();
    assert_eq!(d.request(owner, u64::MAX), Some(prior));
    for caller in [
        Principal::anonymous(),
        Principal::management_canister(),
        p(1),
        p(2),
        person(1),
    ] {
        assert_eq!(d.start_exit(caller, q, now), Err(UNAUTHORIZED));
        assert!(d.exit_status(caller, now).is_none());
    }
    assert_eq!(d.start_exit(owner, q, now - 1), Err(exit::COOLDOWN));
    for stale in [
        ExitTerms { sequence: 0, ..q },
        ExitTerms { sequence: 2, ..q },
        ExitTerms { ledger: p(11), ..q },
        ExitTerms {
            gross: q.gross - 1,
            ..q
        },
        ExitTerms {
            gross: q.gross + 1,
            ..q
        },
        ExitTerms {
            fee: q.fee + 1,
            ..q
        },
        ExitTerms {
            revision: q.revision - 1,
            ..q
        },
        ExitTerms {
            anchor: q.anchor + 1,
            ..q
        },
        ExitTerms { expires: now, ..q },
        ExitTerms {
            expires: q.expires + 1,
            ..q
        },
    ] {
        assert!(d.start_exit(owner, stale, now).is_err());
    }
    let stamp = d.stamp();
    let start = Action::Exit(owner, q, now);
    commit(&mut d, start);
    assert_eq!((d.free, d.transfers, d.stamp()), (0, 1, stamp + 1));
    assert_eq!(decide(&d, &start).err(), Some(REPLAY));
    assert_eq!(
        d.start_exit(owner, ExitTerms { gross: 1, ..q }, now),
        Err(CONFLICT)
    );
    assert_eq!(
        d.start_exit(owner, ExitTerms { sequence: 2, ..q }, now),
        Err(BUSY)
    );
    let pending = d.exit_row(owner, 1).unwrap();
    assert_eq!(pending.state, PENDING);
    assert_ne!(
        pending.transfer(p(90)).memo,
        prior.transfer(p(90), q.ledger).memo
    );
    assert_eq!(d.finish_exit(owner, 1, true, 0, now), Err(CONFLICT));
    assert_eq!(d.finish_exit(owner, 1, false, 42, now), Err(CONFLICT));
    assert_eq!(d.finish_exit(owner, 1, false, 0, now - 1), Err(CONFLICT));
    assert_eq!(d.finish_exit(p(1), 1, true, 1, now), Err(MISSING));
    assert!(d.totals().unwrap().pending);
    let fee = Admin::Fee {
        ledger: q.ledger,
        revision: q.revision,
        fee: 3,
    };
    commit(&mut d, Action::Govern(auth(), fee));
    assert_eq!(d.exit_row(owner, 1), Some(pending));
    commit(&mut d, Action::ExitReply(owner, 1, true, 1, q.expires + 1));
    assert_eq!(d.finish_exit(owner, 1, false, 0, q.expires + 2), Err(USED));
    assert_eq!((d.free, d.transfers, d.stamp()), (0, 0, stamp + 1));
    assert!(d.block_seen(1));
    assert_eq!(d.request(owner, u64::MAX), Some(prior));
    assert_eq!(d.start_exit(owner, q, q.expires + 2), Err(REPLAY));
    assert_eq!(d.exit_row(owner, 1).unwrap().state, DONE);
}

#[test]
fn every_protected_exit_and_all_shared_attempts_fit_after_ordinary_saturation() {
    let mut d = init();
    for i in 0..USERS {
        let who = person(i);
        commit(&mut d, new_command(who, 1, PULL, 0));
        commit(&mut d, done((2 * i + 1) as u64, true, i as u64));
        commit(&mut d, new_command(who, 2, ISSUE, 0));
    }
    while usize::from(d.count) < GENERAL {
        let id = d.high(person(0)) + 1;
        commit(&mut d, new_command(person(0), id, PULL, 0));
        let ticket = d.count;
        commit(&mut d, done(u64::from(ticket), false, 0));
    }
    for i in 0..USERS {
        let who = person(i);
        commit(
            &mut d,
            new_command(who, u64::MAX - 4, RETURN, (2 * i + 2) as u64),
        );
        for n in 1..=4 {
            commit(&mut d, new_command(who, u64::MAX - (4 - n), WITHDRAW, 0));
            let ticket = d.count;
            commit(&mut d, done(u64::from(ticket), false, 0));
        }
    }
    assert_eq!(d.count as usize, CAP);
    let mut d = upgrade::retain(projected_v2(*d)).unwrap();
    let mut seen = std::collections::BTreeSet::new();
    for i in 0..USERS {
        let who = person(i);
        let limit = if i == 0 {
            PROTECTED + SHARED
        } else {
            PROTECTED
        };
        for seq in 1..=limit {
            let (q, now) = signed(&d, who);
            assert_eq!(q.sequence, seq);
            assert_eq!(d.start_exit(who, q, now - 1), Err(exit::COOLDOWN));
            commit(&mut d, Action::Exit(who, q, now));
            let row = d.exit_row(who, seq).unwrap();
            assert!(seen.insert(row.transfer(p(90)).memo));
            assert_eq!(d.start_exit(who, q, now), Err(REPLAY));
            let paid = i != 0 && seq == limit;
            let block = if paid { (i + USERS) as u64 } else { 0 };
            commit(&mut d, Action::ExitReply(who, seq, paid, block, now + 1));
            assert_eq!(d.high(who), u64::MAX);
            assert_eq!(d.request(who, u64::MAX).unwrap().state, REFUSED);
        }
        let status = d.exit_status(who, u64::MAX).unwrap();
        assert_eq!(status.allowance, 0);
        if i == 0 {
            assert_eq!((status.code, status.available), (exit::LIMIT, 8));
            let (q, now) = signed(&d, who);
            assert_eq!(d.start_exit(who, q, now), Err(exit::LIMIT));
        } else {
            assert_eq!(status.available, 0);
        }
    }
    assert_eq!(
        (d.count as usize, d.exits.len(), seen.len()),
        (CAP, EXTRA, EXTRA)
    );
    assert_eq!(
        (d.stamp(), d.free, d.transfers, d.shared_used),
        (59872, 8, 0, 5600)
    );
    assert_eq!(d.receipts.len(), USERS * 2 - 1);
}

#[test]
fn intervening_refused_exit_invalidates_treasury_balance_probe() {
    // The returned funds and pending count look identical after refusal.
    // The admission stamp must still force a fresh observed ledger balance.
    let mut d = live();
    let creation = d.find(pair()).unwrap().creation;
    commit(&mut d, Action::Govern(auth(), Admin::Retire(creation)));
    commit(
        &mut d,
        Action::Retired {
            creation,
            accepted: true,
        },
    );
    let owner = person(0);
    terminal(&mut d, owner, 0);
    let payout = Spend {
        id: 1,
        recipient: p(50),
        gross: 3,
        fee: 2,
        balance: 24,
        stamp: d.stamp(),
        ..Spend::default()
    };
    assert!(d.spend(p(1), payout).is_ok());
    let (q, now) = signed(&d, owner);
    commit(&mut d, Action::Exit(owner, q, now));
    assert_eq!(
        d.spend(
            p(1),
            Spend {
                stamp: d.stamp(),
                ..payout
            }
        )
        .err(),
        Some(BUSY)
    );
    commit(
        &mut d,
        Action::ExitReply(owner, q.sequence, false, 0, now + 1),
    );
    assert_eq!(d.spend(p(1), payout).err(), Some(CONFLICT));
    assert!(
        d.spend(
            p(1),
            Spend {
                stamp: d.stamp(),
                ..payout
            }
        )
        .is_ok()
    );
    assert_eq!((d.free, d.earned, d.escrow), (18, 3, 3));
}

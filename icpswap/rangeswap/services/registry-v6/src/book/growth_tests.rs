use super::*;

fn new_command(owner: Principal, id: u64, kind: u8, link: u64) -> Action {
    let Action::Submit {
        req,
        now,
        checked,
        mut funding,
        ..
    } = action(3, id, kind, link)
    else {
        unreachable!()
    };
    if let Some(f) = &mut funding {
        f.owner = owner;
    }
    Action::Expanded {
        owner,
        req,
        now,
        checked,
        funding,
    }
}

fn project_v1(d: &Data) -> memory::v1::Data {
    use memory::v1 as old;
    let mut rows = [Row::default(); old::CAP];
    let mut users = [Account::default(); old::USERS];
    rows[..d.rows.len()].copy_from_slice(&d.rows);
    users[..d.users.len()].copy_from_slice(&d.users);
    old::Data {
        roles: d.roles,
        batches: d.batches,
        spends: d.spends,
        release: d.release,
        jobs: d.jobs[..old::POOLS].try_into().unwrap(),
        weights: d.weights[..old::POOLS].try_into().unwrap(),
        pools: d.pools[..old::POOLS].try_into().unwrap(),
        tokens: d.tokens[..old::TOKENS].try_into().unwrap(),
        ledger: d.ledger,
        governance: d.governance,
        operator: d.operator,
        enabled: d.enabled,
        ready: d.ready,
        hash: d.hash,
        price: d.price,
        fee: d.fee,
        count: d.count,
        changes: d.changes,
        rows,
        users,
    }
}

#[test]
fn legacy_held_credit_stays_locked_and_retains_replay() {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 0),
        action(3, 2, ISSUE, 0),
        action(3, 3, CREATE, 2),
        action(4, 1, PULL, 0),
        done(4, false, 0),
        action(5, 1, PULL, 0),
    ] {
        commit(&mut d, a);
    }
    let mut restored = upgrade::migrate(project_v1(&d)).unwrap();
    assert_eq!(restored.requests, d.requests);
    assert_eq!(restored.stats, d.stats);
    assert_eq!(restored.rights, d.rights);
    assert_eq!(restored.receipts, d.receipts);
    assert_eq!(restored.owners, d.owners);
    assert_eq!(restored.rows, d.rows);
    assert_eq!(restored.free, 5);
    assert_eq!(restored.escrow, 3);
    assert!(restored.totals().unwrap().pending);
    assert_eq!(
        decide(&restored, &new_command(p(4), 1, PULL, 0)).err(),
        Some(REPLAY)
    );
    assert_eq!(
        decide(&restored, &new_command(p(3), 4, RETURN, 2)).err(),
        Some(USED)
    );
    assert_eq!(decide(&restored, &done(5, true, 0)).err(), Some(CONFLICT));
    for a in [
        done(3, false, 0),
        new_command(p(3), 4, RETURN, 2),
        done(5, true, 1),
        new_command(p(4), 2, PULL, 0),
        done(7, true, 2),
    ] {
        commit(&mut restored, a);
        commit(&mut d, a);
        assert_eq!(restored.rows, d.rows);
        assert_eq!(restored.stats, d.stats);
        assert_eq!(restored.owners, d.owners);
    }
    assert_eq!(wallet(&restored, 3), 8);
    assert_eq!(
        (restored.free, restored.escrow, restored.earned),
        (24, 0, 0)
    );
    assert!(!restored.totals().unwrap().pending);
}

#[test]
fn conversion_rejects_mismatched_cash_high_and_pending_pool() {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 0),
        action(3, 2, ISSUE, 0),
        action(3, 3, CREATE, 2),
    ] {
        commit(&mut d, a);
    }
    let old = project_v1(&d);
    for fault in 0..5 {
        let mut bad = old;
        match fault {
            0 => bad.users[0].free += 1,
            1 => bad.users[0].high += 1,
            2 => bad.rows[1].state = READY,
            3 => bad.rows[2].slot = 1,
            _ => bad.pools[0].creator = p(7),
        }
        assert!(upgrade::migrate(bad).is_err());
    }
}

fn person(n: usize) -> Principal {
    let mut bytes = [0; 5];
    bytes[..4].copy_from_slice(&(n as u32).to_be_bytes());
    bytes[4] = 1;
    Principal::from_slice(&bytes)
}

#[test]
fn every_wallet_can_return_and_exit_at_the_exact_row_limit() {
    let mut d = init();
    for i in 0..USERS {
        let who = person(i);
        commit(&mut d, new_command(who, 1, PULL, 0));
        commit(&mut d, done((2 * i + 1) as u64, true, i as u64));
        commit(&mut d, new_command(who, 2, ISSUE, 0));
    }
    assert_eq!(d.rights.len(), MAX_RIGHTS);
    assert_eq!(d.owners.len(), USERS);
    assert_eq!(
        decide(&d, &new_command(person(USERS), 1, PULL, 0)).err(),
        Some(BUSY)
    );
    let mut id = 2;
    while usize::from(d.count) < GENERAL {
        id += 1;
        commit(&mut d, new_command(person(0), id, PULL, 0));
        let ticket = d.count;
        commit(&mut d, done(u64::from(ticket), false, 0));
    }
    assert_eq!(
        decide(&d, &new_command(person(0), id + 1, PULL, 0)).err(),
        Some(BUSY)
    );
    for i in 0..USERS {
        let who = person(i);
        let id = if i == 0 { id + 1 } else { 3 };
        let ticket = (2 * i + 2) as u64;
        let command = new_command(who, id, RETURN, ticket);
        commit(&mut d, command);
        assert_eq!(decide(&d, &command).err(), Some(REPLAY));
        for n in 1..=EXIT_TRIES {
            commit(&mut d, new_command(who, id + u64::from(n), WITHDRAW, 0));
            let ticket = u64::from(d.count);
            commit(
                &mut d,
                done(ticket, n == EXIT_TRIES, USERS as u64 + i as u64),
            );
            assert_eq!(d.attempts(who), EXIT_TRIES - n);
        }
    }
    assert_eq!(d.count as usize, CAP);
    assert!(d.rights.is_empty());
    assert_eq!((d.free, d.earned, d.escrow, d.transfers), (0, 0, 0, 0));
    assert_eq!(d.receipts.len(), USERS * 2);
    assert_eq!(d.requests.len(), CAP);
    assert_eq!(d.filtered.len(), CAP * 2);
    assert!(d.users.iter().all(|u| u.free == 0));
}

#[test]
fn high_request_preserves_available_exit_numbers() {
    let mut d = init();
    let mut last = new_command(p(3), 1, PULL, 0);
    if let Action::Expanded { ref mut req, .. } = last {
        req.id = u64::MAX - 3;
    }
    assert_eq!(decide(&d, &last).err(), Some(INVALID));
    if let Action::Expanded { ref mut req, .. } = last {
        req.id -= 1;
    }
    commit(&mut d, last);
    commit(&mut d, done(1, true, 0));
    assert!(d.terminal(p(3)));
    for i in 1..=4 {
        commit(&mut d, new_command(p(3), u64::MAX - 4 + i, WITHDRAW, 0));
        commit(&mut d, done(1 + i, i == 4, 1));
    }
    assert_eq!(d.high(p(3)), u64::MAX);
    assert_eq!(wallet(&d, 3), 0);
}

#[test]
fn rechain_identity_header_and_event_budget() {
    use cdk_rsx_rechain::Chain;
    let overhead = block::encode_header(&block::RecordHeader {
        format: block::RECORD_FORMAT,
        context: block::RecordContext {
            source: Principal::from_slice(&[255; 29]),
            genesis: [0x71; 32],
            chain: 0,
            index: u64::MAX,
            phash: Some([255; 32]),
            committed_at_ns: u64::MAX,
            contract: Journal::CONTRACT,
            blinding_epoch: u64::MAX,
        },
        read_policy: vec![],
    })
    .unwrap()
    .len()
        + 32;
    assert!(overhead + 2048 <= 3000);
    assert_eq!(Journal::CONTRACT, cdk_rsx_rechain::RecordContract::IDENTITY);
    let events = 2 * (CAP + EXTRA) + 2 * EDITS as usize + POOLS * (2 + 20) + 18 * 16 + 2 * 16;
    assert_eq!(events, 131072);
    assert_eq!((CAP, POOLS, EDITS), (37888, 128, 4096));
}

// Alice's first activation is refused. Bob publishes the same pair first,
// so Alice's next request reports EXISTS without consuming her passcode.
fn earlier_attempts() -> Box<Data> {
    let mut d = init();
    for a in [
        action(3, 1, PULL, 0),
        done(1, true, 0),
        action(4, 1, PULL, 0),
        done(2, true, 1),
        action(3, 2, ISSUE, 0),
        action(4, 2, ISSUE, 0),
        action(3, 3, CREATE, 3),
        done(5, false, 0),
        action(4, 3, CREATE, 4),
        done(6, true, 0),
        action(3, 4, CREATE, 3),
    ] {
        commit(&mut d, a);
    }
    assert_eq!(d.item(5).unwrap().state, REFUSED);
    assert_eq!(d.item(7).unwrap().state, EXISTS);
    d
}

fn next_creation(d: &mut Data) {
    commit(d, Action::Govern(auth(), Admin::Retire(6)));
    commit(
        d,
        Action::Retired {
            creation: 6,
            accepted: true,
        },
    );
    let mut request = action(3, 5, CREATE, 3);
    if let Action::Submit {
        checked: evidence, ..
    } = &mut request
    {
        *evidence = Some(checked(14));
    }
    commit(d, request);
}

#[test]
fn reverse_links_preserve_earlier_attempts_and_final_dispositions() {
    fn verify(d: &Data, state: u8, totals: (u64, u64, u64)) {
        let restored = upgrade::migrate(project_v1(d)).unwrap();
        assert_eq!(restored.item(3).unwrap().state, state);
        assert_eq!((restored.free, restored.escrow, restored.earned), totals);
        assert_eq!(restored.rows, d.rows);
        assert_eq!(restored.requests, d.requests);
        assert_eq!(restored.stats, d.stats);
        assert_eq!(restored.rights, d.rights);
        assert_eq!(restored.filtered, d.filtered);
        for id in [3, 4] {
            assert_eq!(
                decide(&restored, &new_command(p(3), id, CREATE, 3)).err(),
                Some(REPLAY)
            );
        }
    }
    let mut d = earlier_attempts();
    verify(&d, READY, (10, 3, 3));
    let mut returned = d.clone();
    commit(&mut returned, action(3, 5, RETURN, 3));
    verify(&returned, RETURNED, (13, 0, 3));
    next_creation(&mut d);
    verify(&d, HELD, (10, 3, 3));
    let mut retained = upgrade::migrate(project_v1(&d)).unwrap();
    commit(&mut retained, done(8, true, 0));
    commit(&mut d, done(8, true, 0));
    assert_eq!(retained.rows, d.rows);
    assert_eq!(retained.stats, d.stats);
    assert_eq!((retained.escrow, retained.earned), (0, 6));
    verify(&d, SPENT, (10, 0, 6));
}

#[test]
fn reverse_links_reject_missing_dispositions_even_when_cash_balances() {
    let d = earlier_attempts();
    for state in [HELD, SPENT, RETURNED] {
        let mut old = project_v1(&d);
        old.rows[2].state = state;
        if state == RETURNED {
            old.users[0].free += old.rows[2].req.amount;
        }
        assert!(
            matches!(
                upgrade::migrate(old),
                Err(cdk_rsx_store::Error::WrongContract)
            ),
            "orphan state {state}"
        );
    }
}

#[test]
fn reverse_links_reject_duplicate_matching_children_with_distinct_tickets() {
    for state in [HELD, SPENT, RETURNED] {
        let mut d = earlier_attempts();
        if state == RETURNED {
            commit(&mut d, action(3, 5, RETURN, 3));
        } else {
            next_creation(&mut d);
            if state == SPENT {
                commit(&mut d, done(8, true, 0));
            }
        }
        let mut old = project_v1(&d);
        assert_eq!(old.rows[2].state, state);
        let mut duplicate = old.rows[7];
        duplicate.ticket = 9;
        duplicate.req.id = 6;
        old.users[0].high = 6;
        if duplicate.req.kind == CREATE {
            // Both children have locally matching pool evidence. Only a
            // reverse check can tell that they claim the same issuance.
            let mut pool = old.pools[usize::from(duplicate.slot)];
            pool.creation = 9;
            pool.id = p(15);
            old.pools[2] = pool;
            duplicate.creation = 9;
            duplicate.pool = pool.id;
            duplicate.slot = 2;
        }
        old.rows[8] = duplicate;
        old.count = 9;
        assert!(
            matches!(
                upgrade::migrate(old),
                Err(cdk_rsx_store::Error::WrongContract)
            ),
            "duplicate state {state}"
        );
    }
}

#[test]
fn four_refused_terminal_withdrawals_retain_cash_and_history() {
    // Inherit one V1 tail refusal. Request numbers still have ample
    // headroom, so only the retry allowance can explain the final BUSY.
    let mut legacy = init();
    commit(&mut legacy, action(3, 1, PULL, 0));
    commit(&mut legacy, done(1, true, 0));
    for n in 2..=memory::v1::GENERAL as u64 {
        commit(&mut legacy, action(4, n - 1, PULL, 0));
        commit(&mut legacy, done(n, false, 0));
    }
    commit(&mut legacy, action(3, 2, WITHDRAW, 0));
    commit(&mut legacy, done(129, false, 0));
    let mut d = upgrade::migrate(project_v1(&legacy)).unwrap();
    assert_eq!(d.attempts(p(3)), 3);
    for id in 3..=5 {
        let command = new_command(p(3), id, WITHDRAW, 0);
        commit(&mut d, command);
        assert_eq!((d.free, d.transfers), (0, 1));
        commit(&mut d, done(127 + id, false, 0));
        assert_eq!((wallet(&d, 3), d.free, d.transfers), (8, 8, 0));
    }
    for id in 2..=5 {
        assert_eq!(
            decide(&d, &new_command(p(3), id, WITHDRAW, 0)).err(),
            Some(REPLAY)
        );
        assert_eq!(d.request(p(3), id).unwrap().state, REFUSED);
    }
    assert_eq!(
        decide(&d, &new_command(p(3), 6, WITHDRAW, 0)).err(),
        Some(BUSY)
    );
    assert_eq!((d.attempts(p(3)), d.receipts.len(), d.count), (0, 1, 132));
    assert_eq!((d.high(p(3)), d.free, d.transfers), (5, 8, 0));
    // Terminal eligibility also works far from the last u64 request number.
    let status = d.exit_status(p(3), u64::MAX - 1).unwrap();
    assert_eq!(
        (status.code, status.next_sequence, status.remaining),
        (0, 1, 0)
    );
}

#[path = "exit_tests.rs"]
mod exit_tests;

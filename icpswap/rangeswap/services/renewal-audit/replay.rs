// Included only inside the frozen auditor's temporary native test module.
const OLD_COUNT: u32 = 32784;
const PREFIX: u64 = 32842;

#[test]
fn renewal_history() {
    let dir = env::var_os("RANGESWAP_AUDIT_DIR").expect("private exchange");
    let bytes = fs::read(Path::new(&dir).join("records.bin")).unwrap();
    let mut input = bytes.as_slice();
    let source = Principal::from_slice(take(&mut input));
    let tip: [u8; 32] = take(&mut input).try_into().unwrap();
    let prior: [u8; 32] = take(&mut input).try_into().unwrap();
    let actor = Principal::from_slice(take(&mut input));
    let meta: crate::Metadata = block::decode(take(&mut input)).unwrap();
    assert!(meta.records > PREFIX && meta.records < 33000);
    assert_eq!(renewal::PHYSICAL_RECORDS, 4_524_288);
    assert_eq!(renewal::PHYSICAL_ROWS, 1_206_608);
    let mut d = Data::empty();
    let mut parent = None;
    let mut original_rows = Vec::new();
    let mut attempts = [0u64; 2];
    let mut checks = 0;
    for i in 0..meta.records {
        let frame = take(&mut input);
        let b: block::ReadBlock = block::decode(frame).unwrap();
        assert!(block::encode(&b).unwrap() == frame);
        let original = b.into_original().unwrap();
        let c = &original.header.context;
        assert_eq!(c.source, source);
        assert_eq!(c.index, i);
        assert_eq!(c.chain, PoolChain::ID);
        assert_eq!(c.genesis, [0x51; 32]);
        assert_eq!(c.contract, RecordContract::IDENTITY);
        assert_eq!(c.phash, parent);
        assert_eq!(c.blinding_epoch, 0);
        assert!(original.header.read_policy.is_empty() && original.payload.len() <= 2048);
        parent = Some(original.hash());
        let action: Action = block::decode(&original.payload).unwrap();
        let slot = d.count;
        if let Action::Renew {
            owner,
            terms,
            ledger,
            epoch,
            ..
        } = action
        {
            assert!(i >= PREFIX);
            assert_eq!(original.payload[0], 15);
            assert_eq!(owner, actor);
            let side = terms.input();
            assert_eq!(terms.route, 7);
            assert_eq!(terms.amount, 4000);
            assert_eq!(ledger, d.ledgers[side]);
            assert_eq!(epoch, d.epoch);
            assert_eq!(terms.id, attempts[side] + 1);
            let account = d.accounts[d.user(owner).unwrap()];
            assert_eq!(account.high, u64::MAX);
            assert_eq!(account.exits, [8, 8]);
            assert_eq!(account.available[side], 4000);
            assert_eq!(account.reserved, [0, 0]);
            assert!(d.find(owner, terms.id).is_some());
            assert!(
                d.find_renewal(owner, terms.zero_for_one, terms.id)
                    .is_none()
            );
            // These are detached actions. The genuine record must subsequently
            // apply after every check, with the original height and namespace.
            for change in 0..5 {
                let mut bad = action.clone();
                let Action::Renew {
                    owner,
                    terms,
                    ledger,
                    epoch,
                    ..
                } = &mut bad
                else {
                    unreachable!()
                };
                match change {
                    0 => terms.id += 1,
                    1 => terms.route = WITHDRAW,
                    2 => *ledger = d.ledgers[1 - side],
                    3 => *epoch += 1,
                    _ => *owner = d.portfolio.get(1).unwrap().owner,
                }
                assert_eq!(
                    reduce(&mut d, &block::encode(&bad).unwrap(), i),
                    Err("refused action")
                );
                assert_eq!(d.count, slot);
                assert_eq!(d.accounts[d.user(actor).unwrap()], account);
                checks += 1;
            }
            attempts[side] += 1;
        }
        reduce(&mut d, &original.payload, i).unwrap();
        if let Action::Renew { owner, terms, .. } = action {
            assert_eq!(d.count, slot + 1);
            assert_eq!(
                d.find_renewal(owner, terms.zero_for_one, terms.id),
                Some(slot)
            );
            assert_ne!(d.find(owner, terms.id), Some(slot));
            let account = d.accounts[d.user(owner).unwrap()];
            assert_eq!(account.high, u64::MAX);
            assert_eq!(account.available[terms.input()], 0);
            assert_eq!(account.reserved[terms.input()], 4000);
            assert_eq!(d.rows[&slot].legs[1].state, RESERVED);
            // An idempotent wallet retry never appends the same action again.
            assert_eq!(
                reduce(&mut d, &original.payload, i + 1),
                Err("refused action")
            );
            assert_eq!(d.count, slot + 1);
            assert_eq!(d.accounts[d.user(owner).unwrap()], account);
            checks += 1;
        }
        if i + 1 == PREFIX {
            assert_eq!(parent, Some(prior));
            assert_eq!((d.count, d.mode), (OLD_COUNT, 2));
            assert!(d.pending.is_empty());
            assert_eq!(d.receipts.len(), 2);
            let a = d.accounts[d.user(actor).unwrap()];
            assert_eq!(
                (a.high, a.available, a.reserved, a.exits),
                (u64::MAX, [4000, 4000], [0, 0], [8, 8])
            );
            assert_eq!(d.portfolio.owned_count(actor), 0);
            for offset in 0..16 {
                let row = d.rows[&d.find(actor, u64::MAX - 15 + offset).unwrap()];
                assert_eq!(row.terms.route, WITHDRAW);
                assert_eq!(row.terms.zero_for_one, offset < 8);
                assert!(row.settled());
                assert_eq!(row.legs[1].state, RELEASED);
            }
            original_rows.extend((0..d.count).map(|slot| d.rows[&slot]));
        }
    }
    assert_eq!(attempts, [10, 1]);
    assert_eq!(checks, 66);
    assert_eq!(parent, Some(tip));
    assert_eq!(d.count, OLD_COUNT + 11);
    assert_eq!(d.accounts.len(), 32);
    assert_eq!(d.ledgers, [meta.ledger0, meta.ledger1]);
    assert_eq!(d.fees, [meta.fee0, meta.fee1]);
    assert_eq!(d.mode, meta.mode);
    assert_eq!(d.market.tick, meta.tick);
    assert_eq!(d.market.sqrt.as_slice(), meta.sqrt);
    assert_eq!(d.market.growth0.as_slice(), meta.growth0);
    assert_eq!(d.market.growth1.as_slice(), meta.growth1);
    assert_eq!(d.inventory, [meta.inventory0, meta.inventory1]);
    assert_eq!(d.inventory, [96000, 96000]);
    assert!(d.pending.is_empty());
    assert_eq!(original_rows.len(), OLD_COUNT as usize);
    // The highest two keys count shared quota and all renewals. No row
    // selector can alias either counter, even with an ordinary ID of MAX.
    assert_eq!(d.requests.get(&u128::MAX), Some(&2));
    assert_eq!(d.requests.get(&(u128::MAX - 1)), Some(&11));
    assert_eq!(d.requests.len(), d.count as usize + 2);
    let mut receipts = 0;
    let mut releases = 0;
    for slot in 0..d.count {
        let row = d.rows[&slot];
        assert!(row.settled());
        let owner = d.accounts[usize::from(row.user)].owner;
        if slot < OLD_COUNT {
            assert!(row == original_rows[slot as usize]);
            assert_ne!(row.terms.route, 7);
            assert_eq!(d.find(owner, row.terms.id), Some(slot));
        } else {
            assert_eq!(owner, actor);
            assert_eq!(row.terms.route, 7);
            assert_eq!(
                d.find_renewal(owner, row.terms.zero_for_one, row.terms.id),
                Some(slot)
            );
            assert_eq!(row.asset(1), row.terms.input());
            if row.legs[1].state == RELEASED {
                releases += 1;
            } else {
                assert_eq!(row.legs[1].state, PAID);
                assert_eq!(row.legs[1].block, 2);
            }
        }
        for (i, p) in row.legs.iter().enumerate() {
            if p.state == PAID {
                assert_eq!(
                    d.receipts.get(&index::key(row.asset(i) as u16, p.block)),
                    Some(&slot)
                );
                receipts += 1;
            }
        }
    }
    assert_eq!(releases, 9);
    assert_eq!(receipts, 4);
    assert_eq!(d.receipts.len(), receipts);
    assert_eq!(d.portfolio.live_count(), 32);
    let mut seen = std::collections::BTreeSet::new();
    for i in 0..32 {
        let owner = Principal::from_slice(take(&mut input));
        assert_eq!(owner == actor, i == 0);
        let balance: crate::Balance = block::decode(take(&mut input)).unwrap();
        let a = d.accounts[d.user(owner).unwrap()];
        assert_eq!(a.owner, owner);
        assert_eq!(a.high, balance.high);
        assert_eq!(a.high == u64::MAX, i == 0);
        assert_eq!(a.available, [balance.available0, balance.available1]);
        assert_eq!(a.reserved, [balance.reserved0, balance.reserved1]);
        assert_eq!(a.pending_funding, 0);
        assert_eq!(a.exits, if i == 0 { [8, 8] } else { [0, 0] });
        let mut after = 0;
        while after < a.high {
            let frame = take(&mut input);
            let s: crate::Status = block::decode(frame).unwrap();
            assert!(s.id > after && s.id <= a.high && s.route != 7 && s.settled);
            let slot = d.find(owner, s.id).unwrap();
            assert!(slot < OLD_COUNT && seen.insert(slot));
            assert!(block::encode(&crate::status(d.rows[&slot])).unwrap() == frame);
            after = s.id;
        }
        let count = match i {
            0 => 0,
            1 => 2,
            _ => 1,
        };
        assert_eq!(d.portfolio.owned_count(owner), count);
        let positions = d.portfolio.page(Some(owner), 0, 32);
        assert_eq!(positions.len(), count);
        for p in positions {
            let v: crate::liquidity::PositionDetail = block::decode(take(&mut input)).unwrap();
            assert_eq!(p.id, v.id);
            assert_eq!(p.owner, owner);
            assert_eq!(v.owner, owner);
            assert_eq!(p.approved, v.approved);
            assert_eq!(p.approval_version, v.approval_version);
            assert_eq!((p.lower, p.upper), (v.lower, v.upper));
            assert_eq!(crate::liquidity::limbs(p.liquidity), v.liquidity);
            let view = d.portfolio.preview(&d.market, p.id).unwrap();
            assert_eq!(view.principal, [v.principal0, v.principal1]);
            assert_eq!(view.income, [v.income0, v.income1]);
            assert_eq!(
                (p.order, p.state, p.limit, p.upper_order, p.placed),
                (v.order, v.state, v.limit, v.upper_order, v.placed)
            );
        }
    }
    assert_eq!(seen.len(), OLD_COUNT as usize);
    for (side, count) in attempts.into_iter().enumerate() {
        for id in 1..=count {
            let frame = take(&mut input);
            let slot = d.find_renewal(actor, side == 0, id).unwrap();
            assert!(slot >= OLD_COUNT && seen.insert(slot));
            assert!(block::encode(&crate::status(d.rows[&slot])).unwrap() == frame);
        }
        assert!(d.find_renewal(actor, side == 0, count + 1).is_none());
    }
    assert!(input.is_empty());
    assert_eq!(seen.len(), d.count as usize);
    eprintln!(
        "Replayed {} certified records, 32784 unchanged ordinary and 11 renewal requests, 32 owners, 32 positions, 4 paid receipts, 9 released renewals, 66 rejected changes or duplicates",
        meta.records
    );
}

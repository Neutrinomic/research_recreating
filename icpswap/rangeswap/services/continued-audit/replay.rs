// Included in the temporary copy of src/audit.rs inside its existing test module.
#[test]
fn continued_history() {
    let dir = env::var_os("RANGESWAP_AUDIT_DIR").expect("private exchange");
    let bytes = fs::read(Path::new(&dir).join("records.bin")).unwrap();
    let mut input = bytes.as_slice();
    let source = Principal::from_slice(take(&mut input));
    let tip: [u8; 32] = take(&mut input).try_into().unwrap();
    let prefix: [u8; 32] = take(&mut input).try_into().unwrap();
    let meta: crate::Metadata = block::decode(take(&mut input)).unwrap();
    assert_eq!(meta.records, 32818);
    let mut observations = Vec::new();
    for i in 0..32 {
        let owner = Principal::from_slice(take(&mut input));
        let balance: crate::Balance = block::decode(take(&mut input)).unwrap();
        let pos: crate::liquidity::PositionDetail = block::decode(take(&mut input)).unwrap();
        let statuses = (0..if i == 0 { 14 } else { 1 })
            .map(|_| take(&mut input))
            .collect::<Vec<_>>();
        observations.push((owner, balance, pos, statuses));
    }
    let mut d = Data::empty();
    let mut parent = None;
    let mut controls = 0;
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
        let mut candidate: Action = block::decode(&original.payload).unwrap();
        if let Action::Continued { records, .. } = &mut candidate {
            assert_eq!(*records, i);
            assert_eq!(d.count, 32768 + controls);
            // Deliberately change only the height in a detached action. Test the
            // reducer's refusal independently of the already verified commitment.
            *records = i + 1;
            assert_eq!(
                reduce(&mut d, &block::encode(&candidate).unwrap(), i),
                Err("continued height")
            );
            assert_eq!(d.count, 32768 + controls);
            controls += 1;
        }
        reduce(&mut d, &original.payload, i).unwrap();
        if i == 32775 {
            assert_eq!(parent, Some(prefix));
            assert_eq!(d.count, 32768);
            assert_eq!(d.mode, 2);
        }
    }
    assert!(input.is_empty());
    assert_eq!(parent, Some(tip));
    assert_eq!(controls, 12);
    assert_eq!(d.count, 32780);
    assert_eq!(d.accounts.len(), 32);
    assert_eq!(d.ledgers, [meta.ledger0, meta.ledger1]);
    assert_eq!(d.fees, [meta.fee0, meta.fee1]);
    assert_eq!(d.mode, meta.mode);
    assert_eq!(d.market.tick, meta.tick);
    assert_eq!(d.inventory, [meta.inventory0, meta.inventory1]);
    assert_eq!(d.market.sqrt.as_slice(), meta.sqrt);
    assert_eq!(d.market.growth0.as_slice(), meta.growth0);
    assert_eq!(d.market.growth1.as_slice(), meta.growth1);
    let mut receipts = 0;
    for slot in 0..d.count {
        let r = d.rows[&slot];
        assert!(r.settled());
        let owner = d.accounts[usize::from(r.user)].owner;
        assert_eq!(d.find(owner, r.terms.id), Some(slot));
        for (i, p) in r.legs.iter().enumerate() {
            if p.state == PAID {
                assert_eq!(
                    d.receipts.get(&index::key(r.asset(i) as u16, p.block)),
                    Some(&slot)
                );
                receipts += 1;
            }
        }
    }
    assert_eq!(receipts, 12);
    assert_eq!(d.receipts.len(), receipts);
    assert_eq!(d.pending.len(), 0);
    assert!(d.portfolio.page(None, 32, 1).is_empty());
    let mut checked = 0;
    for (i, (owner, b, v, rows)) in observations.into_iter().enumerate() {
        let account = d.accounts[d.user(owner).unwrap()];
        assert_eq!(account.owner, owner);
        assert_eq!(account.high, b.high);
        assert_eq!(account.available, [b.available0, b.available1]);
        assert_eq!(account.reserved, [b.reserved0, b.reserved1]);
        assert_eq!(account.pending_funding, 0);
        assert_eq!(account.exits, [0, 0]);
        assert_eq!(v.id, i as u64 + 1);
        let p = d.portfolio.get(v.id).unwrap();
        assert_eq!(p.owner, owner);
        assert_eq!(p.owner, v.owner);
        assert_eq!(p.approved, v.approved);
        assert_eq!(p.approval_version, v.approval_version);
        assert_eq!((p.lower, p.upper), (v.lower, v.upper));
        assert_eq!(crate::liquidity::limbs(p.liquidity), v.liquidity);
        let view = d.portfolio.preview(&d.market, v.id).unwrap();
        assert_eq!(view.principal, [v.principal0, v.principal1]);
        assert_eq!(view.income, [v.income0, v.income1]);
        assert_eq!(
            (p.order, p.state, p.limit, p.upper_order, p.placed),
            (v.order, v.state, v.limit, v.upper_order, v.placed)
        );
        let mut last = 0;
        for frame in rows {
            let status: crate::Status = block::decode(frame).unwrap();
            assert!(status.id > last && status.settled);
            last = status.id;
            let row = d.rows[&d.find(owner, last).unwrap()];
            assert!(row.settled());
            assert!(block::encode(&crate::status(row)).unwrap() == frame);
            checked += 1;
        }
        assert_eq!(last, account.high);
    }
    assert_eq!(checked, 45);
    eprintln!(
        "Replayed 32818 records, 32780 settled requests, 32 owners, 32 positions, 45 observed operations, 12 receipts, 12 rejected height substitutions"
    );
}

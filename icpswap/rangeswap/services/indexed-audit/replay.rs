// Included in the temporary copy of src/audit.rs inside its existing test module.
#[test]
fn indexed_history() {
    let dir = env::var_os("RANGESWAP_AUDIT_DIR").expect("private exchange");
    let bytes = fs::read(Path::new(&dir).join("records.bin")).unwrap();
    let mut input = bytes.as_slice();
    let source = Principal::from_slice(take(&mut input));
    let tip: [u8; 32] = take(&mut input).try_into().unwrap();
    let prefix: [u8; 32] = take(&mut input).try_into().unwrap();
    let middle: [u8; 32] = take(&mut input).try_into().unwrap();
    let mut d = Data::empty();
    let mut parent = None;
    let (mut continued, mut expanded, mut downgrades) = (0, 0, 0);
    for i in 0..32858 {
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
        let tag = original.payload[0];
        let before = d.count;
        let height = match &mut candidate {
            Action::Continued { records, .. } => {
                assert_eq!(tag, 13);
                assert!(!d.expanded && i < 32819);
                assert_eq!(before, 32768 + continued);
                continued += 1;
                Some(records)
            }
            Action::Expanded { records, .. } => {
                assert_eq!(tag, 14);
                assert!(i >= 32819);
                assert_eq!(before, 32780 + expanded);
                if d.expanded {
                    // Same fields, different historical policy. Decode a real
                    // legacy variant with the correct height before testing it.
                    let mut downgraded = original.payload.clone();
                    downgraded[0] = 13;
                    assert!(matches!(block::decode::<Action>(&downgraded).unwrap(),
                                     Action::Continued {records,..} if records == i));
                    assert_eq!(reduce(&mut d, &downgraded, i), Err("refused action"));
                    downgrades += 1;
                }
                expanded += 1;
                Some(records)
            }
            _ => None,
        };
        if let Some(records) = height {
            assert_eq!(*records, i);
            *records = i + 1;
            assert_eq!(
                reduce(&mut d, &block::encode(&candidate).unwrap(), i),
                Err("continued height")
            );
            assert_eq!(d.count, before);
        }
        reduce(&mut d, &original.payload, i).unwrap();
        match i {
            32775 => {
                assert_eq!(parent, Some(prefix));
                assert_eq!((d.count, d.mode, d.expanded), (32768, 2, false));
            }
            32818 => {
                assert_eq!(parent, Some(middle));
                assert_eq!((d.count, d.mode, d.expanded), (32780, 2, false));
                projection(&d, &mut input, false);
            }
            _ => {}
        }
    }
    assert_eq!(parent, Some(tip));
    assert_eq!((continued, expanded, downgrades), (12, 35, 34));
    assert_eq!((d.count, d.mode, d.expanded), (32815, 0, true));
    projection(&d, &mut input, true);
    assert!(input.is_empty());
    eprintln!(
        "Replayed 32858 records, 32815 settled requests, 32 owners, 65 positions, 34 ranges, 68 ticks, 13 receipts, 12 Continued and 35 Expanded height refusals, 34 downgrade refusals"
    );
}

fn projection(d: &Data, input: &mut &[u8], expanded: bool) {
    use crate::liquidity::limbs;
    let meta: crate::Metadata = block::decode(take(input)).unwrap();
    assert_eq!(meta.records, if expanded { 32858 } else { 32819 });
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
    assert_eq!(receipts, if expanded { 13 } else { 12 });
    assert_eq!(d.receipts.len(), receipts);
    assert_eq!(d.pending.len(), 0);
    let live = if expanded { 65 } else { 32 };
    assert_eq!(d.portfolio.live_count(), live);
    assert!(d.portfolio.page(None, live as u64, 1).is_empty());
    let mut checked = 0;
    for i in 0..32 {
        let owner = Principal::from_slice(take(input));
        let b: crate::Balance = block::decode(take(input)).unwrap();
        let account = d.accounts[d.user(owner).unwrap()];
        assert_eq!(account.owner, owner);
        assert_eq!(account.high, b.high);
        assert_eq!(account.available, [b.available0, b.available1]);
        assert_eq!(account.reserved, [b.reserved0, b.reserved1]);
        assert_eq!(account.pending_funding, 0);
        assert_eq!(account.exits, [0, 0]);
        let mut last = 0;
        let observations = if i != 0 {
            1
        } else if expanded {
            49
        } else {
            14
        };
        for _ in 0..observations {
            let frame = take(input);
            let status: crate::Status = block::decode(frame).unwrap();
            assert!(status.id > last && status.settled);
            last = status.id;
            let row = d.rows[&d.find(owner, last).unwrap()];
            assert!(row.settled());
            assert!(block::encode(&crate::status(row)).unwrap() == frame);
            checked += 1;
        }
        assert_eq!(last, account.high);
        let owned = if expanded && i == 0 { 34 } else { 1 };
        assert_eq!(d.portfolio.owned_count(owner), owned);
        let mut after = 0;
        for j in 0..owned {
            let v: crate::liquidity::PositionDetail = block::decode(take(input)).unwrap();
            assert_eq!(v.id, if j == 0 { i + 1 } else { 32 + j as u64 });
            let page = d.portfolio.page(Some(owner), after, 1);
            assert_eq!(page.len(), 1);
            assert_eq!(page[0].id, v.id);
            after = v.id;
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
        }
        assert!(d.portfolio.page(Some(owner), after, 1).is_empty());
    }
    assert_eq!(checked, if expanded { 80 } else { 45 });
    let mut ranges = 0;
    for (lo, hi, liquidity, [a, b], unallocated) in d.portfolio.range_snapshots(None, None) {
        let r: projections::RangePosition = block::decode(take(input)).unwrap();
        assert_eq!((r.lower, r.upper), (lo, hi));
        assert_eq!(r.liquidity, limbs(liquidity));
        assert_eq!(r.last0, a.as_slice());
        assert_eq!(r.last1, b.as_slice());
        assert_eq!([r.unallocated0, r.unallocated1], unallocated);
        ranges += 1;
    }
    assert_eq!(ranges, if expanded { 34 } else { 1 });
    let mut ticks = 0;
    for t in d.market.page(-887273) {
        let v: projections::PricedTick = block::decode(take(input)).unwrap();
        assert_eq!(v.id, t.id);
        assert_eq!(v.gross, limbs(t.gross));
        assert_eq!(v.negative, t.net < 0);
        assert_eq!(v.net, limbs(t.net.unsigned_abs()));
        assert_eq!(v.outside0, t.outside[0].as_slice());
        assert_eq!(v.outside1, t.outside[1].as_slice());
        let sqrt = amm::price_at(t.id).unwrap();
        assert_eq!(v.sqrt, sqrt.as_slice());
        let n = sqrt
            .into_iter()
            .rev()
            .fold(num_bigint::BigUint::default(), |x, w| (x << 64usize) + w);
        assert_eq!(v.price_x192, (&n * &n).to_u64_digits());
        ticks += 1;
    }
    assert_eq!(ticks, d.market.len());
    assert_eq!(ticks, if expanded { 68 } else { 2 });
    let mut words = 0;
    for (word, bits) in d.market.words() {
        let v: projections::TickWord = block::decode(take(input)).unwrap();
        assert_eq!(v.word, word);
        assert_eq!(v.bits, bits.as_slice());
        words += 1;
    }
    assert_eq!(words, 2);
}

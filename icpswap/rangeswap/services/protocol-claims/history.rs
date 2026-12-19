// Included only inside the private scratch copy of book::audit::tests.
// The original reduce() checks canonical bytes, height-bearing actions and
// admission before applying them. It has no ledger, timer or IC effects.
fn word(input: &mut &[u8]) -> u64 {
    u64::from_le_bytes(take(input).try_into().unwrap())
}

#[test]
#[ignore = "requires a certified local capture from history.mjs"]
fn claim_history() {
    let bytes = fs::read(env::var_os("CLAIM_HISTORY").unwrap()).unwrap();
    let mut input = &bytes[..];
    assert_eq!(take(&mut input), b"local-claims-v1");
    let source = Principal::from_slice(take(&mut input));
    assert_eq!(take(&mut input).len(), 32); // module checked by the harness
    let tip: [u8; 32] = take(&mut input).try_into().unwrap();
    take(&mut input); // root and certificate verified by the offline JS reader
    take(&mut input);
    assert!(word(&mut input) > 0);
    let raw = take(&mut input);
    let m: crate::Metadata = block::decode(raw).unwrap();
    assert!(block::encode(&m).unwrap() == raw);
    assert!((1..=262_144).contains(&m.records));
    let count = word(&mut input);
    assert!(count <= m.records);
    let mut expected = &input[..];
    for _ in 0..count * 10 {
        take(&mut input);
    }
    let mut d = Data::empty();
    let mut parent = None;
    let mut seen = 0u32;
    let mut rows = Vec::new();
    for start in (0..m.records).step_by(8) {
        let frame = take(&mut input);
        let page: std::result::Result<super::GetBlocksResult, super::HistoryError> =
            block::decode(frame).unwrap();
        assert!(block::encode(&page).unwrap() == frame, "noncanonical page");
        let page = page.ok().expect("unavailable history page");
        assert_eq!(page.chain, PoolChain::ID);
        assert_eq!(page.log_length, m.records);
        assert_eq!(page.blocks.len() as u64, (m.records - start).min(8));
        for (offset, record) in page.blocks.into_iter().enumerate() {
            let i = start + offset as u64;
            assert_eq!(record.id, i);
            let original = record.block.into_original().expect("verified original");
            let c = &original.header.context;
            assert_eq!(c.source, source);
            assert_eq!(c.index, i);
            assert_eq!(c.chain, PoolChain::ID);
            assert_eq!(c.genesis, [0x51; 32]);
            assert_eq!(c.contract, RecordContract::IDENTITY);
            assert_eq!(c.phash, parent);
            assert_eq!(c.blinding_epoch, 0);
            assert!(original.header.read_policy.is_empty());
            assert!((1..=2048).contains(&original.payload.len()));
            let hash = original.hash();
            parent = Some(hash);
            let action: Action = block::decode(&original.payload).unwrap();
            if let Action::Collect { receiver, now } = action {
                assert!(u64::from(seen) < count, "unobserved collection");
                assert_eq!(word(&mut expected), i, "collection height");
                assert!(take(&mut expected) == hash, "collection hash");
                assert_eq!(Principal::from_slice(take(&mut expected)), receiver);
                assert_eq!(receiver, d.policy.receiver);
                assert_eq!(word(&mut expected), now, "collection time");
                assert_eq!(c.committed_at_ns, now);
                let pair = |p: &mut &[u8]| [word(p), word(p)];
                let amount = pair(&mut expected);
                let credit = pair(&mut expected);
                let inventory = pair(&mut expected);
                assert_ne!(amount, [0; 2]);
                assert_eq!(amount, d.portfolio.protocol, "realized fees");
                assert_eq!(credit, d.planned_user(receiver).unwrap().1.available);
                assert_eq!(inventory, d.inventory);
                reduce(&mut d, &original.payload, i).expect("refused collection");
                assert_eq!(d.portfolio.protocol, [0; 2]);
                assert_eq!(d.policy.last_collection, now);
                let account = d.accounts[d.user(receiver).unwrap()];
                for t in 0..2 {
                    assert_eq!(credit[t].checked_add(amount[t]), Some(account.available[t]));
                    assert_eq!(inventory[t].checked_sub(amount[t]), Some(d.inventory[t]));
                }
                seen += 1;
                rows.push((seen, now, amount));
            } else {
                reduce(&mut d, &original.payload, i).expect("refused historical action");
            }
            assert_eq!(d.claims.len(), seen as usize, "extra or missing claim");
        }
    }
    assert!(input.is_empty());
    assert_eq!(parent, Some(tip));
    assert_eq!(u64::from(seen), count);
    // This is a fresh reduction from genesis, not a reconstruction that
    // assumes the upgraded canister already indexed pre-KEEP records.
    assert_eq!((d.unindexed_records, d.prior_last_ns), (0, 0));
    for (key, timestamp, amount) in rows {
        let row = d.claims[&key];
        assert_eq!(row.timestamp_ns, timestamp);
        assert_eq!([row.amount0, row.amount1], amount);
        // Emit only the public fields. The parent discards all output if
        // any check fails, including the final market comparison.
        eprintln!("PUBLIC_CLAIM {key} {timestamp} {} {}", amount[0], amount[1]);
    }
    assert_eq!(d.ledgers, [m.ledger0, m.ledger1]);
    assert_eq!(d.fees, [m.fee0, m.fee1]);
    assert_eq!(d.inventory, [m.inventory0, m.inventory1]);
    assert_eq!(d.mode, m.mode);
    assert_eq!(d.market.tick, m.tick);
    assert_eq!(d.market.sqrt.as_slice(), m.sqrt);
    assert_eq!(d.market.growth0.as_slice(), m.growth0);
    assert_eq!(d.market.growth1.as_slice(), m.growth1);
    eprintln!(
        "Verified {} canonical records, {count} protocol claims",
        m.records
    );
}

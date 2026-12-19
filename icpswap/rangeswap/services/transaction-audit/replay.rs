// Test-only extension to the frozen book::audit::tests module.
use crate::book::transactions::{Checkpoint, Page, Queue, State, Transaction};

struct Observation {
    owner: Principal,
    market: Vec<u8>,
    prior: Option<crate::liquidity::PositionDetail>,
    position: Option<crate::liquidity::PositionDetail>,
}

fn position_observation(input: &mut &[u8]) -> Option<crate::liquidity::PositionDetail> {
    let frame = take(input);
    (frame != [0]).then(|| block::decode(frame).unwrap())
}

fn number(input: &mut &[u8]) -> u32 {
    u32::from_le_bytes(take(input).try_into().unwrap())
}

fn check_views(input: &mut &[u8], book: &Data, height: u64) {
    let meta: crate::Metadata = block::decode(take(input)).unwrap();
    assert_eq!(meta.records, height);
    assert_eq!(book.ledgers, [meta.ledger0, meta.ledger1]);
    assert_eq!(book.fees, [meta.fee0, meta.fee1]);
    assert_eq!(book.inventory, [meta.inventory0, meta.inventory1]);
    assert_eq!(book.market.sqrt.as_slice(), meta.sqrt);
    assert_eq!(book.market.tick, meta.tick);
    assert_eq!(book.market.growth0.as_slice(), meta.growth0);
    assert_eq!(book.market.growth1.as_slice(), meta.growth1);
    assert_eq!(book.mode, meta.mode);
    for slot in 0..book.count {
        let row = book.rows[&slot];
        assert!(
            block::encode(&crate::status(row)).unwrap() == take(input),
            "owner status differs at slot {slot}"
        );
    }
    let mut seen = std::collections::BTreeSet::new();
    assert_eq!(book.accounts.len(), 4);
    for _ in 0..book.accounts.len() {
        let owner = Principal::from_slice(take(input));
        assert!(seen.insert(owner));
        let b: crate::Balance = block::decode(take(input)).unwrap();
        let a = book.accounts[book.user(owner).unwrap()];
        assert_eq!(a.owner, owner);
        assert_eq!(a.high, b.high);
        assert_eq!(a.available, [b.available0, b.available1]);
        assert_eq!(a.reserved, [b.reserved0, b.reserved1]);
        assert_eq!(a.pending_funding, 0);
    }
}

fn check_pages(
    input: &mut &[u8],
    book: &Data,
    source: Principal,
    old: u32,
    rows: &[Transaction],
    ack: u32,
) -> usize {
    let total = rows.len() as u32;
    let state = || State {
        pool: source,
        creation: book.policy.activation.creation,
        ledger0: book.ledgers[0],
        ledger1: book.ledgers[1],
        legacy_end: old,
        legacy_total: old.saturating_sub(1),
        scanned: old,
        visible: total,
        completed: total,
        pending: total - ack,
        acknowledged: ack,
        paused: false,
    };
    let mut count = 0;
    let mut compare = |items: Vec<Transaction>| {
        let wire = take(input);
        let mut expected = Page {
            state: state(),
            rows: items,
        };
        // Compare the entire original server reply, including the state,
        // index order, optional fields and empty extension framing.
        assert!(
            block::encode(&expected).unwrap() == wire,
            "private Wire reply differs at page {}",
            count
        );
        if let Some(first) = expected.rows.first_mut() {
            first.record.fee += 1;
            assert!(block::encode(&expected).unwrap() != wire);
        }
        count += 1;
    };
    for items in rows.chunks(3) {
        compare(items.to_vec());
    }
    compare(Vec::new());
    compare(
        rows.iter()
            .filter(|r| ack == 0 || !matches!(r.sequence, 1 | 3))
            .take(3)
            .cloned()
            .collect(),
    );
    count
}

#[test]
fn transaction_history() {
    let kind = env::var("AUDIT_CASE").unwrap();
    let retained = kind == "keep";
    assert!(retained || kind == "fresh");
    let dir = env::var_os("RANGESWAP_AUDIT_DIR").expect("private exchange");
    let bytes = fs::read(Path::new(&dir).join(format!("{kind}.bin"))).unwrap();
    let mut input = bytes.as_slice();
    let source = Principal::from_slice(take(&mut input));
    let tip: [u8; 32] = take(&mut input).try_into().unwrap();
    let old_tip: [u8; 32] = take(&mut input).try_into().unwrap();
    let checkpoint_frame = take(&mut input);
    let checkpoint: Checkpoint = block::decode(checkpoint_frame).unwrap();
    let meta: crate::Metadata = block::decode(take(&mut input)).unwrap();
    let total = number(&mut input);
    assert_eq!(total, if retained { 31 } else { 29 });
    let cut = checkpoint.height;
    assert_eq!(cut, if retained { 104 } else { 0 });
    assert!(checkpoint.hash == old_tip.as_slice(), "wrong cutoff digest");
    assert_eq!(old_tip == [0; 32], !retained);
    assert!(meta.records > cut && meta.records <= 65536);
    let mut book = Data::empty();
    let mut uninterrupted = Data::empty();
    let mut observed_decisions = std::collections::BTreeMap::new();
    let mut settled = std::collections::BTreeMap::new();
    let mut chronology = Vec::new();
    let mut order = Vec::new();
    let mut parent = None;
    let mut old_count = 0;
    let mut events = input;
    for _ in 0..meta.records {
        take(&mut input);
    }
    let end_of_events = input;
    for i in 0..meta.records {
        let frame = take(&mut events);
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
        let prior = book.count;
        reduce(&mut book, &original.payload, i).unwrap();
        reduce(&mut uninterrupted, &original.payload, i).unwrap();
        assert!(book.count == prior || book.count == prior + 1);
        assert_eq!(book.count, uninterrupted.count);
        assert!(book.count <= total);
        // Observe first decisions and transitions directly on all physical
        // slots after each event, independent of the queue's secondary index.
        for slot in 0..book.count {
            let row = book.rows[&slot];
            assert!(row == uninterrupted.rows[&slot]);
            if row.decision > PENDING {
                observed_decisions.entry(slot).or_insert((
                    i,
                    book.market.tick,
                    book.market.sqrt,
                    book.market.active,
                    book.market.fee_ppm,
                    book.market.spacing,
                ));
            }
            if let Some(known) = settled.get(&slot) {
                assert!(row == *known, "settled operation changed");
            } else if row.settled() {
                settled.insert(slot, row);
                chronology.push(slot + 1);
                if i >= cut {
                    order.push(slot + 1);
                }
            }
        }
        if i + 1 == cut {
            assert_eq!(parent, Some(old_tip));
            check_views(&mut input, &book, cut);
            old_count = book.count;
            let already = book.count - book.pending.len() as u32;
            assert_eq!((old_count, already), (30, 29));
            assert_eq!(settled.len(), already as usize);
            order.extend(settled.keys().map(|slot| slot + 1));
            assert_ne!(order, chronology);
            // KEEP starts with no decision snapshots and the precise old
            // commitment. The continuous replay above retains the originals.
            book.transactions = Queue::new(old_count, already);
            book.transactions_height = i + 1;
            book.transactions_hash = parent.unwrap();
            // The installed run indexed two legacy slots before the late
            // settlement. Delay every scan here to exercise schedule independence.
            assert!(book.export_record(1).is_none());
        }
    }
    assert_eq!(events.len(), end_of_events.len());
    assert!(parent == Some(tip), "wrong final digest");
    assert_eq!(book.transactions_height, cut);
    assert_eq!(book.transactions_hash, old_tip);
    assert!(
        block::encode(&Checkpoint {
            height: cut,
            hash: old_tip.to_vec()
        })
        .unwrap()
            == checkpoint_frame
    );
    assert_eq!(book.count, total);
    assert_eq!(book.rows.len(), total as usize);
    assert_eq!(observed_decisions.len(), total as usize);
    assert_eq!(settled.len(), total as usize);
    assert_eq!(chronology.len(), total as usize);
    assert_eq!(order.len(), total as usize);
    assert!(book.pending.is_empty());
    assert_eq!(book.policy.activation.creation, 1);
    check_views(&mut input, &book, meta.records);
    let mut observations = Vec::new();
    for _ in 0..total {
        observations.push(Observation {
            owner: Principal::from_slice(take(&mut input)),
            market: take(&mut input).to_vec(),
            prior: position_observation(&mut input),
            position: position_observation(&mut input),
        });
    }
    for &id in &chronology {
        assert!(number(&mut input) == id, "wrong settlement order");
    }
    if retained {
        assert_eq!(&order[29..], &[31, 30]);
        assert_ne!(observed_decisions[&29].2, book.market.sqrt);
    }
    for _ in 0..old_count {
        book.index_transactions(1);
    }
    let mut committed = std::collections::BTreeMap::new();
    for (i, &id) in chronology.iter().enumerate() {
        let entry = uninterrupted.export_record(i as u32 + 1).unwrap();
        assert_eq!(entry.transaction, id);
        assert!(committed.insert(id, entry.record).is_none());
    }
    let mut rows = Vec::new();
    let (mut restored, mut positions, mut old_positions, mut receipts) = (0, 0, 0, 0);
    let mut lp_ops = std::collections::BTreeSet::new();
    for (i, &id) in order.iter().enumerate() {
        let sequence = i as u32 + 1;
        let entry = book.export_record(sequence).unwrap();
        assert_eq!((entry.sequence, entry.transaction), (sequence, id));
        let slot = id - 1;
        let row = book.rows[&slot];
        let o = &observations[slot as usize];
        assert_eq!(book.find(o.owner, row.terms.id), Some(slot));
        assert_eq!(book.accounts[usize::from(row.user)].owner, o.owner);
        let all = committed.remove(&id).unwrap();
        let (height, tick, sqrt, active, tier, spacing) = observed_decisions[&slot];
        let market = all.market.as_ref().unwrap();
        assert!(
            block::encode(market).unwrap() == o.market,
            "market differs at original decision {}",
            id
        );
        assert_eq!(market.tick, tick);
        assert_eq!(market.sqrt, sqrt.as_slice());
        assert_eq!(market.active, crate::liquidity::limbs(active));
        assert_eq!((market.tier, market.spacing), (tier, spacing));
        // Restore only the two explicitly missing fields in a detached copy.
        // Every other field must already agree with the uninterrupted replay.
        let mut supplemented = entry.record.clone();
        if height < cut {
            assert!(supplemented.market.is_none());
            supplemented.market = all.market.clone();
            restored += 1;
        }
        if row.terms.route == LIQUIDITY {
            positions += 1;
            let lp = all.liquidity.as_ref().unwrap();
            lp_ops.insert(lp.op);
            let fact = lp.commit.as_ref().unwrap();
            let chosen = o.position.as_ref().or(o.prior.as_ref()).unwrap();
            assert_eq!(fact.owner, o.prior.as_ref().unwrap_or(chosen).owner);
            assert_eq!((fact.lower, fact.upper), (chosen.lower, chosen.upper));
            assert_eq!(
                fact.before,
                o.prior
                    .as_ref()
                    .map_or_else(|| vec![0, 0], |p| p.liquidity.clone())
            );
            assert_eq!(
                fact.after,
                o.position
                    .as_ref()
                    .map_or_else(|| vec![0, 0], |p| p.liquidity.clone())
            );
            assert_eq!(fact.approval_version, chosen.approval_version);
            assert_eq!(
                (fact.limit, fact.upper_order, fact.placed),
                (chosen.limit, chosen.upper_order, chosen.placed)
            );
            if height < cut {
                let old = supplemented.liquidity.as_mut().unwrap();
                assert!(old.commit.is_none());
                old.commit = lp.commit.clone();
                old_positions += 1;
            }
        } else {
            assert!(all.liquidity.is_none());
        }
        assert!(
            supplemented == all,
            "legacy base or fresh snapshot mismatch"
        );
        for (leg, p) in row.legs.iter().enumerate() {
            if p.state == PAID {
                assert_eq!(
                    book.receipts
                        .get(&index::key(row.asset(leg) as u16, p.block)),
                    Some(&slot)
                );
                receipts += 1;
            }
        }
        rows.push(entry);
    }
    assert_eq!(restored, old_count);
    assert_eq!(old_positions, if retained { positions } else { 0 });
    assert!(committed.is_empty());
    assert_eq!(lp_ops, (1u8..=9).collect());
    assert_eq!(receipts, book.receipts.len());
    assert!(book.receipts.contains_key(&index::key(0, 0)));
    assert!(book.export_record(0).is_none() && book.export_record(total + 1).is_none());
    let pages = check_pages(&mut input, &book, source, old_count, &rows, 0)
        + check_pages(&mut input, &book, source, old_count, &rows, 2);
    assert!(input.is_empty());
    eprintln!(
        "Matched {kind} {} records, {cut} cutoff, {total} statuses, {pages} private pages, {receipts} receipts, {positions} LP commits, {restored} recovered markets, {old_positions} recovered LP commits",
        meta.records
    );
}

use super::*;
use crate::book::{Request, apply, decide};
use block::{Block, RECORD_FORMAT, ReadDecision, RecordContext, RecordHeader};

fn id(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

#[test]
fn suffix_boundaries_use_the_full_journal_width() {
    let source = id(3);
    let tip = Some([4; 32]);
    assert_eq!(window(source, 0, None, None, None, 8), Ok((0, 0, 0)));
    assert_eq!(window(source, 5001, tip, None, None, 8), Ok((5000, 0, 8)));
    assert_eq!(window(source, 7, tip, Some(0), None, 8), Ok((0, 0, 0)));
    assert_eq!(
        window(source, 7, tip, Some(131073), None, 1),
        Err(InvalidPage)
    );
    assert_eq!(window(source, 7, None, None, None, 8), Err(Unavailable));
    assert_eq!(window(source, 0, tip, None, None, 8), Err(Unavailable));
    assert_eq!(window(source, 131073, tip, None, None, 8), Err(Unavailable));
    let mut cursor = ManagerCursor {
        registry: source,
        revision: 131072,
        tip: [4; 32],
        window: 131072,
        offset: 65535,
        previous: [3; 32],
    };
    let read = |c: &ManagerCursor| window(source, 131072, tip, Some(131072), Some(c), 8);
    assert_eq!(read(&cursor), Ok((131072, 65535, 8)));
    cursor.offset = 131071;
    assert_eq!(read(&cursor), Ok((131072, 131071, 1)));
    cursor.offset += 1;
    assert_eq!(read(&cursor), Err(InvalidPage));
    cursor.registry = id(9);
    assert_eq!(read(&cursor), Err(Stale));
}

fn record(payload: Vec<u8>, index: u64, phash: Option<[u8; 32]>) -> Block {
    Block {
        header: RecordHeader {
            format: RECORD_FORMAT,
            context: RecordContext {
                source: id(3),
                genesis: [0x71; 32],
                chain: 0,
                index,
                phash,
                committed_at_ns: 10 + index,
                contract: RecordContract::IDENTITY,
                blinding_epoch: 0,
            },
            read_policy: vec![],
        },
        payload,
        opening: [0; 32],
    }
}

#[test]
fn project_old_actions_at_every_prefix_and_at_the_end() {
    for trace in [
        include_str!("guarded9.trace"),
        include_str!("guarded10.trace"),
        include_str!("guarded11.trace"),
        include_str!("guarded12.trace"),
        include_str!("guarded13.trace"),
    ] {
        let mut d = Box::new(Data::empty());
        let mut first = Vec::new();
        let mut previous = None;
        for (i, line) in trace.lines().enumerate() {
            let (hex, _) = line.split_once(' ').unwrap();
            let bytes: Vec<_> = (0..hex.len())
                .step_by(2)
                .map(|p| u8::from_str_radix(&hex[p..p + 2], 16).unwrap())
                .collect();
            let action: Action = block::decode(&bytes).unwrap();
            let delta = decide(&d, &action).unwrap();
            apply(&mut d, delta);
            let block = record(bytes, i as u64, previous);
            let raw = block.read_view(ReadDecision::Original);
            let row = entry(&d, id(3), i as u64, raw.clone()).unwrap();
            assert_eq!(row.parent, previous);
            assert_eq!(row.hash, block.hash());
            assert_eq!(row.committed_at_ns, i as u64 + 10);
            previous = Some(row.hash);
            first.push((raw, row));
        }
        let snapshot = (d.count, d.free, d.earned, d.escrow, d.transfers);
        for (b, mut row) in first {
            let last = entry(&d, id(3), row.index, b).unwrap();
            // The state view can legitimately change after later replies.
            row.state_at_revision = last.state_at_revision;
            assert_eq!(block::encode(&row).unwrap(), block::encode(&last).unwrap());
        }
        assert_eq!(snapshot, (d.count, d.free, d.earned, d.escrow, d.transfers));
    }
}

#[test]
fn unavailable_record_is_never_an_empty_or_partial_result() {
    let d = Box::new(Data::empty());
    let saved = record(block::encode(&Action::BatchSkip(1)).unwrap(), 0, None);
    let checked = |b: &Block| entry(&d, id(3), 0, b.read_view(ReadDecision::Original));
    assert_eq!(checked(&saved).unwrap().tag, "batch_skip");
    for decision in [ReadDecision::Restricted, ReadDecision::Redacted(vec![1])] {
        assert_eq!(
            entry(&d, id(3), 0, saved.read_view(decision)).err(),
            Some(Unavailable)
        );
    }
    let mut b = saved.clone();
    b.header.context.source = id(7);
    assert_eq!(checked(&b).err(), Some(Unavailable));
    b = saved.clone();
    b.header.context.genesis = [1; 32];
    assert_eq!(checked(&b).err(), Some(Unavailable));
    b = saved.clone();
    b.header.context.chain = 1;
    assert_eq!(checked(&b).err(), Some(Unavailable));
    b = saved.clone();
    b.header.read_policy.push(1);
    assert_eq!(checked(&b).err(), Some(Unavailable));
    for payload in [
        vec![],
        vec![255],
        vec![0; 2049],
        block::encode(&Action::Finish {
            ticket: 3,
            accepted: true,
            block: 0,
        })
        .unwrap(),
    ] {
        assert_eq!(checked(&record(payload, 0, None)).err(), Some(Unavailable));
    }
}

#[test]
fn monetary_block_zero_and_local_activation_are_distinct() {
    let mut d = Box::new(Data::empty());
    let load = |d: &Data, ticket, accepted, block| {
        let mut e = ManagerEvent::default();
        e.describe(
            d,
            Action::Finish {
                ticket,
                accepted,
                block,
            },
        )?;
        Ok::<_, ManagerError>(e)
    };
    for (i, kind) in [PULL, ISSUE, CREATE].into_iter().enumerate() {
        let req = Request {
            id: i as u64 + 1,
            kind,
            amount: if kind == ISSUE { 3 } else { 0 },
            link: if kind == CREATE { 2 } else { 0 },
            ..Default::default()
        };
        d.rows.push(Row {
            owner: id(4),
            req,
            ticket: req.id,
            state: if kind == ISSUE { SPENT } else { DONE },
            ..Row::default()
        });
    }
    let money = load(&d, 1, true, 0).unwrap();
    assert_eq!((money.reply, money.ledger_block), (Some(true), Some(0)));
    assert_eq!(load(&d, 1, false, 0).err(), Some(Unavailable));
    assert_eq!(load(&d, 1, true, 4).err(), Some(Unavailable));
    assert_eq!(load(&d, 2, true, 0).err(), Some(Unavailable));
    let create = load(&d, 3, true, 0).unwrap();
    assert_eq!(
        (create.reply, create.ledger_block, create.amount),
        (Some(true), None, Some(3))
    );
    d.rows[1].owner = id(5);
    assert_eq!(load(&d, 3, true, 0).err(), Some(Unavailable));
}

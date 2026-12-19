use super::*;
use crate::venue::memory::v1::Trade;
use cdk_rsx_rechain::{
    ReadDecision, RecordContext, RecordHeader,
    block::{Block, RECORD_FORMAT, ServiceBlock},
};

fn stats(n: u64) -> Stats {
    Stats {
        chain: VenueLog::ID,
        first_index: 0,
        next_index: n,
        local_records: n,
        local_bytes: n * 256,
        phash: None,
        recorded: true,
    }
}

fn encoded(i: u64, a: Action) -> ServiceBlock {
    let b = Block {
        header: RecordHeader {
            format: RECORD_FORMAT,
            context: RecordContext {
                source: Principal::from_slice(&[21, 1]),
                genesis: [2; 32],
                chain: VenueLog::ID,
                index: i,
                phash: if i == 0 { None } else { Some([3; 32]) },
                committed_at_ns: 999,
                contract: VenueLog::CONTRACT,
                blinding_epoch: 0,
            },
            read_policy: vec![],
        },
        payload: block::encode(&a).unwrap(),
        opening: [0; 32],
    };
    ServiceBlock {
        id: i,
        block: b.read_view(ReadDecision::Original),
    }
}

#[test]
fn private_activity_uses_identity_and_commit_sequence() {
    let alice = Principal::from_slice(&[2, 1]);
    let bo = Principal::from_slice(&[3, 1]);
    let a = Action {
        key: 7,
        op: engine::PLACE,
        side: 1,
        amount: UNIT,
        price: 101 * UNIT,
        extra: 45,
        ..Action::grant(alice)
    };
    let items = [
        Action::grant(alice),
        Action { who: bo, ..a },
        Action {
            op: 71,
            amount: 1000,
            ..a
        }, // a former controller's hidden attestation
        Action {
            op: engine::TICK,
            ..a
        },
        a,
    ];
    let records = GetBlocksResult {
        chain: VenueLog::ID,
        log_length: 5,
        blocks: items
            .into_iter()
            .enumerate()
            .map(|(i, a)| encoded(i as u64, a))
            .collect(),
    };
    let page = project(
        alice,
        &stats(5),
        window(0, 5, 0, 64).unwrap(),
        records.clone(),
    )
    .unwrap();
    assert_eq!(page.rows.len(), 2);
    let r = &page.rows[0];
    assert_eq!(
        (r.seq, r.time_ns, r.method.as_str(), r.key),
        (5, 999, "place_until", 7)
    );
    assert_eq!(
        (r.amount, r.price, r.extra, r.side),
        (UNIT, 101 * UNIT, 45, 1)
    );
    assert_eq!(
        (page.rows[1].seq, page.rows[1].method.as_str()),
        (1, "claim_open")
    );
    assert_eq!(page.next_before, 0);
    let self_only = project(bo, &stats(5), window(0, 5, 0, 64).unwrap(), records).unwrap();
    assert_eq!(self_only.rows.len(), 1);
    assert_eq!(self_only.rows[0].seq, 2);
}

#[test]
fn sparse_pages_advance_even_when_empty_and_stay_absolute_after_append() {
    let who = Principal::from_slice(&[2, 1]);
    let other = Principal::from_slice(&[3, 1]);
    let slice = GetBlocksResult {
        chain: VenueLog::ID,
        log_length: 6,
        blocks: (4..6).map(|i| encoded(i, Action::grant(other))).collect(),
    };
    let p = project(who, &stats(6), window(0, 6, 0, 2).unwrap(), slice).unwrap();
    assert!(p.rows.is_empty());
    assert_eq!(p.next_before, 5);
    let next = window(0, 7, p.next_before, 2).unwrap();
    assert_eq!((next.start, next.end, next.next_before), (2, 4, 3));
    let end = window(0, 7, 3, 2).unwrap();
    assert_eq!((end.start, end.end, end.next_before), (0, 2, 0));
    assert_eq!(window(0, 7, 0, 0).err(), Some(5));
    assert_eq!(window(0, 7, 0, 65).err(), Some(5));
    assert_eq!(window(0, 7, u64::MAX, 64).err(), Some(2));
    assert_eq!(window(10, 12, 8, 64).err(), Some(2));
    assert_eq!(window(0, 0, 0, 1).unwrap().oldest, 0);
}

#[test]
fn incomplete_history_must_not_look_like_a_successful_empty_page() {
    let who = Principal::from_slice(&[2, 1]);
    let mut records = GetBlocksResult {
        chain: VenueLog::ID,
        log_length: 2,
        blocks: vec![encoded(0, Action::grant(who))],
    };
    let read = |r| project(who, &stats(2), window(0, 2, 0, 64).unwrap(), r).err();
    assert_eq!(read(records.clone()), Some(UNAVAILABLE));
    records.blocks.push(encoded(3, Action::grant(who)));
    assert_eq!(read(records.clone()), Some(UNAVAILABLE));
    records.blocks[1] = encoded(1, Action::grant(who));
    records.blocks[1].block.disclosure = cdk_rsx_rechain::Disclosure::Restricted;
    assert_eq!(read(records), Some(UNAVAILABLE));
}

#[test]
fn bounded_tape_reports_missing_prefix_and_rejects_stale_round() {
    let mut d = Box::new(Data::default());
    let m = &mut d.markets[0];
    m.fills = TAPE as u64 + 2;
    for i in 0..m.fills {
        m.trades[i as usize % TAPE] = Trade {
            id: i + 1,
            price: 100 * UNIT + 1,
            quantity: UNIT / 2,
            buyer: 1,
            seller: 2,
        };
    }
    let p = public_trades(&d, OPEN, 0, 0, 3).unwrap();
    assert!(p.truncated);
    assert_eq!((p.oldest, p.newest), (3, TAPE as u64 + 2));
    assert_eq!(p.rows[0].gross, 50 * UNIT);
    assert_eq!(p.rows[0].id, p.newest);
    let rest = public_trades(&d, OPEN, 0, p.next_before, 64).unwrap();
    assert_eq!(rest.rows.len(), TAPE - 3);
    assert_eq!(rest.rows.last().unwrap().id, 3);
    assert_eq!(rest.next_before, 0);
    assert_eq!(public_trades(&d, RANKED, 0, 0, 12).err(), Some(2));
    assert_eq!(public_trades(&d, OPEN, 0, 2, 32).err(), Some(2));
    d.markets[0].trades[1].id = 0;
    assert_eq!(public_trades(&d, OPEN, 0, 0, 3).err(), Some(UNAVAILABLE));
}

#[test]
fn public_health_distinguishes_fee_income_from_current_cash_and_modes() {
    let mut d = Box::new(Data::default());
    let m = &mut d.markets[0];
    m.tickets = 2;
    m.orders[0].fee = 1;
    m.orders[1].fee = 12;
    m.treasury = 20;
    m.vault = 5;
    m.volume = [980_000 * UNIT, 20_000 * UNIT];
    let h = health(&d, OPEN, &stats(123));
    assert_eq!(
        (h.spot_fees, h.treasury_cash, h.vault_cash, h.log_records),
        (13, 20, 5, 123)
    );
    assert_eq!(
        (h.levels[1].threshold, h.levels[4].threshold),
        (200 * UNIT, 100_000 * UNIT)
    );
    assert_eq!(h.volume, 1_000_000 * UNIT);
    let r = health(&d, RANKED, &stats(123));
    assert_eq!(
        (r.spot_fees, r.treasury_cash, r.vault_cash, r.log_records),
        (0, 0, 0, 123)
    );
    assert_eq!(r.levels.len(), 1);
    assert_eq!(
        (r.levels[0].maker_bps10, r.levels[0].taker_bps10),
        (50, 100)
    );
}

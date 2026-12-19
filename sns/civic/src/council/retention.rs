//! Boundary cases for the two independent Council history budgets.
use super::*;

#[test]
fn ballot_limit_charges_high_once_and_never_takes_a_slot_back_on_cancellation() {
    let count = 129;
    let mut f = Fixture::sale(count);
    let at = START;
    let submission = |id| {
        Command::Poll(
            Poll::Submit {
                id,
                owner: principal(1),
                at,
                title: "Test retention".into(),
                action: Action::Motion,
                config: config(count),
            },
            131,
        )
    };
    let original = f.neuron(1);
    f.d.submitted_seats = ballot::SEAT_LIMIT - count + 1;
    let refusal = decide(&f.d, &submission(1)).err().unwrap();
    assert_eq!(refusal, "retained ballot capacity reached");
    assert_eq!(f.neuron(1), original);
    assert_eq!(standings(&f.d).builder, 0);
    assert_eq!(standings(&f.d).proposals, 0);
    assert!(f.d.pages.is_empty());

    f.d.submitted_seats -= 1;
    f.apply(submission(1));
    assert_eq!(f.d.submitted_seats, ballot::SEAT_LIMIT);
    f.scan(1, 0, at);
    f.poll(
        Poll::Scan {
            id: 1,
            cursor: 128,
            at: at + DAY,
        },
        -130,
    );
    assert_eq!(f.proposal(1).status, "Cancelled");
    assert_eq!(f.d.submitted_seats, ballot::SEAT_LIMIT);
    assert_eq!(f.neuron(1), original);
    assert_eq!(f.reserved, 0);
    assert_eq!(f.d.pages[&[1, 0]].cells.len(), 128);
    f.rejected(submission(2));
    f.edit(1, Edit::Start, at + DAY);
    assert_eq!(f.neuron(1).unlock, at + DAY + YEAR);
}

#[test]
fn last_page_never_allocates_seats_added_after_submission() {
    let mut f = Fixture::sale(129);
    f.d.submitted_seats = ballot::SEAT_LIMIT - 129;
    f.submit(1, 1, Action::Motion, START);
    f.scan(1, 0, START);
    let owner = principal(130);
    f.apply(Command::Member(Member::Read {
        owner,
        sequence: 1,
        at: START,
    }));
    f.apply(Command::Member(Member::Claim {
        owner,
        sequence: 1,
        balance: 100 * UNIT,
        supply: 200 * UNIT,
        delay: YEAR,
        at: START,
    }));
    f.scan(1, 128, START + 1);
    assert_eq!(f.d.pages[&[1, 1]].cells.len(), 1);
    assert!(slot_of(&f.d, 1, 130).is_none());
    assert_eq!(f.d.submitted_seats, ballot::SEAT_LIMIT);
    f.vote(1, 129, true, START + 2, -1);
    let deadline = f.proposal(1).deadline;
    f.poll(
        Poll::Close {
            id: 1,
            at: deadline,
        },
        -128,
    );
    assert_eq!(f.proposal(1).status, "Rejected");
    assert_eq!(f.reserved, 0);
    assert_eq!(f.d.submitted_seats, ballot::SEAT_LIMIT);
}

// cargo test --release --locked --offline --lib --features load-test council::tests::retention -- --nocapture
// Every record is produced by a
// real Council reducer dispatch on the native VecMemory-backed Hylix arena.
// This deliberately does not rely on synthetic counters or preloaded logs.
#[cfg(feature = "load-test")]
#[test]
fn stable_journal_at_ordinary_capacity_still_accepts_dissolution() {
    use cdk_rsx_rechain::{ReadContext, TransactionRange};

    root::reset_for_graph(config(3));
    for id in 1..=3 {
        commit(register(3, id, 100 * UNIT)).unwrap();
    }
    commit(activate(3)).unwrap();
    let page = |start| {
        root::read(|app| {
            let context = ReadContext {
                caller: principal(2),
                now_ns: 0,
            };
            Ok(app
                .history()
                .get_blocks(1, &[TransactionRange { start, length: 16 }], &context)?
                .unwrap()
                .blocks)
        })
    };
    let edit = |action| {
        commit(Command::Member(Member::Edit {
            owner: principal(3),
            edit: action,
            at: START + 1,
        }))
    };
    let mut retained = Vec::new();
    for index in 4..2_050_000 {
        assert_eq!(
            edit(Edit::Follow(if index % 2 == 0 { 2 } else { 0 })),
            Ok(index)
        );
        if index == 250_007 {
            retained = page(249_992);
            assert_eq!(retained.len(), 16);
            for (i, row) in retained.iter().enumerate() {
                let b = row.block.clone().into_original().unwrap();
                assert_eq!(row.id, 249_992 + i as u64);
                assert_eq!(b.header.context.index, row.id);
                assert_eq!(&b.payload[..6], b"CIV\x01\x01\x09");
                if i > 0 {
                    assert_eq!(b.header.context.phash, Some(retained[i - 1].block.hash()));
                }
            }
        }
        if index == 250_007 || index == 2_049_999 {
            let stats = root::read(|app| Ok(app.history().stats(1)?.unwrap()));
            assert_eq!(stats.local_records, index + 1);
            assert_eq!(stats.first_index, 0);
            assert_eq!(stats.next_index, index + 1);
            eprintln!(
                "Council Hylix records {}, logical bytes {}",
                stats.local_records, stats.local_bytes
            );
        }
    }
    assert!(
        edit(Edit::Extend(2 * YEAR))
            .unwrap_err()
            .contains("history full")
    );
    assert_eq!(select(|data| neuron_of(data, 3).unwrap().delay), YEAR);
    assert_eq!(edit(Edit::Start), Ok(2_050_000));
    let end = page(2_049_985);
    assert_eq!(end.len(), 16);
    let stats = root::read(|app| Ok(app.history().stats(1)?.unwrap()));
    assert_eq!(stats.phash, Some(end[15].block.hash()));
    assert_eq!(stats.next_index, 2_050_001);
    assert_eq!(page(249_992), retained);
}

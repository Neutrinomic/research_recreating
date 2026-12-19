use super::*;
use crate::{Action, runtime::submit, state::SECOND};
use cdk_rsx::Principal;

fn owner(i: u32) -> Principal {
    Principal::from_slice(&[&i.to_be_bytes()[..], &[2u8]].concat())
}

fn create(i: u32, now: u64) -> Profile {
    let p = open(
        owner(i),
        now,
        Some([i; 6]),
        "ckETH".into(),
        vec!["ckETH".into(), "ckBTC".into()],
    );
    assert_eq!(p.code, 0);
    p
}

fn counts() -> (usize, usize) {
    root::read(|app| {
        let v = app.profiles();
        let data = v.memory.read()?;
        Ok((data.cards.len(), data.drafts.len()))
    })
}

fn credit(i: u32, now: u64) {
    let who = owner(i);
    let config = Action {
        peer: owner(100_000),
        minter: owner(100_001),
        ..Action::new(who, 1, 0)
    };
    if !crate::runtime::inspect(|d| d.configured(0)) {
        assert_eq!(submit(&config), 0);
    }
    assert_eq!(
        submit(&Action {
            amount: 10_000,
            index: i as u64,
            when: now,
            ..Action::new(who, 9, 1)
        }),
        0
    );
}

#[test]
fn ten_thousand_drafts_break_ties_by_activity_and_preserve_paid_profiles() {
    root::install(()).unwrap();
    let now = 42 * SECOND;
    // Every touch shares a timestamp. A principal sort would be incorrect.
    let first = create(3, now);
    credit(3, now);
    let second = create(2, now);
    let third = create(1, now);
    for id in 4..=10001 {
        create(id, now);
    }
    assert_eq!(counts(), (10_001, 10_000));
    // Touch 2 at the same timestamp. A rejected oversized preference must
    // not refresh 1 or evict anybody else.
    let newest = open(owner(2), now, None, String::new(), vec![]);
    assert_eq!(newest.revision, second.revision);
    let invalid = Settings {
        last: "𐌀".repeat(33),
        recent: vec![],
    };
    assert_eq!(
        edit(owner(1), now, Edit::Save(third.revision, invalid)).code,
        5
    );
    assert_eq!(open(owner(10002), now, None, String::new(), vec![]).code, 7);
    assert_eq!(read(owner(1), now).revision, third.revision);
    create(10002, now);
    assert_eq!(counts(), (10_001, 10_000));
    assert_eq!(read(owner(1), now).code, 8);
    assert_eq!(read(owner(2), now).revision, second.revision);
    assert_eq!(read(owner(3), now).revision, first.revision);
    // A replacement may get the same name by chance. Identity still
    // survives in the principal while old requested edits lose authority.
    let new = open(owner(1), now, Some([1; 6]), String::new(), vec![]);
    assert!(new.revision > third.revision);
    assert!(new.last.is_empty() && new.recent.is_empty());
    assert_eq!(edit(owner(1), now, Edit::Rename(third.revision)).code, 10);
    assert_eq!(read(owner(1), now).changes, 0);
    assert_eq!(read(owner(4), now).code, 8);
    assert_eq!(counts(), (10_001, 10_000));
    assert_eq!(read(owner(3), now + GRACE).username, first.username);
    assert_eq!(read(owner(2), now + GRACE).code, 8);
    crate::runtime::inspect(|d| {
        assert!(d.seat(owner(3)).is_some());
        assert!(d.seat(owner(1)).is_none());
        assert_eq!(d.moves, 1);
    });
}

#[test]
fn expired_draft_is_not_resurrected_by_credit_before_maintenance() {
    root::install(()).unwrap();
    let before = create(7, SECOND);
    let due = SECOND + GRACE;
    assert_eq!(read(owner(7), due - 1).revision, before.revision);
    assert_eq!(counts(), (1, 1));
    credit(7, due);
    let absent = read(owner(7), due);
    assert!(absent.promoted);
    assert_eq!(absent.code, 8);
    assert_eq!(counts(), (0, 0));
    let after = create(7, due);
    assert!(after.promoted && after.revision > before.revision);
    assert_eq!(counts(), (1, 0));
    assert_eq!(edit(owner(7), due, Edit::Rename(before.revision)).code, 10);
    assert_eq!(read(owner(7), due + GRACE).changes, 0);
}

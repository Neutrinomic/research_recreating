use super::*;
use crate::{ANONYMOUS, peers::displayable};

fn id(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn token(n: u8) -> Token {
    Token {
        id: id(n),
        name: "Test".into(),
        symbol: "T".into(),
        decimals: 8,
    }
}
fn observed(records: u64) -> Observation {
    Observation {
        source: Source {
            pool: id(1),
            registry: ANONYMOUS,
            creator: ANONYMOUS,
            creation: 0,
            ledger0: id(2),
            ledger1: id(3),
            fee_ppm: 3000,
            spacing: 60,
        },
        tick: 0,
        sqrt: [0, 1 << 32, 0],
        active: [0, 0],
        fee0: 1,
        fee1: 2,
        mode: 0,
        orders: true,
        retired: false,
        records,
        observed_at: 100 + records,
    }
}
fn row(number: u64, account: u8) -> Row {
    Row {
        id: number,
        owner: id(account),
        lower: -60,
        upper: 60,
        liquidity_low: 1,
        liquidity_high: 0,
        principal0: 0,
        principal1: 0,
        income0: 0,
        income1: 0,
        order: 0,
        state: 0,
    }
}
fn setup() -> Data {
    let mut d = Data::default();
    assert!(d.register(observed(1), token(2), token(3)));
    d
}
fn item(sequence: u64) -> Item {
    Item {
        sequence,
        fill: FillRecord {
            zero_for_one: true,
            requested: 8,
            effective: 7,
            swap_fee: 1,
            residual: 1,
            gross: 5,
            minimum: 4,
        },
    }
}
#[test]
fn torn_scan_and_stale_callbacks_cannot_publish() {
    let mut data = setup();
    let pool = data.get_mut(id(1)).unwrap();
    let old = vec![row(1, 4), row(2, 5)];
    assert!(pool.commit_page(0, observed(1), 0, old.clone(), true));
    assert!(pool.commit_page(1, observed(1), 0, vec![old[0]], false));
    assert!(!pool.commit_page(1, observed(1), 0, old.clone(), true));
    // The second row now belongs to the first holder. Reusing the old cursor
    // would publish both positions with the same owner.
    assert!(!pool.commit_page(2, observed(2), 1, vec![row(2, 4)], true));
    assert!(pool.commit_page(2, observed(2), 0, vec![row(1, 5)], false));
    assert!(!pool.commit_page(2, observed(1), 1, vec![old[1]], true));
    assert!(!pool.commit_page(3, observed(1), 0, old.clone(), true));
    assert_eq!(pool.snapshot.page(id(4), 1, 0, 1), Some(vec![old[0]]));
    assert!(pool.display().dirty);
    assert!(pool.commit_page(3, observed(2), 1, vec![row(2, 4)], true));
    assert_eq!(pool.snapshot.page(id(4), 1, 0, 1), None);
    assert_eq!(pool.snapshot.page(id(4), 2, 0, 1), Some(vec![row(2, 4)]));
    assert_eq!(pool.snapshot.page(id(5), 2, 0, 1), Some(vec![row(1, 5)]));
    assert!(!pool.display().dirty);
}
#[test]
fn fresh_revision_blocks_superseded_reads_and_invalid_pages() {
    let mut data = setup();
    let p = data.get_mut(id(1)).unwrap();
    p.high_water = 3;
    assert!(!p.commit_page(0, observed(2), 0, vec![row(1, 5)], true));
    assert!(!p.commit_page(0, observed(3), 0, vec![row(2, 5), row(1, 4)], true));
    assert!(!p.commit_page(0, observed(3), 0, vec![row(2, 5), row(2, 4)], true));
    assert!(!p.commit_page(0, observed(3), 0, vec![row(0, 4)], true));
    assert!(!p.commit_page(0, observed(3), 0, vec![], false));
    let mut different = observed(3);
    different.source.ledger0 = id(9);
    assert!(!p.commit_page(0, different, 0, vec![], true));
    assert_eq!(p.snapshot.revision(), None);
    assert!(p.commit_page(0, observed(3), 0, vec![row(1, 4)], true));
    assert_eq!(p.snapshot.page(id(4), 3, u64::MAX, 32), Some(vec![]));
    assert_eq!(p.snapshot.page(ANONYMOUS, 3, 0, 32), None);
}
#[test]
fn removal_cannot_override_new_preference_or_hide_a_new_owner() {
    let mut d = setup();
    let owner = id(4);
    let pool = id(1);
    assert!(!d.follow(ANONYMOUS, pool, true));
    assert!(!d.follow(owner, id(9), true));
    assert!(d.follow(owner, pool, true));
    let (_, version) = d.begin_remove(owner, pool, 1).unwrap();
    assert!(d.begin_remove(owner, pool, 2).is_none());
    assert!(d.follow(owner, pool, true));
    assert!(!d.remove(owner, pool, version, 1));
    assert_eq!(d.user_pools(owner), vec![pool]);
    let (_, version) = d.begin_remove(owner, pool, 1 + WAIT).unwrap();
    assert!(d.remove(owner, pool, version, 3));
    assert!(d.user_pools(owner).is_empty());
    assert!(
        d.get_mut(pool)
            .unwrap()
            .commit_page(0, observed(4), 0, vec![row(1, 4)], true)
    );
    assert_eq!(d.user_pools(owner), vec![pool]);
    assert!(d.follow(owner, pool, false));
    assert!(d.user_pools(owner).is_empty());
    assert_eq!(
        d.get(pool).unwrap().snapshot.page(owner, 4, 0, 1),
        Some(vec![row(1, 4)])
    );
}
#[test]
fn pair_uniqueness_uses_principals_in_either_direction() {
    let mut d = setup();
    let mut other = observed(1);
    other.source.pool = id(9);
    other.source.ledger0 = id(3);
    other.source.ledger1 = id(2);
    assert!(!d.register(other, token(3), token(2)));
    assert_eq!(
        d.resolve(id(3), id(2), 3000).unwrap().latest.source.pool,
        id(1)
    );
    let mut retired = observed(2);
    retired.retired = true;
    let p = d.get_mut(id(1)).unwrap();
    assert!(p.commit_page(0, retired, 0, vec![], true));
    assert!(!p.commit_page(1, observed(3), 0, vec![], true));
    assert!(d.resolve(id(2), id(3), 3000).is_none());
    assert!(d.register(other, token(3), token(2)));
    assert_eq!(d.list(None, 9).len(), 2);
}
#[test]
fn malformed_batch_rolls_back_even_after_a_valid_fill() {
    let mut f = Feed::default();
    assert!(!f.append(0, 2, 1, vec![item(1), item(1)]));
    assert!(!f.append(0, 2, 1, vec![item(2)]));
    assert!(!f.append(0, FILLS + 1, 1, vec![]));
    for malformed in [
        FillRecord {
            minimum: 6,
            ..item(2).fill
        },
        FillRecord {
            requested: 1,
            effective: u64::MAX,
            residual: 2,
            ..item(2).fill
        },
        FillRecord {
            residual: 0,
            ..item(2).fill
        },
        FillRecord {
            swap_fee: 7,
            ..item(2).fill
        },
        FillRecord {
            gross: 0,
            minimum: 0,
            ..item(2).fill
        },
    ] {
        assert!(!f.append(
            0,
            2,
            1,
            vec![
                item(1),
                Item {
                    sequence: 2,
                    fill: malformed
                }
            ]
        ));
    }
    assert_eq!(f.observed_count, 0);
    assert_eq!(f.count(), 0);
    assert_eq!(f.totals, Volume::default());
}
#[test]
fn feed_duplicate_and_out_of_order_receipts_leave_totals_intact() {
    let mut f = Feed::default();
    assert!(f.append(0, 2, 3, vec![item(1)]));
    assert!(f.matches_boundary(1, Some(item(1).fill)));
    assert!(!f.matches_boundary(1, None));
    assert!(!f.matches_boundary(0, None));
    assert!(!f.matches_boundary(
        1,
        Some(FillRecord {
            gross: 6,
            ..item(1).fill
        })
    ));
    assert!(!f.append(0, 2, 4, vec![item(1), item(2)]));
    assert!(!f.append(1, 1, 4, vec![]));
    assert!(!f.append(1, 2, 2, vec![item(2)]));
    assert!(!f.acknowledge(2));
    assert!(f.append(1, 2, 5, vec![item(2)]));
    assert!(!f.acknowledge(2));
    for n in [1, 1, 2, 1, 2] {
        assert!(f.acknowledge(n));
    }
    assert_eq!(f.totals.input, [14, 0]);
    assert_eq!(f.totals.output, [0, 10]);
    assert_eq!(f.totals.fees, [2, 0]);
    assert_eq!(f.saved, 2);
    assert_eq!(f.count(), 2);
    assert!(f.page(u64::MAX, 100).is_empty());
}
#[test]
fn large_prefixes_keep_wide_sums_and_capped_pagination() {
    let mut f = Feed::default();
    for n in 1..=104 {
        let mut next = item(n);
        next.fill.effective = u64::MAX;
        next.fill.requested = u64::MAX;
        next.fill.residual = 0;
        assert!(f.append(n - 1, 104, n, vec![next]));
    }
    assert_eq!(f.totals().input0, limbs(104 * u128::from(u64::MAX)));
    assert_eq!(f.page(0, 255).len(), 100);
    assert_eq!(f.page(100, 255).len(), 4);
    assert!(f.page(0, 0).is_empty());
    let v = Volume {
        input: [u128::MAX, 0],
        ..Default::default()
    };
    assert_eq!(v.with_fill(item(1).fill), None);
}
#[test]
fn ledger_label_limits() {
    assert!(displayable("ICP 💧", 32));
    assert!(displayable("č", 2));
    assert!(!displayable("č", 1));
    for name in ["", "  ", "A\nB", "A\u{202e}B", "A\u{2066}B"] {
        assert!(!displayable(name, 32));
    }
}

#[test]
fn preview_neither_allocates_nor_consumes_the_owner_check() {
    let mut d = setup();
    let (a, b, pool) = (id(6), id(7), id(1));
    assert!(d.review_preference(a, id(9), false, 0).is_none());
    assert_eq!(
        d.review_preference(ANONYMOUS, pool, false, 0).unwrap().1,
        None
    );
    assert!(d.review_preference(ANONYMOUS, pool, true, 0).is_none());
    assert!(
        d.review_preference(Principal::management_canister(), pool, false, 0)
            .is_none()
    );
    assert_eq!(
        d.review_preference(a, pool, false, 0).unwrap().1,
        Some(false)
    );
    assert!(d.preferences.is_empty());
    assert!(d.follow(a, pool, true));
    let before = d.preference(a, pool);
    for now in [1, 2, 3] {
        assert_eq!(
            d.review_preference(a, pool, true, now).unwrap().1,
            Some(true)
        );
        assert!(d.review_preference(b, pool, true, now).is_none());
    }
    assert!(d.preference(a, pool) == before);
    assert_eq!(d.preferences.len(), 1);
    d.begin_remove(a, pool, 4).unwrap();
    assert!(d.review_preference(a, pool, true, 3 + WAIT).is_none());
    assert!(d.review_preference(a, pool, true, 4 + WAIT).is_some());
    d.preferences.get_mut(&(a, pool)).unwrap().version = u64::MAX;
    assert!(d.review_preference(a, pool, false, 4 + WAIT).is_none());
    assert!(!d.follow(a, pool, false));
}

#[test]
fn shared_growth_rechecks_room_and_does_not_spend_reserved_prefixes() {
    fn append(d: &mut Data, pool: Principal, base: u64, n: u64) -> bool {
        d.import_page(
            pool,
            base,
            FILLS,
            100,
            8,
            (base + 1..=base + n).map(item).collect(),
        )
    }
    let mut d = setup();
    let a = id(1);
    let b = id(7);
    let c = id(8);
    for (pool, ledger) in [(b, 4), (c, 5)] {
        let mut m = observed(1);
        m.source.pool = pool;
        m.source.ledger0 = id(ledger);
        assert!(d.register(m, token(ledger), token(3)));
    }
    assert!(d.capacity(id(9)).is_none());
    assert_eq!(d.capacity(a).unwrap().catalog_limit, 5_161_536);
    assert!(!append(&mut d, a, 0, 9));
    assert!(!append(&mut d, a, 0, 0));
    for (pool, limit) in [(a, FILLS - 2), (b, PREFIX)] {
        let mut base = 0;
        while base < limit {
            let n = (limit - base).min(8);
            assert!(append(&mut d, pool, base, n));
            base += n;
        }
    }
    let cap = d.capacity(a).unwrap();
    assert_eq!(cap.remaining, 2);
    assert_eq!(cap.shared_remaining, 2);
    assert_eq!(cap.observed_backlog, 2);
    assert_eq!(d.capacity(b).unwrap().remaining, 2);
    assert!(append(&mut d, b, PREFIX, 1));
    // Both calls saw two slots. Only one shared slot still fits.
    let before = d.get(a).unwrap().feed.totals;
    assert!(!append(&mut d, a, FILLS - 2, 2));
    assert_eq!(d.get(a).unwrap().feed.totals, before);
    assert_eq!(d.capacity(a).unwrap().remaining, 1);
    assert!(append(&mut d, a, FILLS - 2, 1));
    assert!(!append(&mut d, a, FILLS - 1, 1));
    assert!(!append(&mut d, b, PREFIX + 1, 1));
    assert_eq!(d.capacity(a).unwrap().remaining, 0);
    assert_eq!(d.capacity(b).unwrap().remaining, 0);
    assert_eq!(d.capacity(c).unwrap().remaining, PREFIX);
    assert!(append(&mut d, c, 0, 8));
    let f = &mut d.get_mut(a).unwrap().feed;
    assert!(f.acknowledge(1));
    assert!(f.acknowledge(1));
    assert_eq!(f.page(PREFIX - 1, 2)[1].sequence, PREFIX + 1);
    assert_eq!(f.page(FILLS - 2, 100).len(), 1);
    assert_eq!(f.totals.input[0], 7 * u128::from(FILLS - 1));
    let cap = d.capacity(c).unwrap();
    assert_eq!(cap.remaining, PREFIX - 8);
    assert_eq!(cap.catalog_count, FILLS + PREFIX + 8);
    assert_eq!(cap.shared_remaining, 0);
}

fn generation(n: u8) -> Observation {
    let mut m = observed(1);
    m.source.pool = id(n);
    m.source.ledger0 = Principal::from_slice(&[0x01, n, 0x01]);
    m.source.ledger1 = id(240);
    m
}
fn add(d: &mut Data, m: Observation) -> bool {
    let mut a = token(1);
    a.id = m.source.ledger0;
    d.register(m, a, token(240))
}

#[test]
fn latest_slot_cannot_evict_a_retired_generation_or_take_a_second_reply() {
    let mut d = Data::default();
    for n in 1..=127 {
        assert!(add(&mut d, generation(n)));
    }
    let one = generation(1);
    let mut replacement = generation(128);
    replacement.source.ledger0 = one.source.ledger0;
    assert!(!add(&mut d, replacement));
    assert!(d.import_page(id(1), 0, 1, 1, 1, vec![item(1)]));
    let mut retired = one;
    retired.retired = true;
    retired.records += 1;
    assert!(
        d.get_mut(id(1))
            .unwrap()
            .commit_page(0, retired, 0, vec![row(7, 220)], true)
    );
    assert!(d.has_slot_for(id(128)));
    assert!(d.has_slot_for(id(129)));
    assert!(add(&mut d, replacement));
    assert!(!add(&mut d, generation(129)));
    assert!(!d.has_slot_for(id(129)));
    assert_eq!(
        d.resolve(id(240), one.source.ledger0, 3000)
            .unwrap()
            .latest
            .source
            .pool,
        id(128)
    );
    assert_eq!(d.user_pools(id(220)), vec![id(1)]);
    assert_eq!(d.capacity(id(1)).unwrap().count, 1);
    assert_eq!(d.capacity(id(128)).unwrap().catalog_count, 1);
    assert_eq!(d.get(id(1)).unwrap().feed.page(0, 1)[0].sequence, 1);
}

#[test]
fn owner_pages_bound_scans_and_match_the_full_visible_set() {
    let mut d = Data::default();
    let owner = id(220);
    for invalid in [ANONYMOUS, Principal::management_canister()] {
        assert!(d.owner_page(invalid, None, 64).is_none());
        assert!(d.owner_page(owner, Some(invalid), 64).is_none());
    }
    for n in [0, 65, 255] {
        assert!(d.owner_page(owner, None, n).is_none());
    }
    let empty = d.owner_page(owner, None, 1).unwrap();
    assert_eq!((empty.examined, empty.next), (0, None));
    for n in (1..=128).rev() {
        let m = generation(n);
        assert!(add(&mut d, m));
        if n <= 64 {
            assert!(
                d.get_mut(id(n))
                    .unwrap()
                    .commit_page(0, m, 0, vec![row(1, 220)], true)
            );
            assert!(d.follow(owner, id(n), false));
        } else {
            assert!(d.follow(owner, id(n), true));
        }
    }
    let first = d.owner_page(owner, None, 64).unwrap();
    assert!(first.pools.is_empty());
    assert_eq!((first.examined, first.next), (64, Some(id(64))));
    assert_eq!(d.list(None, 255), (1..=64).map(id).collect::<Vec<_>>());
    assert_eq!(d.list(first.next, 255), d.user_pools(owner));
    assert_eq!(d.user_pools(owner), (65..=128).map(id).collect::<Vec<_>>());
    for width in 1..=64 {
        let mut cursor = None;
        let mut all = Vec::new();
        let mut scanned = 0usize;
        loop {
            let p = d.owner_page(owner, cursor, width).unwrap();
            assert_eq!(p.owner, owner);
            assert!((1..=width).contains(&p.examined));
            scanned += usize::from(p.examined);
            all.extend(p.pools);
            cursor = p.next;
            if scanned == 128 {
                assert!(cursor.is_none());
                break;
            }
            assert!(scanned < 128);
            assert_eq!(cursor, Some(id(scanned as u8)));
        }
        assert_eq!(all, d.user_pools(owner));
    }
    let tail = d.owner_page(owner, Some(id(128)), 1).unwrap();
    assert_eq!((tail.examined, tail.next, tail.pools), (0, None, vec![]));
}

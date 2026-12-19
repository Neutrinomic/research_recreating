//! Controller-only fixture for an isolated local image. Never import from
//! the release. All changes go through the ordinary directory operations.
use super::*;

const LIVE: u64 = 10_000;
const HALF: u64 = LIVE / 2;

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn seed_catalog_positions(pool: Principal, owner: Principal, staged: bool) -> u64 {
    assert!(valid(owner));
    let now = api::time();
    apply(|data| {
        let p = data.get_mut(pool).expect("registered fixture");
        let s = &p.snapshot;
        let mut after = s.cursor;
        assert!(after == 0 || after == HALF);
        assert_eq!(s.visible.len() as u64, if staged { LIVE } else { 0 });
        assert_eq!(s.pending.len() as u64, after);
        let mut observation = p.latest;
        observation.observed_at = now;
        observation.records = FILLS + u64::from(staged);
        assert!(p.high_water <= observation.records);
        let target = after + HALF;
        while after < target {
            let end = (after + u64::from(BATCH)).min(target);
            let rows = (after + 1..=end)
                .map(|id| Row {
                    id,
                    owner,
                    lower: -60,
                    upper: 60,
                    liquidity_low: id * 1_000,
                    liquidity_high: 0,
                    principal0: id,
                    principal1: id + 1,
                    income0: u64::from(staged),
                    income1: 0,
                    order: 0,
                    state: 0,
                })
                .collect();
            assert!(p.commit_page(p.snapshot.generation, observation, after, rows, false));
            after = end;
        }
        assert_eq!(p.snapshot.pending.len() as u64, target);
        // An exact multiple of eight requires the final empty scan. Leave
        // that call for the upgraded release on the second generation.
        if target == LIVE && !staged {
            assert!(p.commit_page(p.snapshot.generation, observation, target, Vec::new(), true));
            assert_eq!(p.snapshot.visible.len() as u64, LIVE);
            assert!(p.snapshot.pending.is_empty());
        }
        target
    })
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn seed_catalog_preferences(pool: Principal, follower: Principal) -> u64 {
    assert!(valid(follower));
    apply(|data| {
        assert!(data.follow(follower, pool, true));
        for n in 1..512u16 {
            let mut bytes = [0x51; 29];
            bytes[..2].copy_from_slice(&n.to_be_bytes());
            bytes[28] = 2;
            let owner = Principal::from_slice(&bytes);
            assert_ne!(owner, follower);
            assert!(data.follow(owner, pool, true));
        }
        512
    })
}

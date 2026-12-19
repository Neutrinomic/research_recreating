//! Test fixture for a disposable copy ONLY. The production library never
//! imports this file. No externally supplied records or arbitrary map writes.
use super::*;

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn populate_for_measurement(pool: Principal, target: u64) -> u64 {
    let now = api::time();
    let fill = FillRecord {
        zero_for_one: true,
        requested: 8,
        effective: 7,
        minimum: 4,
        swap_fee: 1,
        residual: 1,
        gross: 5,
    };
    apply(|data| {
        let cap = data.capacity(pool).unwrap();
        assert_eq!(cap.observed_count, FILLS);
        let mut count = cap.count;
        assert!(target <= FILLS && target >= count && target - count <= 8192);
        while count < target {
            let end = (count + u64::from(BATCH)).min(target);
            let page = (count + 1..=end)
                .map(|sequence| Item { sequence, fill })
                .collect();
            assert!(data.import_page(pool, count, FILLS, now, 0, page));
            count = end;
        }
        count
    })
}

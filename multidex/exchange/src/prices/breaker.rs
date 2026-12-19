//! A comparison is allowed to change a pending jump only with new evidence.
//! Fallback carries the anchor's actual age, never the closing time.
use super::{Market, Round, SECOND};

#[cfg(test)]
mod tests;

fn within(price: u128, base: u128, bps: u128) -> bool {
    // Primary <10^23. The largest possible XRC rate is u64::MAX * 10^8.
    price.abs_diff(base) * 10_000 <= base * bps
}

fn confirmed(m: &mut Market, price: u128, sample: u64) -> bool {
    if m.price == 0 || within(price, m.price, 250) {
        return true;
    }
    let age = sample - m.first_ns;
    if m.pending == 0 || age > 300 * SECOND {
        m.first_ns = sample;
    } else if within(price, m.pending, 50) {
        // A match before 30s advances only the evidence fence.
        m.latest_ns = sample;
        return age >= 30 * SECOND;
    } else if (price > m.price) != (m.pending > m.price) {
        m.first_ns = sample;
    }
    m.pending = price;
    m.latest_ns = sample;
    false
}

pub(super) fn judge(m: &mut Market, r: &mut Round, primary: Option<u128>) {
    let now = r.closed_ns;
    r.outcome = 5;
    if r.dispatch_ns <= m.dispatch_ns || r.observed_ns <= m.observed_ns {
        return;
    }
    let fresh =
        m.anchor > 0 && m.anchor_ns > 0 && m.anchor_ns <= now && now - m.anchor_ns <= 180 * SECOND;
    let (price, sample, source) = if let Some(value) = primary {
        (value, r.observed_ns, 1)
    } else if fresh {
        (m.anchor, m.anchor_ns, 2)
    } else {
        r.outcome = 4;
        return;
    };
    if sample <= m.observed_ns || sample <= m.latest_ns {
        return;
    }
    r.candidate = price;
    r.candidate_ns = sample;
    if source == 1 && fresh {
        let bps = (price.abs_diff(m.anchor) * 10_000).div_ceil(m.anchor);
        (m.warning_bps, m.warning_ns) = if bps > 300 { (bps, now) } else { (0, 0) };
    }
    if !confirmed(m, price, sample) {
        r.outcome = 3;
        return;
    }
    m.price = price;
    m.source = source;
    m.published = r.id;
    m.dispatch_ns = r.dispatch_ns;
    m.observed_ns = sample;
    m.applied_ns = now;
    // At most one acceptance per sequential round, first id 1.
    m.accepted += 1;
    m.fallbacks += u64::from(source == 2);
    m.pending = 0;
    m.first_ns = 0;
    m.latest_ns = 0;
    r.outcome = source;
}

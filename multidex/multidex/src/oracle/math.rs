//! PriceFeed.mo aggregation on eight fixed-point readings. Intermediate
//! medians use half-atoms. Only publication truncates to whole price atoms.
use super::MAX_SOURCE;

#[derive(Default, Debug)]
pub(super) struct Aggregate {
    pub price: u64,
    pub survivors: u8,
    pub dispersion_bps: u64,
    pub quality: bool,
    pub usd_count: u8,
    pub usdt_count: u8,
    pub gap_bps: u64,
}

#[derive(Default)]
struct Group {
    median2: u64,
    count: u8,
    bps: u64,
    within_band: bool,
}

// Precondition: xs is sorted and nonempty. Twice the median is exact for
// both odd and even lists, including when a median absolute deviation is 0.
fn median2(xs: &[u64]) -> u64 {
    xs[(xs.len() - 1) / 2] + xs[xs.len() / 2]
}

fn trim(xs: &mut [u64]) -> usize {
    let n = xs.len();
    if n < 3 {
        return n;
    }
    let m2 = median2(xs);
    let mut devs = [0; 8];
    for (dev, x) in devs.iter_mut().zip(xs.iter()) {
        *dev = (2 * x).abs_diff(m2);
    }
    devs[..n].sort_unstable();
    let mad4 = median2(&devs[..n]);
    let factor = [0, 0, 0, 1495, 1363, 1206, 1200, 1140, 1129][n] as u128;
    let mut kept = 0;
    for i in 0..n {
        let d2 = (2 * xs[i]).abs_diff(m2);
        // d <= max(m/200, 2 * 1.4826 * c(n) * MAD). Equality survives.
        if d2 * 200 <= m2 || d2 as u128 * 10_000_000 <= mad4 as u128 * 14826 * factor {
            xs[kept] = xs[i];
            kept += 1;
        }
    }
    if kept == 0 { n } else { kept }
}

fn group(prices: &[u64; 8], mask: u8) -> Group {
    let mut xs = [0; 8];
    let mut n = 0;
    for (i, &price) in prices.iter().enumerate() {
        if mask & (1 << i) != 0 && (1..=MAX_SOURCE).contains(&price) {
            xs[n] = price;
            n += 1;
        }
    }
    if n == 0 {
        return Group::default();
    }
    xs[..n].sort_unstable();
    let n = trim(&mut xs[..n]);
    let kept = &xs[..n];
    let m2 = median2(kept);
    let (mut sum, mut squares) = (0_u128, 0_u128);
    for &price in kept {
        sum += price as u128;
        squares += (price as u128).pow(2);
    }
    // Sample variance = (n * sum(x²) - sum(x)²) / (n * (n - 1)).
    // With at most 8 prices <= 10^14, even 4*10^8 * 64 * 10^28
    // fits in u128. Compare BEFORE rounding display bps or price.
    let len = n as u128;
    let numerator = (len * squares - sum * sum) * 400_000_000;
    let denominator = len * (len - 1) * (m2 as u128).pow(2);
    Group {
        median2: m2,
        count: n as u8,
        bps: numerator.checked_div(denominator).unwrap_or(0).isqrt() as u64,
        within_band: numerator <= 50 * 50 * denominator,
    }
}

pub(super) fn aggregate(prices: &[u64; 8], mask: u8) -> Aggregate {
    // Match the source labels in the reference, including Kraken in USDT.
    // 0 Coinbase, 1 CoinGecko, 2 OKX, 3 KuCoin, 4 HTX, 5 Crypto.com,
    // 6 Binance, 7 Kraken. A two-source USD group cannot override the pool.
    const USD: u8 = 0b11;
    let usd = group(prices, mask & USD);
    let usdt = group(prices, mask & !USD);
    let gap_bps = if usd.count == 0 || usdt.count == 0 {
        0
    } else {
        ((usd.median2.abs_diff(usdt.median2) as u128 * 10_000 / usd.median2 as u128)
            .min(1_000_000_000_000_000)) as u64
    };
    let selected = if gap_bps > 100 && usd.count >= 3 {
        &usd
    } else {
        &group(prices, mask)
    };
    Aggregate {
        price: selected.median2 / 2,
        survivors: selected.count,
        dispersion_bps: selected.bps,
        quality: selected.count >= 3 && selected.within_band,
        usd_count: usd.count,
        usdt_count: usdt.count,
        gap_bps,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::UNIT;

    #[test]
    fn sample_dispersion_is_inclusive_and_unrounded() {
        let mut prices = [
            100 * UNIT,
            100 * UNIT - UNIT / 2,
            100 * UNIT + UNIT / 2,
            0,
            0,
            0,
            0,
            0,
        ];
        let exact = aggregate(&prices, 255);
        assert!(exact.quality);
        assert_eq!(exact.dispersion_bps, 50);
        prices[2] += 1;
        let just_over = aggregate(&prices, 255);
        assert_eq!(just_over.dispersion_bps, 50);
        assert!(!just_over.quality);
    }

    #[test]
    fn tied_majority_keeps_floor_inclusive() {
        let prices = [1000, 1000, 1000, 1005, 1006, 0, 0, 0];
        let a = aggregate(&prices, 255);
        assert_eq!((a.price, a.survivors), (1000, 4));
        assert!(a.quality);
        assert!(!aggregate(&[1000, 1000, 2000, 0, 0, 0, 0, 0], 255).quality);
        assert_eq!(aggregate(&[1000, 1001, 0, 0, 0, 0, 0, 0], 3).price, 1000);
    }

    #[test]
    fn divergence_and_subset_match_reference_metadata() {
        let prices = [100, 100, 102, 102, 102, 102, 102, 102].map(|v| v * UNIT);
        let all = aggregate(&prices, 255);
        assert_eq!((all.usd_count, all.usdt_count, all.gap_bps), (2, 6, 200));
        assert_eq!(all.price, 102 * UNIT);
        assert!(all.quality);
        let only_usd = aggregate(&prices, 3);
        assert_eq!((only_usd.price, only_usd.gap_bps), (100 * UNIT, 0));
        assert!(!only_usd.quality);
    }

    #[test]
    fn extremes_fit_integer_bounds_and_bad_samples_are_excluded() {
        let edges = [1, 1, MAX_SOURCE, MAX_SOURCE, MAX_SOURCE, MAX_SOURCE, 1, 1];
        assert!(!aggregate(&edges, 255).quality);
        assert_eq!(aggregate(&[MAX_SOURCE; 8], 255).price, MAX_SOURCE);
        assert_eq!(aggregate(&[0; 8], 255).survivors, 0);
        assert_eq!(aggregate(&[u64::MAX; 8], 255).survivors, 0);
    }
}

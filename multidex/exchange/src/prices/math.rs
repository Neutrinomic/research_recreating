//! USD indications in E8 per whole base token. Ledger decimals do not
//! enter the calculation. Zero in a slot means no usable reading.
use candid::Nat;

pub(crate) const SOURCE_LIMIT: u128 = 10u128.pow(23);
const NARROW: u128 = 10u128.pow(14);
// Original source order. Coinbase and CoinGecko are slots 0 and 3.
// The reference labels Kraken USDT despite requesting a USD pair.
const USD: u8 = 0b0000_1001;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Gate {
    pub price: u128,
    pub survivors: u8,
    pub survivor_mask: u8,
    pub quality: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Aggregate {
    pub price: u128,
    pub survivors: u8,
    pub dispersion_bps: u128,
    pub quality: bool,
    pub usd_count: u8,
    pub usdt_count: u8,
    pub gap_bps: u64,
    pub survivor_mask: u8,
}

/// An XRC rate is a Nat64 with its own decimal scale. Even the largest
/// rate at zero decimals fits after scaling. At 28 decimals it is below
/// one E8 atom, so no larger exponent ever needs to be evaluated.
pub(crate) fn anchor_e8(rate: u64, decimals: u32) -> Option<u128> {
    let value = match decimals {
        0..=8 => u128::from(rate) * 10u128.pow(8 - decimals),
        9..=27 => u128::from(rate) / 10u128.pow(decimals - 8),
        _ => return None,
    };
    (value > 0).then_some(value)
}

// Twice the median, including the half-atom for an even population.
fn median2(sorted: &[u128]) -> u128 {
    let n = sorted.len();
    if n == 0 {
        0
    } else {
        sorted[(n - 1) / 2] + sorted[n / 2]
    }
}

#[derive(Default)]
struct Sample {
    sorted: [u128; 8],
    mask: u8,
}

impl Sample {
    fn values(&self) -> &[u128] {
        &self.sorted[..self.mask.count_ones() as usize]
    }

    fn collect(prices: &[u128; 8], slots: u8) -> Self {
        let mut sample = Self::default();
        let mut n = 0;
        for (i, &price) in prices.iter().enumerate() {
            if slots & (1 << i) != 0 && (1..SOURCE_LIMIT).contains(&price) {
                sample.sorted[n] = price;
                sample.mask |= 1 << i;
                n += 1;
            }
        }
        sample.sorted[..n].sort_unstable();
        sample
    }
}

fn group(prices: &[u128; 8], slots: u8) -> Sample {
    let all = Sample::collect(prices, slots);
    let xs = all.values();
    let n = xs.len();
    if n < 3 {
        return all;
    }
    let m2 = median2(xs);
    let mut deviations = [0; 8];
    for (d, &x) in deviations.iter_mut().zip(xs) {
        *d = (2 * x).abs_diff(m2);
    }
    deviations[..n].sort_unstable();
    let mad4 = median2(&deviations[..n]);
    let factor = [0, 0, 0, 1495, 1363, 1206, 1200, 1140, 1129][n];
    // Keep |x-m| <= max(m/200, 2 * 1.4826 * factor/1000 * MAD).
    // Both sides use units of 2 * 10^7 per atom. With MAD < 10^23,
    // even the largest corrected band is below 10^31.
    let band = (m2 * 50_000).max(mad4 * 14_826 * factor);
    let mut kept = 0u8;
    for (i, &x) in prices.iter().enumerate() {
        if all.mask & (1 << i) != 0 && (2 * x).abs_diff(m2) * 10_000_000 <= band {
            kept |= 1 << i;
        }
    }
    if kept == 0 || kept == all.mask {
        all
    } else {
        Sample::collect(prices, kept)
    }
}

// V = n*sum(x²) - sum(x)². With D = n*(n-1)*(2*median)², the
// squared sample dispersion in bps is 400_000_000*V/D. Compare against
// 50² before rounding anything. Integer square root is for display only.
fn dispersion(xs: &[u128], m2: u128, display: bool) -> (bool, u128) {
    let n = xs.len() as u128;
    if n < 2 || (!display && n < 3) || xs[0] == xs[xs.len() - 1] {
        return (n >= 3, 0);
    }
    let sum: u128 = xs.iter().sum();
    if xs[xs.len() - 1] <= NARROW {
        // 4*10^8 * 8² * (10^14)² = 2.56*10^38, below u128::MAX.
        let squares: u128 = xs.iter().map(|x| x * x).sum();
        let v = n * squares - sum * sum;
        let d = n * (n - 1) * m2 * m2;
        let quality = n >= 3 && v * 160_000 <= d;
        let bps = if display {
            (v * 400_000_000 / d).isqrt()
        } else {
            0
        };
        (quality, bps)
    } else {
        // Only the squared terms require widening. The numerator stays
        // below 2.56*10^56. The final square root is less than 10^29.
        let mut squares = Nat::from(0u8).0;
        for &x in xs {
            let value = Nat::from(x).0;
            squares += &value * &value;
        }
        let sum = Nat::from(sum).0;
        let median = Nat::from(m2).0;
        let v = squares * n - &sum * &sum;
        let d = &median * &median * (n * (n - 1));
        let quality = n >= 3 && &v * 160_000u32 <= d;
        let bps = if display {
            let squared = v * 400_000_000u32 / d;
            u128::try_from(squared.sqrt()).expect("bounded E8 dispersion")
        } else {
            0
        };
        (quality, bps)
    }
}

fn pooled(prices: &[u128; 8], display: bool) -> (Gate, u128) {
    // Two USD slots can never meet the three-source override. A gap
    // remains diagnostic even when all six USDT sources disagree with USD.
    let pool = group(prices, u8::MAX);
    let xs = pool.values();
    let m2 = median2(xs);
    let (quality, bps) = dispersion(xs, m2, display);
    let gate = Gate {
        price: m2 / 2,
        survivors: xs.len() as u8,
        survivor_mask: pool.mask,
        quality,
    };
    (gate, bps)
}

/// Updates need only the pooled acceptance decision and the surviving slots.
pub(crate) fn gate(prices: &[u128; 8]) -> Gate {
    pooled(prices, false).0
}

pub(crate) fn aggregate(prices: &[u128; 8]) -> Aggregate {
    let (gate, dispersion_bps) = pooled(prices, true);
    let usd = group(prices, USD);
    let usdt = group(prices, !USD);
    let dollars = median2(usd.values());
    let tether = median2(usdt.values());
    let gap_bps = if dollars == 0 || tether == 0 {
        0
    } else {
        (dollars.abs_diff(tether) * 10_000 / dollars).min(1_000_000_000_000_000) as u64
    };
    Aggregate {
        price: gate.price,
        survivors: gate.survivors,
        dispersion_bps,
        quality: gate.quality,
        usd_count: usd.values().len() as u8,
        usdt_count: usdt.values().len() as u8,
        gap_bps,
        survivor_mask: gate.survivor_mask,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(prices: [u128; 8]) -> Aggregate {
        let a = aggregate(&prices);
        assert_eq!(
            gate(&prices),
            Gate {
                price: a.price,
                survivors: a.survivors,
                survivor_mask: a.survivor_mask,
                quality: a.quality,
            }
        );
        a
    }

    #[test]
    fn original_slots_are_preserved_across_failures_and_trimming() {
        for mask in 0..=u8::MAX {
            let prices = std::array::from_fn(|i| if mask & (1 << i) != 0 { 71 } else { 0 });
            let a = check(prices);
            assert_eq!(a.survivor_mask, mask);
            assert_eq!(u32::from(a.survivors), mask.count_ones());
            assert_eq!(u32::from(a.usd_count), (mask & 0x09).count_ones());
            assert_eq!(u32::from(a.usdt_count), (mask & 0xf6).count_ones());
            assert_eq!(a.quality, mask.count_ones() >= 3);
            assert_eq!(a.gap_bps, 0);
        }
        let m = 10_000_200;
        let mut prices = [m, m, m, 10_050_201, SOURCE_LIMIT, u128::MAX, 0, 0];
        assert_eq!(check(prices).survivor_mask, 0b1111);
        prices[3] += 1;
        assert_eq!(check(prices).survivor_mask, 0b0111);
        assert_eq!(check([SOURCE_LIMIT; 8]), Aggregate::default());
        assert_eq!(check([SOURCE_LIMIT - 1; 8]).price, SOURCE_LIMIT - 1);
    }

    #[test]
    fn sample_quality_uses_exact_fifty_bps_at_both_widths() {
        for m in [2_000_000_000, NARROW, 98 * 10u128.pow(21)] {
            let mut prices = [m - m / 200, m, m + m / 200, 0, 0, 0, 0, 0];
            let a = check(prices);
            assert_eq!((a.price, a.quality, a.dispersion_bps), (m, true, 50));
            prices[2] += 1;
            let b = check(prices);
            assert_eq!((b.price, b.quality, b.dispersion_bps), (m, false, 50));
        }
        let a = check([100, 101, 102, 103, 0, 0, 0, 0]);
        assert_eq!((a.price, a.dispersion_bps), (101, 127));
        // Case 153 of the original floating-point comparison, in venue order.
        let a = check([
            4_017_463_735_093,
            4_018_851_113_368,
            0,
            0,
            0,
            4_028_366_899_578,
            0,
            0,
        ]);
        assert_eq!(
            (a.price, a.quality, a.dispersion_bps),
            (4_018_851_113_368, true, 14)
        );
    }

    #[test]
    fn quote_gap_retains_half_atoms_and_never_switches_a_two_source_group() {
        let mut prices = [101_010_000; 8];
        prices[0] = 100_000_000;
        prices[3] = 100_000_000;
        let a = check(prices);
        assert_eq!(
            (a.gap_bps, a.price, a.survivor_mask),
            (101, 101_010_000, 0xf6)
        );
        prices[3] += 1;
        assert_eq!(check(prices).gap_bps, 100);
        let mut prices = [SOURCE_LIMIT - 1; 8];
        prices[0] = 1;
        prices[3] = 1;
        assert_eq!(check(prices).gap_bps, 1_000_000_000_000_000);
    }

    #[test]
    fn dispersion_survives_extreme_spreads_and_a_small_trimmed_median() {
        for high in [NARROW, NARROW + 1, SOURCE_LIMIT - 1] {
            let a = check([1, high, 1, high, 1, high, 1, high]);
            assert_eq!(
                (a.survivors, a.quality, a.dispersion_bps),
                (8, false, 10_690)
            );
        }
        let hi = SOURCE_LIMIT - 1;
        let a = check([1, 1, SOURCE_LIMIT / 10, hi, hi, 0, 0, 0]);
        assert_eq!((a.price, a.survivors, a.quality), (1, 3, false));
        assert_eq!(a.dispersion_bps, 57_735_026_918_962_576_450_909_104);
    }

    #[test]
    fn anchor_scaling_handles_the_complete_rate_and_decimal_domains() {
        assert_eq!(anchor_e8(0, 0), None);
        assert_eq!(
            anchor_e8(u64::MAX, 0),
            Some(u128::from(u64::MAX) * 100_000_000)
        );
        assert_eq!(anchor_e8(1, 8), Some(1));
        assert_eq!(anchor_e8(19, 9), Some(1));
        assert_eq!(anchor_e8(9, 9), None);
        assert_eq!(anchor_e8(u64::MAX, 27), Some(1));
        assert_eq!(anchor_e8(u64::MAX, 28), None);
        assert_eq!(anchor_e8(u64::MAX, u32::MAX), None);
    }
}

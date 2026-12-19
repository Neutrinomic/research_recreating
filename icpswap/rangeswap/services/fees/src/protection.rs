use crate::{
    SECOND,
    desk::{Command, Policy, Route},
};
use num_bigint::BigUint;
use num_traits::ToPrimitive;

pub fn spot(r: Route, input: u64, left: bool) -> Option<u64> {
    let x =
        (BigUint::from(r.sqrt_hi) << 128usize) + (BigUint::from(r.sqrt_mid) << 64usize) + r.sqrt_lo;
    if x == BigUint::from(0u8) || r.fee_ppm >= 1_000_000 {
        return None;
    }
    let price = &x * &x;
    let q = BigUint::from(1u8) << 192usize;
    let net = BigUint::from(input) * (1_000_000 - r.fee_ppm) / 1_000_000u32;
    (if left {
        net * price / q
    } else {
        net * q / price
    })
    .to_u64()
}

pub fn minimum(c: Command, p: Policy, sampled: u64, now: u64, actual: u64) -> Option<u64> {
    let haircut = match c.choice {
        0 => {
            if sampled == 0
                || sampled > now
                || now - sampled < p.delay.saturating_mul(SECOND)
                || now - sampled > p.max_age.saturating_mul(SECOND)
                || c.reference == 0
                || c.quote as u128 * 10_000 < c.reference as u128 * (10_000 - p.deviation as u128)
            {
                return None;
            }
            p.slippage as u64
        }
        1 if c.value <= 5000 => c.value,
        2 => return Some(c.value),
        _ => return None,
    };
    if actual == 0 || c.quoted_input == 0 || actual > c.quoted_input {
        return None;
    }
    let floor = (c.quote as u128 * (10_000 - haircut as u128) / 10_000) * actual as u128
        / c.quoted_input as u128;
    (floor > 0).then_some(floor as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_age_deviation_and_scaled_dust() {
        let mut c = Command {
            quote: 90,
            reference: 100,
            quoted_input: 96,
            ..Command::default()
        };
        let test = |c, t, n| minimum(c, Policy::default(), SECOND, SECOND + t * SECOND, n);
        assert_eq!(test(c, 86400, 96), Some(85));
        assert_eq!(test(c, 86401, 96), None);
        assert_eq!(test(c, 86400, 1), None);
        c.quote = 89;
        assert_eq!(test(c, 86400, 96), None);
        c.choice = 1;
        c.value = 500;
        assert_eq!(test(c, 86401, 96), Some(84));
        c.choice = 2;
        c.value = 0;
        assert_eq!(test(c, 86401, 96), Some(0));
    }
    #[test]
    fn directed_fee_adjusted_q96_spot_uses_wide_products() {
        let r = Route {
            sqrt_mid: 2u64 << 32,
            fee_ppm: 3000,
            ..Route::default()
        };
        assert_eq!(spot(r, 1000, true), Some(3988));
        assert_eq!(spot(r, 1000, false), Some(249));
        assert_eq!(spot(r, u64::MAX, true), None);
    }
}

#[cfg(test)]
mod coverage {
    use super::*;
    #[test]
    fn full_protection_fixture_with_rounding_and_expiry() {
        let p = Policy::default();
        for age in [0u64, 1799, 1800, 86400, 86401] {
            for quote in [89, 90, 100] {
                for actual in [1, 94, 96] {
                    let c = Command {
                        quote,
                        reference: 100,
                        quoted_input: 96,
                        ..Command::default()
                    };
                    let obtained = minimum(c, p, SECOND, SECOND * (age + 1), actual);
                    let expected = if (1800..=86400).contains(&age) && quote >= 90 && actual > 1 {
                        Some((quote * 95 / 100) * actual / 96)
                    } else {
                        None
                    };
                    assert_eq!(obtained, expected);
                }
            }
        }
    }
}

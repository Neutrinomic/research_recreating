//! Exact SNS voting rewards over (previous_round, final_round]. Each round
//! samples the rate at its end. One supply observation covers the whole event.
use crate::types::{RewardParameters, YEAR};
use num_bigint::BigUint;

const BASIS_POINTS: u64 = 10_000;

/// Transient rational amount in atomic units. Keep the fractional part until
/// each neuron's share is calculated, even when processing multiple pages.
pub(super) struct Budget {
    numerator: BigUint,
    denominator: BigUint,
    available: u64,
}

impl Budget {
    /// Only the whole amount rolls over when the event has no proposals.
    pub(super) fn available(&self) -> u64 {
        self.available
    }

    pub(super) fn share(&self, frozen_power: u128, total_power: u128) -> Result<u64, String> {
        if total_power == 0 || frozen_power > total_power {
            return Err("invalid voting reward shares".into());
        }
        let amount = (&self.numerator * frozen_power) / (&self.denominator * total_power);
        u64::try_from(amount).map_err(|_| "voting reward share overflow".into())
    }
}

/// Sum (transition - i * period)^2 over the round ends before the transition.
/// Reverse the series so every term is positive: r, r + period, ... . The
/// sums of j and j^2 avoid a loop even if a one-second timer misses years.
fn remaining_squares(transition: u64, period: u64, previous: u64, last: u64) -> BigUint {
    // last was clipped to (transition - 1) / period, and last > previous.
    let r = transition - last * period;
    let n = BigUint::from(last - previous);
    let pairs = &n * (last - previous - 1);
    let sum_j_squared = &pairs * (&n * 2u8 - 1u8) / 6u8;
    n * r * r + pairs * r * period + sum_j_squared * period * period
}

pub(super) fn budget(
    p: &RewardParameters,
    previous_round: u64,
    final_round: u64,
    supply: u64,
    carry: u64,
) -> Result<Budget, String> {
    p.validate()?;
    if final_round <= previous_round {
        return Err("no new reward rounds".into());
    }
    let period = p.round_duration_seconds;
    let transition = p.reward_rate_transition_duration_seconds;
    let base = p.final_reward_rate_basis_points;
    let extra = p.initial_reward_rate_basis_points - base;
    let last = final_round.min(transition.saturating_sub(1) / period);

    // The final rate applies to every round. The declining premium applies
    // only before the transition ends. All intermediate widths are bounded
    // by the u64 inputs and the u128 powers, independently of time elapsed.
    let mut rate_sum = BigUint::from(final_round - previous_round) * base;
    let mut denominator = BigUint::from(BASIS_POINTS * YEAR);
    if extra > 0 && last > previous_round {
        let scale = BigUint::from(transition) * transition;
        let squares = remaining_squares(transition, period, previous_round, last);
        rate_sum = rate_sum * &scale + squares * extra;
        denominator *= scale;
    }
    let numerator = rate_sum * period * supply + &denominator * carry;
    let available =
        u64::try_from(&numerator / &denominator).map_err(|_| "voting reward budget overflow")?;
    Ok(Budget {
        numerator,
        denominator,
        available,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn terms(initial: u64, end: u64, span: u64, period: u64) -> RewardParameters {
        RewardParameters {
            initial_reward_rate_basis_points: initial,
            final_reward_rate_basis_points: end,
            reward_rate_transition_duration_seconds: span,
            round_duration_seconds: period,
        }
    }

    #[test]
    fn matches_the_seven_checked_reward_examples() {
        #[derive(serde::Deserialize)]
        struct Example {
            name: String,
            initial_bps: u64,
            final_bps: u64,
            transition_seconds: u64,
            round_seconds: u64,
            previous_round: u64,
            final_round: u64,
            supply_e8s: u64,
            previous_empty_purse_e8s: u64,
            purse_e8s: String,
            frozen_shares: Vec<u128>,
            awards_e8s: Vec<u64>,
            rollover_e8s: u64,
        }
        let data = include_str!("../../design/sns/reward-examples.json");
        let examples: Vec<Example> = serde_json::from_str(data).unwrap();
        assert_eq!(examples.len(), 7);
        for e in examples {
            let p = terms(
                e.initial_bps,
                e.final_bps,
                e.transition_seconds,
                e.round_seconds,
            );
            let event = budget(
                &p,
                e.previous_round,
                e.final_round,
                e.supply_e8s,
                e.previous_empty_purse_e8s,
            )
            .unwrap();
            let (num, den) = e.purse_e8s.split_once('/').unwrap_or((&e.purse_e8s, "1"));
            assert_eq!(
                &event.numerator * den.parse::<u64>().unwrap(),
                &event.denominator * num.parse::<u64>().unwrap(),
                "{}",
                e.name,
            );
            let total = e.frozen_shares.iter().sum();
            let awards: Vec<_> = e
                .frozen_shares
                .into_iter()
                .map(|w| event.share(w, total).unwrap())
                .collect();
            assert_eq!(awards, e.awards_e8s, "{}", e.name);
            assert!(awards.iter().sum::<u64>() <= event.available());
            if total == 0 {
                assert_eq!(event.available(), e.rollover_e8s);
            }
        }
    }

    #[test]
    fn catch_up_equals_direct_round_end_sum() {
        // This small independent calculation also covers transitions that
        // end between rounds, at either boundary, and before the first round.
        for period in [1u64, 3, 5] {
            for span in [0u64, 1, 3, 7, 12, 31] {
                let p = terms(713, 91, span, period);
                let scale = span.max(1).pow(2);
                for previous in 0..10 {
                    for end in previous + 1..=10 {
                        let event = budget(&p, previous, end, BASIS_POINTS * YEAR, 8).unwrap();
                        let rates: u64 = (previous + 1..=end)
                            .map(|i| 91 * scale + 622 * span.saturating_sub(i * period).pow(2))
                            .sum();
                        let expected = 8 * scale + period * rates;
                        assert_eq!(&event.numerator * scale, &event.denominator * expected);
                        assert_eq!(event.share(3, 7).unwrap(), expected * 3 / (scale * 7));
                    }
                }
            }
        }
    }

    #[test]
    fn rounds_only_at_distribution_or_empty_rollover() {
        let p = terms(5_000, 5_000, 0, YEAR);
        // Two half units in a single event make one whole unit.
        assert_eq!(budget(&p, 0, 2, 1, 0).unwrap().available(), 1);
        // The full purse is 1.5. Truncating before scaling by 2/3 loses a unit.
        let event = budget(&p, 0, 1, 3, 0).unwrap();
        assert_eq!(event.available(), 1);
        assert_eq!(event.share(2, 3).unwrap(), 1);
        assert_eq!(event.share(1, 3).unwrap(), 0);
    }

    #[test]
    fn longest_transition_and_large_denominator_are_bounded() {
        // With T = u64::MAX, sum(j^2, 1..T) / T^2 = T/3 - 1/2 + 1/(6T).
        let p = terms(1, 0, u64::MAX, 1);
        let event = budget(&p, 0, u64::MAX, BASIS_POINTS * YEAR, 0).unwrap();
        assert_eq!(event.available(), u64::MAX / 3 - 1);
        assert_eq!(
            event.share(u128::MAX, u128::MAX).unwrap(),
            event.available()
        );
        assert_eq!(event.share(0, u128::MAX).unwrap(), 0);
        assert_eq!(
            budget(&p, u64::MAX - 1, u64::MAX, u64::MAX, 7)
                .unwrap()
                .available(),
            7
        );
    }

    #[test]
    fn invalid_or_unrepresentable_amounts_are_refused() {
        let p = terms(5_000, 5_000, 0, YEAR);
        assert!(budget(&p, 3, 3, 1, 0).is_err());
        assert!(budget(&p, 4, 3, 1, 0).is_err());
        assert!(budget(&p, 0, 1, 2, u64::MAX).is_err());
        assert!(budget(&p, 0, u64::MAX, u64::MAX, 0).is_err());
        assert!(budget(&terms(1, 2, 10, 1), 0, 1, 1, 0).is_err());
        assert!(budget(&terms(1, 0, 10, 0), 0, 1, 1, 0).is_err());
        let event = budget(&p, 0, 2, u64::MAX, 0).unwrap();
        assert_eq!(event.available(), u64::MAX);
        assert!(event.share(0, 0).is_err());
        assert!(event.share(2, 1).is_err());
    }
}

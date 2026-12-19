//! E8 integer rules from VaultMath.mo. The SOL pool does not lend in this
//! build. NAV never exceeds holdings, so all unreserved LP is liquid.
use super::{Data, UNIT};

type Amount = Result<u64, u8>;

pub(super) fn ratio(a: u64, b: u64, denominator: u64) -> Amount {
    if denominator == 0 {
        return Err(17);
    }
    ((a as u128 * b as u128) / denominator as u128)
        .try_into()
        .map_err(|_| 5)
}

pub(super) fn basket(mark: u64, cash: u64, sol: u64) -> Amount {
    cash.checked_add(ratio(sol, mark, UNIT)?).ok_or(5)
}

#[derive(Clone, Copy)]
pub(super) struct Pool {
    pub cash: u64,
    pub sol_value: u64,
    pub assets: u64,
    pub nav: u64,
    pub supply: u64,
}

impl Pool {
    pub fn from_state(d: &Data) -> Result<Self, u8> {
        let cash = d.markets[0].vault;
        let sol_value = ratio(d.vault.sol, d.markets[0].mark, UNIT)?;
        let assets = cash.checked_add(sol_value).ok_or(5)?;
        Ok(Self {
            cash,
            sol_value,
            assets,
            nav: assets.saturating_sub(d.insurance.arrears),
            supply: d.vault.supply,
        })
    }

    pub fn multiplier(self, is_cash: bool, leg: u64, total: u64) -> u64 {
        // At genesis ownerless balances are swept, after clearing arrears.
        if self.supply == 0 || self.nav == 0 {
            return UNIT;
        }
        let held = if is_cash { self.cash } else { self.sol_value };
        let target = if is_cash { UNIT / 2 } else { UNIT / 8 } as u128;
        let midpoint = (held as u128 + (leg / 2) as u128) * UNIT as u128
            / (self.nav as u128 + (total / 2) as u128);
        fee_multiplier(midpoint, target)
    }

    fn leg_value(self, is_cash: bool, leg: u64, total: u64) -> Amount {
        if leg == 0 {
            return Ok(0);
        }
        let held = if is_cash { self.cash } else { self.sol_value } as u128;
        let (num, den) = if is_cash { (3, 4) } else { (5, 16) };
        let after = self.nav as u128 + total as u128;
        // Worsening AND strictly above cap. Equality remains admissible.
        if leg as u128 * self.nav as u128 > held * total as u128
            && (held + leg as u128) * den > after * num
        {
            return Err(14);
        }
        ratio(leg, self.multiplier(is_cash, leg, total), UNIT)
    }

    pub fn mint(self, cash: u64, sol_value: u64, spend_all: bool) -> Amount {
        let gross = cash.checked_add(sol_value).ok_or(5)?;
        if self.supply == 0 {
            if gross < 1000 * UNIT {
                return Err(5);
            }
            return mint_amount(gross, 0, 0);
        }
        if self.nav == 0 {
            return Err(17);
        }
        if gross < 10 * UNIT && !spend_all {
            return Err(5);
        }
        let effective = self
            .leg_value(true, cash, gross)?
            .checked_add(self.leg_value(false, sol_value, gross)?)
            .ok_or(5)?;
        mint_amount(effective, self.supply, self.nav)
    }

    /// The caller and aggregate locks are both zero on the current
    /// simulator. The general formula is tested at the loan boundary too.
    pub fn liquidity(self, balance: u64, lock: u64, total_lock: u64) -> (u64, u64) {
        let own = balance.saturating_sub(lock);
        let all = self.supply.saturating_sub(total_lock);
        if own == 0 || all == 0 || own > all {
            return (0, 0);
        }
        let max_shares = if self.nav <= self.assets {
            own
        } else {
            // x·N·(S−K) ≤ u·H·S
            floor_ratio(own, [own, self.assets, self.supply, 1], [self.nav, all, 1])
        };
        (max_shares, net_share(self.assets, own, all))
    }

    pub fn lock_after_exit(self, balance: u64, lock: u64, total_lock: u64, burn: u64) -> u64 {
        let remaining = balance.saturating_sub(burn);
        if remaining == 0 || self.assets == 0 || self.supply == 0 {
            return 0;
        }
        if self.nav <= self.assets {
            return lock.min(remaining);
        }
        // Round up the claim and cap it before adding any incremental lock.
        let numerator = [self.supply.saturating_sub(total_lock), burn, self.nav, 1];
        let floor = floor_ratio(balance, numerator, [self.supply, self.assets, 1]);
        let exact = product([floor, self.supply, self.assets, 1]) == product(numerator);
        let claim = floor.saturating_add(u64::from(!exact));
        remaining.min(lock.saturating_add(claim.saturating_sub(burn)))
    }

    pub fn payout(self, held: u64, burn: u64) -> Amount {
        if self.supply == 0 || self.assets == 0 || self.nav == 0 {
            return Err(17);
        }
        if burn > self.supply
            || burn as u128 * self.nav as u128 > self.supply as u128 * self.assets as u128
        {
            return Err(5);
        }
        if self.assets == self.nav {
            return Ok(net_share(held, burn, self.supply));
        }
        // No interim rounding of either entitlement or fee.
        Ok(floor_ratio(
            held,
            [held, burn, self.nav, 9960],
            [self.supply, self.assets, 10_000],
        ))
    }
}

pub(super) fn fee_multiplier(midpoint: u128, target: u128) -> u64 {
    if target == 0 {
        return UNIT;
    }
    let unit = UNIT as u128;
    // Saturate before squaring when arrears make the ratio very large.
    let excess = midpoint.saturating_sub(target).min(target);
    let gap = (excess * unit).div_ceil(target);
    let gap_sq = (gap * gap).div_ceil(unit);
    UNIT - gap_sq.div_ceil(10) as u64
}

pub(super) fn mint_amount(effective: u64, supply: u64, nav: u64) -> Amount {
    if supply == 0 {
        return Ok(effective);
    }
    // Virtual offsets are one whole LP and one whole ICPUSD.
    let numerator = (effective as u128)
        .checked_mul(supply as u128 + UNIT as u128)
        .ok_or(5u8)?;
    let shares = (numerator / (nav as u128 + UNIT as u128))
        .try_into()
        .map_err(|_| 5u8)?;
    if shares == 0 { Err(5) } else { Ok(shares) }
}

fn net_share(held: u64, portion: u64, total: u64) -> u64 {
    // Split whole 10,000s and their remainder before scaling to fit u128.
    let product = held as u128 * portion as u128;
    let net = product / 10_000 * 9960 + (product % 10_000) * 9960 / 10_000;
    (net / total as u128) as u64
}

/// Largest integer at or below limit satisfying the exact product inequality.
/// At most 64 comparisons, including with near-maximum ledger values.
fn floor_ratio(limit: u64, numerator: [u64; 4], denom: [u64; 3]) -> u64 {
    let n = product(numerator);
    let [a, b, c] = denom;
    let (mut lo, mut hi) = (0, limit);
    while lo < hi {
        let mid = lo + (hi - lo).div_ceil(2);
        if product([mid, a, b, c]) <= n {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    lo
}

/// Four u64 factors fit in four big-endian limbs, ordered lexicographically.
fn product(factors: [u64; 4]) -> [u64; 4] {
    let mut limbs = [0, 0, 0, 1];
    for factor in factors {
        let mut carry = 0u128;
        for limb in limbs.iter_mut().rev() {
            let n = *limb as u128 * factor as u128 + carry;
            *limb = n as u64;
            carry = n >> 64;
        }
    }
    limbs
}

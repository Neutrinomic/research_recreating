//! Native ledger units. The quote token scale cancels six decimal places
//! from the E8 price. Never round a per-base price to a quote atom first.
use super::{ASSETS, BUY, DECIMALS, PRICE, SELL};

pub(super) const MAX_AMOUNT: u128 = 10u128.pow(28);

/// Return floor(a*b/d) and whether a ceiling needs one additional atom.
/// A ckETH amount times an E8 price can overflow u128 even when the quote
/// result fits. Inverse pricing can also have a full-width E8 divisor.
pub(super) fn scaled(a: u128, b: u128, d: u128) -> Result<(u128, bool), u8> {
    if d == 0 {
        return Err(5);
    }
    if let Some(n) = a.checked_mul(b) {
        return Ok((n / d, n % d != 0));
    }
    let (a_q, a_r) = (a / d, a % d);
    let (mut q, mut r) = (0u128, 0u128);
    for shift in (0..(u128::BITS - b.leading_zeros())).rev() {
        let bit = (b >> shift) & 1;
        // Reduce each addition separately for divisors too large for 3d.
        // Both addends are strictly below d, so at most one carry per sum.
        let carry = if d <= u128::MAX / 3 {
            r = r * 2 + bit * a_r;
            let carry = r / d;
            r %= d;
            carry
        } else {
            let mut carry = 0;
            for x in [r, bit * a_r] {
                if r >= d - x {
                    r -= d - x;
                    carry += 1;
                } else {
                    r += x;
                }
            }
            carry
        };
        q = q
            .checked_mul(2)
            .and_then(|v| v.checked_add(bit * a_q))
            .and_then(|v| v.checked_add(carry))
            .ok_or(5u8)?;
    }
    Ok((q, r != 0))
}

pub(super) fn scale(asset: u8) -> Result<u128, u8> {
    if asset == 0 || asset as usize >= ASSETS {
        return Err(2);
    }
    let base_decimals = DECIMALS[asset as usize];
    Ok(PRICE * 10u128.pow(u32::from(base_decimals - DECIMALS[0])))
}

pub(super) fn cost(asset: u8, amount: u128, price: u128) -> Result<(u128, bool), u8> {
    scaled(amount, price, scale(asset)?)
}

/// Two distinct floors. Size FOK at the reviewed cap and a partial
/// purchase's last slice at its actual maker price.
pub(super) fn affordable(asset: u8, cash: u128, price: u128) -> Result<u128, u8> {
    let gross = cash.checked_mul(1000).ok_or(5u8)? / 1001;
    Ok(scaled(gross, scale(asset)?, price)?.0)
}

pub(super) fn hold(asset: u8, side: u8, amount: u128, price: u128) -> Result<u128, u8> {
    if side == SELL {
        return Ok(amount);
    }
    let (floor, round) = cost(asset, amount, price)?;
    let ceiling = floor.checked_add(u128::from(round)).ok_or(5u8)?;
    ceiling.checked_add(ceiling.div_ceil(1000)).ok_or(5)
}

pub(super) fn admit(asset: u8, side: u8, amount: u128, price: u128) -> Result<u128, u8> {
    if side > SELL || amount == 0 || amount > MAX_AMOUNT || price == 0 {
        return Err(5);
    }
    if !(1..=MAX_AMOUNT).contains(&cost(asset, amount, price)?.0) {
        return Err(5);
    }
    let value = hold(asset, side, amount, price)?;
    if side == BUY && value > MAX_AMOUNT {
        return Err(5);
    }
    Ok(value)
}

/// (maker fee, taker fee, vault, treasury), in quote atoms per fill.
pub(super) fn fees(gross: u128) -> (u128, u128, u128, u128) {
    let maker = gross / 2000;
    let taker = gross / 1000;
    let vault = (maker + taker) / 2;
    (maker, taker, vault, maker + taker - vault)
}

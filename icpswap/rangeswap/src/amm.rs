//! Concentrated liquidity on the full ICPSwap tick domain. The sorted tick
//! table is the set of initialized bits. Even between two stored ticks the
//! swap must round at every 256-bit word boundary with active liquidity.
//! Prices and fee growth use little-endian 64-bit limbs.

use cdk_rsx_engine_nyxus::NyxusData;
use num_bigint::BigUint;
use num_traits::ToPrimitive;

pub type Price = [u64; 3];
pub type Growth = [u64; 4];
pub const MAX_TICKS: usize = 128;
pub const MAX_TICK: i32 = 887_272;
pub const MIN_TICK: i32 = -MAX_TICK;
const Q: u128 = 1 << 96;
const PPM: u128 = 1_000_000;
const LEFT_LIMIT: Price = [4_295_128_740, 0, 0];
const RIGHT_LIMIT: Price = [0x5d951d5263988d25, 0xefd1fc6a50648849, 0xfffd8963];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, NyxusData)]
#[repr(C)]
pub struct Tick {
    pub id: i32,
    pub gross: u128,
    pub net: i128,
    pub outside: [Growth; 2],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, NyxusData)]
#[repr(C)]
pub struct Market {
    pub sqrt: Price,
    pub tick: i32,
    pub growth0: Growth,
    pub growth1: Growth,
    pub wraps: [u64; 2],
    pub active: u128,
    pub spacing: i32,
    pub fee_ppm: u32,
    count: u16,
    table: [Tick; MAX_TICKS],
}

impl Default for Market {
    fn default() -> Self {
        Self {
            sqrt: [0; 3],
            tick: 0,
            growth0: [0; 4],
            growth1: [0; 4],
            wraps: [0; 2],
            active: 0,
            spacing: 0,
            fee_ppm: 0,
            count: 0,
            table: [Tick::default(); MAX_TICKS],
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Fill {
    pub next: Market,
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
}

fn wide<const N: usize>(words: [u64; N]) -> BigUint {
    words
        .into_iter()
        .rev()
        .fold(BigUint::default(), |n, word| (n << 64usize) + word)
}

fn price_words(n: &BigUint) -> Option<Price> {
    if n.bits() > 160 {
        return None;
    }
    let mut digits = n.iter_u64_digits();
    Some(std::array::from_fn(|_| digits.next().unwrap_or_default()))
}

fn words(x: u128) -> Price {
    [x as u64, (x >> 64) as u64, 0]
}

// Q128.128 lookup in TickMath.mo. Each multiplication truncates before
// applying the next factor. Invert only after all set bits.
fn ratio(tick: i32) -> Option<BigUint> {
    const FACTORS: [u128; 20] = [
        0xfffcb933bd6fad37aa2d162d1a594001,
        0xfff97272373d413259a46990580e213a,
        0xfff2e50f5f656932ef12357cf3c7fdcc,
        0xffe5caca7e10e4e61c3624eaa0941cd0,
        0xffcb9843d60f6159c9db58835c926644,
        0xff973b41fa98c081472e6896dfb254c0,
        0xff2ea16466c96a3843ec78b326b52861,
        0xfe5dee046a99a2a811c461f1969c3053,
        0xfcbe86c7900a88aedcffc83b479aa3a4,
        0xf987a7253ac413176f2b074cf7815e54,
        0xf3392b0822b70005940c7a398e4b70f3,
        0xe7159475a2c29b7443b29c7fa6e889d9,
        0xd097f3bdfd2022b8845ad8f792aa5825,
        0xa9f746462d870fdf8a65dc1f90e061e5,
        0x70d869a156d2a1b890bb3df62baf32f7,
        0x31be135f97d08fd981231505542fcfa6,
        0x9aa508b5b7a84e1c677de54f3e99bc9,
        0x5d6af8dedb81196699c329225ee604,
        0x2216e584f5fa1ea926041bedfe98,
        0x48a170391f7dc42444e8fa2,
    ];
    if !(MIN_TICK..=MAX_TICK).contains(&tick) {
        return None;
    }
    let mut bits = tick.unsigned_abs();
    let mut r = BigUint::from(1u8) << 128usize;
    while bits != 0 {
        r = (r * FACTORS[bits.trailing_zeros() as usize]) >> 128usize;
        bits &= bits - 1;
    }
    if tick > 0 {
        r = ((BigUint::from(1u8) << 256usize) - 1u8) / r;
    }
    Some((r + u32::MAX) >> 32usize)
}

pub fn price_at(tick: i32) -> Option<Price> {
    price_words(&ratio(tick)?)
}

pub fn tick_at(sqrt: Price) -> Option<i32> {
    let n = wide(sqrt);
    if n < BigUint::from(LEFT_LIMIT[0] - 1) || n > wide(RIGHT_LIMIT) {
        return None;
    }
    let (mut lo, mut hi) = (MIN_TICK, MAX_TICK);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if ratio(mid)? <= n { lo = mid } else { hi = mid }
    }
    Some(lo)
}

fn settings(spacing: i32, fee_ppm: u32) -> bool {
    (1..=MAX_TICK).contains(&spacing) && u128::from(fee_ppm) < PPM
}

pub fn empty(sqrt: Price, spacing: i32, fee_ppm: u32) -> Option<Market> {
    if !settings(spacing, fee_ppm) {
        return None;
    }
    Some(Market {
        sqrt,
        tick: tick_at(sqrt)?,
        spacing,
        fee_ppm,
        ..Market::default()
    })
}

/// The local fixture's permanent position is explicitly seeded. Supplying
/// 2,996 atoms on both sides through a mint creates slightly more liquidity.
#[cfg(any(feature = "local-fixtures", test))]
pub fn initial() -> Market {
    let mut m = Market {
        sqrt: words(Q),
        spacing: 60,
        fee_ppm: 3000,
        ..Market::default()
    };
    change(&mut m, -60, 60, 1_000_000, true).expect("fixed fixture fits in an empty market");
    m
}

impl Market {
    pub fn ticks(&self) -> &[Tick] {
        &self.table[..self.count as usize]
    }

    fn index(&self, id: i32) -> Result<usize, usize> {
        self.ticks().binary_search_by_key(&id, |t| t.id)
    }

    pub fn max_per_tick(&self) -> Option<u128> {
        if !settings(self.spacing, self.fee_ppm) {
            return None;
        }
        let count = 2 * (MAX_TICK / self.spacing) + 1;
        Some(u128::MAX / count as u128)
    }

    fn valid_range(&self, lower: i32, upper: i32) -> bool {
        settings(self.spacing, self.fee_ppm)
            && lower < upper
            && lower >= MIN_TICK
            && upper <= MAX_TICK
            && lower % self.spacing == 0
            && upper % self.spacing == 0
    }

    fn update_tick(&self, id: i32, delta: i128, upper: bool) -> Option<Tick> {
        let mut tick = match self.index(id) {
            Ok(i) => self.table[i],
            Err(_) => Tick {
                id,
                outside: if id <= self.tick {
                    [self.growth0, self.growth1]
                } else {
                    [[0; 4]; 2]
                },
                ..Tick::default()
            },
        };
        tick.gross = tick.gross.checked_add_signed(delta)?;
        if tick.gross > self.max_per_tick()? {
            return None;
        }
        tick.net = if upper {
            tick.net.checked_sub(delta)?
        } else {
            tick.net.checked_add(delta)?
        };
        if tick.net.unsigned_abs() > tick.gross {
            return None;
        }
        Some(tick)
    }

    // Capacity and both post-change boundaries were checked before the first write.
    fn apply_tick(&mut self, tick: Tick) {
        let n = self.count as usize;
        match self.index(tick.id) {
            Ok(i) if tick.gross == 0 => {
                self.table.copy_within(i + 1..n, i);
                self.table[n - 1] = Tick::default();
                self.count -= 1;
            }
            Ok(i) => self.table[i] = tick,
            Err(i) => {
                self.table.copy_within(i..n, i + 1);
                self.table[i] = tick;
                self.count += 1;
            }
        }
    }
}

/// Apply a validated position delta. The caller verifies ownership and the
/// remaining position size. A refused change leaves both boundaries intact.
pub fn change(m: &mut Market, lower: i32, upper: i32, liquidity: u128, add: bool) -> Option<()> {
    if liquidity == 0 || !m.valid_range(lower, upper) {
        return None;
    }
    let n = i128::try_from(liquidity).ok()?;
    let delta = if add { n } else { -n };
    let a = m.update_tick(lower, delta, false)?;
    let b = m.update_tick(upper, delta, true)?;
    let new_ticks = usize::from(m.index(lower).is_err()) + usize::from(m.index(upper).is_err());
    if m.ticks().len() + new_ticks > MAX_TICKS {
        return None;
    }
    if (lower..upper).contains(&m.tick) {
        m.active = m.active.checked_add_signed(delta)?;
    }
    m.apply_tick(a);
    m.apply_tick(b);
    Some(())
}

// Inside/outside growth and position deltas use arithmetic modulo 2^256.
fn difference(mut current: Growth, previous: Growth) -> Growth {
    let mut borrow = false;
    for (a, b) in current.iter_mut().zip(previous) {
        let (x, b1) = a.overflowing_sub(b);
        let (y, b2) = x.overflowing_sub(u64::from(borrow));
        *a = y;
        borrow = b1 || b2;
    }
    current
}

/// Both boundaries must be initialized. Snapshot after a mint and before
/// the last burn removes either boundary.
pub fn inside(m: &Market, lower: i32, upper: i32) -> Option<[Growth; 2]> {
    if !m.valid_range(lower, upper) {
        return None;
    }
    let a = m.table[m.index(lower).ok()?].outside;
    let b = m.table[m.index(upper).ok()?].outside;
    let mut result = [m.growth0, m.growth1];
    for i in 0..2 {
        let g = result[i];
        let below = if m.tick >= lower {
            a[i]
        } else {
            difference(g, a[i])
        };
        let above = if m.tick < upper {
            b[i]
        } else {
            difference(g, b[i])
        };
        result[i] = difference(difference(g, below), above);
    }
    Some(result)
}

pub fn earned(before: Growth, now: Growth, liquidity: u128) -> Option<u64> {
    ((wide(difference(now, before)) * liquidity) >> 128usize).to_u64()
}

fn divide(n: BigUint, d: BigUint, round_up: bool) -> BigUint {
    if round_up { (n + &d - 1u8) / d } else { n / d }
}

fn delta(a: &BigUint, b: &BigUint, liquidity: u128, token0: bool, round_up: bool) -> BigUint {
    let distance = if a < b { b - a } else { a - b };
    let scaled = distance * liquidity;
    if token0 {
        divide(scaled << 96usize, a * b, round_up)
    } else {
        divide(scaled, BigUint::from(Q), round_up)
    }
}

fn bounds(m: &Market, lower: i32, upper: i32) -> Option<(BigUint, BigUint, BigUint)> {
    if !m.valid_range(lower, upper) {
        return None;
    }
    let a = ratio(lower)?;
    let b = ratio(upper)?;
    let x = wide(m.sqrt).clamp(a.clone(), b.clone());
    Some((a, x, b))
}

/// LiquidityAmounts first truncates the token0 price product at Q96.
/// Each candidate must fit uint128 before taking the smaller of the two.
pub fn liquidity(m: &Market, lower: i32, upper: i32, desired: [u64; 2]) -> Option<u128> {
    let (a, x, b) = bounds(m, lower, upper)?;
    let mut maximum = u128::MAX;
    if x < b {
        let intermediate = (&x * &b) >> 96usize;
        maximum = (intermediate * desired[0] / (b - &x)).to_u128()?;
    }
    if x > a {
        let l1 = ((BigUint::from(desired[1]) << 96usize) / (x - a)).to_u128()?;
        maximum = maximum.min(l1);
    }
    Some(maximum)
}

pub fn amounts(
    m: &Market,
    lower: i32,
    upper: i32,
    liquidity: u128,
    round_up: bool,
) -> Option<[u64; 2]> {
    let (a, x, b) = bounds(m, lower, upper)?;
    Some([
        delta(&x, &b, liquidity, true, round_up).to_u64()?,
        delta(&a, &x, liquidity, false, round_up).to_u64()?,
    ])
}

impl Market {
    // When liquidity is zero, every uninitialized word contributes zero to
    // every amount. Skip straight to the next stored tick or clipped limit.
    fn next_boundary(&self, left: bool) -> (i32, Option<usize>) {
        let ticks = self.ticks();
        let k = ticks.partition_point(|t| t.id <= self.tick);
        let edge = if left {
            k.checked_sub(1)
        } else {
            (k < ticks.len()).then_some(k)
        };
        let c = self.tick.div_euclid(self.spacing);
        let word_end = if left {
            c.div_euclid(256) * 256
        } else {
            (c + 1).div_euclid(256) * 256 + 255
        };
        let boundary = (word_end * self.spacing).clamp(MIN_TICK, MAX_TICK);
        if let Some(i) = edge {
            let id = ticks[i].id;
            if self.active == 0 || (if left { id >= boundary } else { id <= boundary }) {
                return (id, Some(i));
            }
        }
        let limit = if left { MIN_TICK } else { MAX_TICK };
        (if self.active == 0 { limit } else { boundary }, None)
    }

    fn cross(&mut self, i: usize, left: bool) -> Option<()> {
        let t = &mut self.table[i];
        let delta = if left { t.net.checked_neg()? } else { t.net };
        self.active = self.active.checked_add_signed(delta)?;
        t.outside[0] = difference(self.growth0, t.outside[0]);
        t.outside[1] = difference(self.growth1, t.outside[1]);
        Some(())
    }

    fn accrue(&mut self, left: bool, fee: u64) -> Option<()> {
        // Divide each step independently. Even at liquidity 1 the increment
        // is smaller than 2^192, so a step can cross at most one wrap.
        let increment = (BigUint::from(fee) << 128usize) / self.active;
        let mut add = increment.iter_u64_digits();
        let growth = if left {
            &mut self.growth0
        } else {
            &mut self.growth1
        };
        let mut carry = 0u128;
        for word in growth {
            let sum = u128::from(*word) + u128::from(add.next().unwrap_or(0)) + carry;
            *word = sum as u64;
            carry = sum >> 64;
        }
        let wraps = &mut self.wraps[usize::from(!left)];
        *wraps = wraps.checked_add(carry as u64)?;
        Some(())
    }
}

// Uses the same fallback as SqrtPriceMath when the amount0 product or
// denominator cannot be represented in 256 bits. The current u64 request
// interface cannot hit this branch; wide vectors exercise it independently.
fn next_price(x: &BigUint, l: u128, usable: u128, left: bool) -> BigUint {
    if !left {
        return x + ((BigUint::from(usable) << 96usize) / l);
    }
    let lq = BigUint::from(l) << 96usize;
    let d = &lq + x * usable;
    if d.bits() > 256 {
        divide(lq.clone(), &lq / x + usable, true)
    } else {
        divide(lq * x, d, true)
    }
}

struct Step {
    price: BigUint,
    paid: u64,
    fee: u64,
    gross: u64,
}

fn step(m: &Market, x: &BigUint, target: BigUint, left: bool, remaining: u64) -> Option<Step> {
    if (left && *x < target) || (!left && *x > target) {
        return None;
    }
    if m.active == 0 || x == &target {
        return Some(Step {
            price: target,
            paid: 0,
            fee: 0,
            gross: 0,
        });
    }
    let rate = u128::from(m.fee_ppm);
    let usable = u128::from(remaining) * (PPM - rate) / PPM;
    // Keep the full-width amount required at the target. An unreachable
    // target still permits a valid fill within the user's smaller budget.
    let required = delta(x, &target, m.active, left, true);
    let (price, paid, fee) = if required <= BigUint::from(usable) {
        let input = required.to_u64()?;
        let fee = u64::try_from((u128::from(input) * rate).div_ceil(PPM - rate)).ok()?;
        (target, input.checked_add(fee)?, fee)
    } else {
        let price = next_price(x, m.active, usable, left);
        if (left && (price < target || price > *x)) || (!left && (price > target || price < *x)) {
            return None;
        }
        let input = delta(x, &price, m.active, left, true)
            .min(BigUint::from(remaining))
            .to_u64()?;
        (price, remaining, remaining - input)
    };
    let gross = delta(x, &price, m.active, !left, false).to_u64()?;
    Some(Step {
        price,
        paid,
        fee,
        gross,
    })
}

/// Simulate the effective execution, including traversal through empty gaps.
/// The caller commits the returned image only after enforcing its fill terms.
mod indexed;
pub(crate) use indexed::{Indexed, Move, TICK_CAP};

pub fn quote(m: Market, zero_for_one: bool, amount: u64) -> Option<Fill> {
    simulate(m, zero_for_one, amount, MAX_TICKS, |_, _| {}, |_| {})
}

// Share the C9 arithmetic, including word endpoint rounding. A search
// callback may load the next initialized tick from an external ordered
// table. Crossed ticks are recorded only in the transient candidate.
fn simulate(
    mut m: Market,
    zero_for_one: bool,
    amount: u64,
    ceiling: usize,
    mut load: impl FnMut(&mut Market, bool),
    mut crossing: impl FnMut(Tick),
) -> Option<Fill> {
    if amount == 0 || !settings(m.spacing, m.fee_ppm) || !(MIN_TICK..MAX_TICK).contains(&m.tick) {
        return None;
    }
    let left = zero_for_one;
    let limit = wide(if left { LEFT_LIMIT } else { RIGHT_LIMIT });
    let mut x = wide(m.sqrt);
    // Exact crossings to the left may place x at the inclusive upper bound.
    if (left && x <= limit) || (!left && x >= limit) || x < ratio(m.tick)? || x > ratio(m.tick + 1)?
    {
        return None;
    }
    let (mut used, mut fee, mut gross) = (0u64, 0u64, 0u64);
    // Each nonterminal step passes one initialized boundary or one word
    // endpoint. At spacing 1 the domain spans at most this many words.
    let mut budget = ceiling + (2 * MAX_TICK as usize) / 256 + 3;
    while used < amount && x != limit {
        budget = budget.checked_sub(1)?;
        load(&mut m, left);
        let (boundary, idx) = m.next_boundary(left);
        let edge = ratio(boundary)?;
        let target = if left {
            edge.clone().max(limit.clone())
        } else {
            edge.clone().min(limit.clone())
        };
        let s = step(&m, &x, target, left, amount - used)?;
        used = used.checked_add(s.paid)?;
        gross = gross.checked_add(s.gross)?;
        fee = fee.checked_add(s.fee)?;
        if s.fee != 0 {
            m.accrue(left, s.fee)?;
        }
        if s.price == edge {
            if let Some(i) = idx {
                m.cross(i, left)?;
                crossing(m.table[i]);
            }
            m.tick = boundary - i32::from(left);
        } else if s.price != x {
            m.tick = tick_at(price_words(&s.price)?)?;
        }
        x = s.price;
    }
    if gross == 0 || used == 0 || used > amount {
        return None;
    }
    m.sqrt = price_words(&x)?;
    Some(Fill {
        next: m,
        used,
        fee,
        gross,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const LOWER: u128 = 78_990_846_045_029_531_151_608_375_686;
    const UPPER: u128 = 79_466_191_966_197_645_195_421_774_833;

    fn growth(value: u128) -> [u64; 4] {
        [value as u64, (value >> 64) as u64, 0, 0]
    }

    #[test]
    fn inverse_tick_is_the_left_end_of_each_price_interval() {
        assert_eq!(price_at(-60), Some(words(LOWER)));
        assert_eq!(price_at(0), Some(words(Q)));
        assert_eq!(price_at(60), Some(words(UPPER)));
        for t in -60..=60 {
            let x = price_at(t).unwrap();
            assert_eq!(tick_at(x), Some(t));
            if t > -60 {
                assert_eq!(tick_at(price_words(&(wide(x) - 1u8)).unwrap()), Some(t - 1));
            }
        }
        assert_eq!(tick_at(words(LOWER - 1)), Some(-61));
        assert_eq!(tick_at(words(UPPER + 1)), Some(60));
        assert_eq!(price_at(MIN_TICK), Some([4295128739, 0, 0]));
        assert_eq!(tick_at([4295128738, 0, 0]), None);
        assert_eq!(tick_at([4295128739, 0, 0]), Some(MIN_TICK));
        assert_eq!(tick_at(price_at(MAX_TICK).unwrap()), None);
        assert_eq!(tick_at(RIGHT_LIMIT), Some(MAX_TICK - 1));
        assert_eq!(wide(price_at(MAX_TICK).unwrap()), wide(RIGHT_LIMIT) + 1u8);
        for tick in [
            -887271, -250000, -15361, -65535, -184, 181, 30000, 260000, 640000, 887271,
        ] {
            let price = price_at(tick).unwrap();
            assert_eq!(tick_at(price), Some(tick));
            assert_eq!(
                tick_at(price_words(&(wide(price) - 1u8)).unwrap()),
                Some(tick - 1)
            );
        }
    }

    #[test]
    fn a3_exact_inputs_match_the_saved_vectors() {
        let earned = growth(1_020_847_100_762_815_390_390_123_822_295_304);
        for (left, price, tick) in [
            (true, 79_149_250_711_305_166_342_700_278_159, -20),
            (false, 79_307_152_992_291_059_138_124_713_654, 19),
        ] {
            let f = quote(initial(), left, 1_000).unwrap();
            assert_eq!((f.used, f.fee, f.gross), (1_000, 3, 996));
            assert_eq!((f.next.sqrt, f.next.tick), (words(price), tick));
            assert_eq!(f.next.growth0, if left { earned } else { [0; 4] });
            assert_eq!(f.next.growth1, if left { [0; 4] } else { earned });
        }
    }

    #[test]
    fn a4_exact_edge_vs_residual_and_reentry() {
        let earned = growth(3_402_823_669_209_384_634_633_746_074_317_682);
        for (left, edge, tick, limit, limit_tick) in [
            (true, LOWER, -61, LEFT_LIMIT, -887272),
            (false, UPPER, 60, RIGHT_LIMIT, 887271),
        ] {
            let exact = quote(initial(), left, 3_015).unwrap();
            assert_eq!((exact.used, exact.fee, exact.gross), (3_015, 10, 2_995));
            assert_eq!((exact.next.sqrt, exact.next.tick), (words(edge), tick));
            assert_eq!(exact.next.growth0, if left { earned } else { [0; 4] });
            assert_eq!(exact.next.growth1, if left { [0; 4] } else { earned });
            assert_eq!(quote(exact.next, left, 10), None);
            let back = quote(exact.next, !left, 1_000).unwrap();
            assert_eq!((back.used, back.fee, back.gross), (1_000, 3, 1_001));
            for requested in [3_016, 3_017, 4_000, u64::MAX] {
                let f = quote(initial(), left, requested).unwrap();
                assert_eq!((f.used, f.fee, f.gross), (3_015, 10, 2_995));
                assert_eq!((f.next.sqrt, f.next.tick), (limit, limit_tick));
                assert_eq!(f.next.growth0, exact.next.growth0);
                assert_eq!(f.next.growth1, exact.next.growth1);
                assert_eq!(quote(f.next, left, 10), None);
                assert_eq!(quote(f.next, !left, 1_000), Some(back));
            }
        }
    }

    #[test]
    fn reverse_from_above_zero_rounds_each_word_separately() {
        let up = quote(initial(), false, 1_000).unwrap().next;
        let exact = quote(up, true, 1_000).unwrap();
        assert_eq!((exact.next.sqrt, exact.next.tick), (words(Q), -1));
        assert_eq!((exact.gross, exact.fee), (996, 3));
        let down = quote(up, true, 3_015).unwrap();
        assert_eq!((down.used, down.gross, down.fee), (3_015, 2_999, 10));
        assert_eq!(
            down.next.sqrt,
            words(79_069_391_176_781_360_621_416_146_714)
        );
        assert_eq!(down.next.growth1, up.growth1);
        // floor(3 H / L) + floor(7 H / L) is one less than floor(10 H / L).
        assert_eq!(
            down.next.growth0,
            growth(3_402_823_669_209_384_634_633_746_074_317_681)
        );
        let split = quote(exact.next, true, 2_015).unwrap();
        assert_eq!(split.next, down.next);
        assert_eq!(exact.gross + split.gross, down.gross);
    }

    #[test]
    fn zero_output_invalid_state_and_overflow_have_no_execution() {
        for left in [false, true] {
            for amount in 0..=2 {
                assert_eq!(quote(initial(), left, amount), None);
            }
            assert_eq!(quote(Market::default(), left, 1_000), None);
        }
        let full = Market {
            growth0: [u64::MAX; 4],
            wraps: [u64::MAX, 0],
            ..initial()
        };
        assert_eq!(quote(full, true, 1_000), None);
        assert_eq!(
            quote(full, false, 1_000).unwrap().next.growth0,
            full.growth0
        );
    }

    #[test]
    fn a4_gaps_charge_only_the_active_ranges() {
        for (left, a, b, tick, x) in [
            (
                true,
                -180,
                -120,
                -160,
                78_600_791_880_158_234_033_320_035_466u128,
            ),
            (false, 120, 180, 159, 79_860_540_654_059_936_022_936_908_564),
        ] {
            let mut m = initial();
            change(&mut m, a, b, 500_000, true).unwrap();
            let f = quote(m, left, 4000).unwrap();
            assert_eq!((f.used, f.gross, f.fee), (4000, 3963, 13));
            assert_eq!(
                (f.next.active, f.next.tick, f.next.sqrt),
                (500_000, tick, words(x))
            );
            let input = usize::from(!left);
            let near = inside(&f.next, -60, 60).unwrap();
            let far = inside(&f.next, a, b).unwrap();
            assert_eq!(
                near[input],
                growth(3_402_823_669_209_384_634_633_746_074_317_682)
            );
            assert_eq!(
                far[input],
                growth(2_041_694_201_525_630_780_780_247_644_590_609)
            );
            assert_eq!((near[1 - input], far[1 - input]), ([0; 4], [0; 4]));
            let back = quote(f.next, !left, 2_000).unwrap();
            assert_eq!(back.next.active, 1_000_000);
            assert_eq!(inside(&back.next, a, b).unwrap()[input], far[input]);
            assert_eq!(inside(&back.next, -60, 60).unwrap()[input], near[input]);
        }
    }

    #[test]
    fn a5_position_amounts_and_income_use_distinct_rounding() {
        let m = initial();
        assert_eq!(liquidity(&m, -60, 60, [2996, 2996]), Some(1_000_215));
        let units = liquidity(&m, -60, 60, [3000, 4000]).unwrap();
        assert_eq!(units, 1_001_550);
        assert_eq!(amounts(&m, -60, 60, units, true), Some([3000, 3000]));
        assert_eq!(amounts(&m, -60, 60, units, false), Some([2999, 2999]));
        assert_eq!(amounts(&m, -60, 60, units / 2, false), Some([1499, 1499]));
        let crossed = quote(m, true, 4000).unwrap().next;
        assert_eq!(
            amounts(&crossed, -60, 60, 1_000_000, false),
            Some([5999, 0])
        );
        let now = inside(&crossed, -60, 60).unwrap()[0];
        assert_eq!(earned([0; 4], now, 1_000_000), Some(9));
        assert_eq!(earned(now, now, 1_000_000), Some(0));
        let at_lower = empty(price_at(-60).unwrap(), 60, 3000).unwrap();
        assert_eq!(
            amounts(&at_lower, -60, 60, 1_000_000, true),
            Some([6000, 0])
        );
        assert_eq!(liquidity(&at_lower, -60, 60, [0, 100]), Some(0));
        assert_eq!(amounts(&m, -60, 0, 1_000_000, true), Some([0, 2996]));
        assert_eq!(amounts(&m, 0, 60, 1_000_000, true), Some([2996, 0]));
    }

    #[test]
    fn zero_net_boundary_must_still_flip_outside_growth() {
        let mut m = initial();
        change(&mut m, 60, 120, 1_000_000, true).unwrap();
        let shared = m.ticks()[1];
        assert_eq!((shared.id, shared.gross, shared.net), (60, 2_000_000, 0));
        let edge = quote(m, false, 3015).unwrap().next;
        assert_eq!((edge.tick, edge.active), (60, 1_000_000));
        assert_eq!(edge.ticks()[1].outside[1], edge.growth1);
        assert_eq!(inside(&edge, -60, 60).unwrap()[1], edge.growth1);
        assert_eq!(inside(&edge, 60, 120).unwrap()[1], [0; 4]);
        let mut reversed = quote(edge, true, 1000).unwrap().next;
        assert_eq!(inside(&reversed, 60, 120), Some([[0; 4]; 2]));
        assert_eq!(
            inside(&reversed, -60, 60),
            Some([reversed.growth0, reversed.growth1])
        );
        change(&mut reversed, -60, 60, 500_000, false).unwrap();
        assert_eq!(reversed.active, 500_000);
        assert_eq!(reversed.ticks()[1].net, 500_000);
        change(&mut reversed, -60, 60, 500_000, false).unwrap();
        assert_eq!(reversed.active, 0);
        assert_eq!(reversed.ticks()[0].id, 60);
        change(&mut reversed, 60, 120, 1_000_000, false).unwrap();
        assert!(reversed.ticks().is_empty());
        assert_eq!(quote(reversed, true, 1_000), None);
    }

    #[test]
    fn refused_changes_are_atomic_and_free_slots_can_be_reused() {
        let mut m = initial();
        assert_eq!(
            m.max_per_tick(),
            Some(11_505_743_598_341_114_571_880_798_222_544_994)
        );
        for (lower, upper, units, add) in [
            (-60, 0, 0, true),
            (-61, 60, 1, true),
            (60, 60, 1, true),
            (-60, 120, 1, false),
            (-120, -60, m.max_per_tick().unwrap(), true),
            (0, 60, u128::MAX, true),
            (-60, 60, 1_000_001, false),
        ] {
            assert!(change(&mut m, lower, upper, units, add).is_none());
            assert_eq!(m, initial());
        }
        for i in 1..64 {
            change(&mut m, 120 * i, 120 * i + 60, 1, true).unwrap();
        }
        assert_eq!(m.ticks().len(), MAX_TICKS);
        let full = m;
        assert_eq!(change(&mut m, -60, 18000, 1, true), None);
        assert_eq!(m, full);
        change(&mut m, 120, 180, 1, false).unwrap();
        change(&mut m, -180, -120, 1, true).unwrap();
        assert_eq!(m.ticks().len(), MAX_TICKS);
        assert!(m.ticks().windows(2).all(|p| p[0].id < p[1].id));
    }

    #[test]
    fn wrapping_global_growth_preserves_earned_income_and_fresh_mint_snapshot() {
        let mut m = initial();
        m.growth0 = [u64::MAX; 4];
        change(&mut m, -120, 120, 1_000_000, true).unwrap();
        assert_eq!(inside(&m, -120, 120), Some([[0; 4]; 2]));
        let snapshot = inside(&m, -60, 60).unwrap()[0];
        let f = quote(m, true, 2000).unwrap();
        assert_eq!(f.next.wraps, [1, 0]);
        let previous = inside(&f.next, -60, 60).unwrap()[0];
        let fresh = inside(&f.next, -120, 120).unwrap()[0];
        assert_eq!(difference(previous, snapshot), fresh);
        assert_eq!(earned(snapshot, previous, 1_000_000), Some(2));
        assert_eq!(earned([0; 4], fresh, 1_000_000), Some(2));
        assert_eq!(earned([0; 4], [u64::MAX; 4], u128::MAX), None);
    }

    #[test]
    fn overflow_and_extreme_price_vectors() {
        let cap = initial().max_per_tick().unwrap();
        let x = wide(RIGHT_LIMIT);
        for (usable, expected) in [
            (
                79_231_140_595_944_432_132_633_395_200,
                11_505_311_128_936_086_026_157_677_735_122_070u128,
            ),
            (2 * Q, 5_752_871_799_170_534_640_205_964_344_275_819),
        ] {
            assert_eq!(next_price(&x, cap, usable, true), BigUint::from(expected));
        }
        let low = empty(price_at(MIN_TICK).unwrap(), 60, 3000).unwrap();
        assert_eq!(liquidity(&low, -887220, -887160, [u64::MAX, 0]), Some(0));
        assert_eq!(amounts(&low, -887220, -887160, cap, true), None);
        // Liquidity on token1 overflows before taking the smaller of the two.
        let near = empty(words(Q + 1), 60, 3000).unwrap();
        assert_eq!(liquidity(&near, 0, 60, [10, u64::MAX]), None);
        assert!(empty(words(Q), 0, 0).is_none());
        assert!(empty(words(Q), 1, 1_000_000).is_none());
        assert!(empty([0, 0, u64::MAX], 60, 3000).is_none());
        assert!(price_at(i32::MIN).is_none());
        assert!(price_at(MAX_TICK + 1).is_none());
    }

    #[test]
    fn negative_word_edges_and_unreachable_wide_target_costs() {
        let mut m = empty(words(Q), 60, 3000).unwrap();
        change(&mut m, -30720, 30720, 1_000_000, true).unwrap();
        assert_eq!(m.next_boundary(true), (0, None));
        assert_eq!(m.next_boundary(false), (15300, None));
        m.tick = -61;
        assert_eq!(m.next_boundary(true), (-15360, None));
        assert_eq!(m.next_boundary(false), (-60, None));
        let mut m = empty(words(Q), 1, 0).unwrap();
        change(&mut m, -300, 300, 1u128 << 90, true).unwrap();
        for left in [false, true] {
            let f = quote(m, left, 1000).unwrap();
            assert_eq!((f.used, f.gross, f.fee), (1000, 999, 0));
            assert_eq!(f.next.active, m.active);
        }
    }
}

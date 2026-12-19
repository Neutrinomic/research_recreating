// Display amounts use decimal strings. Pool amounts, ratios and limbs use BigInt.
const Q96 = 1n << 96n;
const U64 = (1n << 64n) - 1n;
const MIN = 4295128739n;
const MAX = 1461446703485210103287273052203988822378723970342n;
const BOUND = 887272;
const TIERS = new Map([[500, 10], [3000, 60], [10000, 200]]);

function decimal(text) {
  if (typeof text !== 'string' || text.length > 512 || !/^[0-9]+(?:\.[0-9]+)?$/.test(text)) {
    throw new TypeError('Expected unsigned decimal text');
  }
  const [whole, fraction = ''] = text.split('.');
  return [BigInt(whole + fraction), fraction.length];
}

function units(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new RangeError('Invalid decimals');
  return 10n ** BigInt(decimals);
}

export function parseAmount(text, decimals) {
  const [atoms, places] = decimal(text);
  if (places > decimals) throw new RangeError('Excess precision');
  return atoms * units(decimals) / units(places);
}

export function formatAmount(atoms, decimals) {
  if (typeof atoms !== 'bigint' || atoms < 0n) throw new RangeError('Invalid amount');
  const scale = units(decimals);
  if (atoms % scale === 0n) return String(atoms / scale);
  return String(atoms / scale) + '.' + String(atoms % scale).padStart(decimals, '0').replace(/0+$/, '');
}

// Canonical registry keys use principal texts, including the separators.
// For a live pool use its configured order when interpreting token indexes.
export function pair(base, quote, feePpm) {
  if (!TIERS.has(feePpm)) throw new RangeError('Unknown fee tier');
  const left = base.ledger.toText();
  const right = quote.ledger.toText();
  if (left === right) throw new RangeError('Identical token ledgers');
  const forward = left < right;
  const [token0, token1] = forward ? [base, quote] : [quote, base];
  return Object.freeze({
    key: [token0.ledger.toText(), token1.ledger.toText(), feePpm].join('_'),
    ledger0: token0.ledger, ledger1: token1.ledger, forward, feePpm, spacing: TIERS.get(feePpm),
    scale0: units(token0.decimals), scale1: units(token1.decimals),
  });
}

function raw(p, price) {
  const [value, places] = decimal(price);
  if (!value) throw new RangeError('Zero price');
  const factor = 10n ** BigInt(places);
  const [n, d] = p.forward ? [value, factor] : [factor, value];
  return [n * p.scale1, d * p.scale0];
}

// Positive integer square root by Newton iteration from an upper bound.
function isqrt(value) {
  let x = 1n << ((BigInt(value.toString(2).length) + 1n) >> 1n);
  for (;;) {
    const next = (x + value / x) >> 1n;
    if (next >= x) return x;
    x = next;
  }
}

// Q128.128 factors from ICPSwap's TickMath.mo. Each multiplication truncates.
const factors = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an,
  0xfff2e50f5f656932ef12357cf3c7fdccn, 0xffe5caca7e10e4e61c3624eaa0941cd0n,
  0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n,
  0xfcbe86c7900a88aedcffc83b479aa3a4n, 0xf987a7253ac413176f2b074cf7815e54n,
  0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n,
  0x70d869a156d2a1b890bb3df62baf32f7n, 0x31be135f97d08fd981231505542fcfa6n,
  0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
];

export function sqrtAtTick(tick) {
  if (!Number.isInteger(tick) || tick < -BOUND || tick > BOUND) throw new RangeError('Invalid tick');
  let ratio = 1n << 128n;
  const magnitude = tick < 0 ? -tick : tick;
  for (let i = 0; i < factors.length; ++i) {
    if (magnitude & (1 << i)) ratio = (ratio * factors[i]) >> 128n;
  }
  if (tick > 0) ratio = ((1n << 256n) - 1n) / ratio;
  return (ratio + 0xffffffffn) >> 32n;
}

export function tickAtSqrt(x) {
  if (typeof x !== 'bigint' || x < MIN || x >= MAX) throw new RangeError('Price outside the pool domain');
  let lo = -BOUND, hi = BOUND;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sqrtAtTick(mid) <= x) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function initialPrice(p, quotePerBase) {
  const [n, d] = raw(p, quotePerBase);
  const x = isqrt((n << 192n) / d);
  return {tick: tickAtSqrt(x), sqrt: [x & U64, (x >> 64n) & U64, x >> 128n]};
}

export function joinSqrt(words) {
  if (words.length !== 3 || words.some(w => typeof w !== 'bigint' || w < 0n || w > U64)
      || words[2] > 0xffffffffn) throw new RangeError('Invalid Q96 limbs');
  return words[0] | (words[1] << 64n) | (words[2] << 128n);
}

export function priceRatio(words, decimals0, decimals1, zeroForOne) {
  const x = joinSqrt(words);
  if (!x || typeof zeroForOne !== 'boolean') throw new RangeError('Invalid price or direction');
  const n = x * x * units(decimals0), d = (1n << 192n) * units(decimals1);
  return zeroForOne ? {numerator: n, denominator: d} : {numerator: d, denominator: n};
}

// Never narrow the requested interval, even when its upper endpoint lies
// just beyond a tick by less than one unit of the encoded square root.
export function range(p, low, high) {
  const [a, b] = raw(p, p.forward ? low : high);
  const [c, d] = raw(p, p.forward ? high : low);
  if (a * d >= b * c) throw new RangeError('Empty or reversed range');
  const l = tickAtSqrt(isqrt((a << 192n) / b));
  let h = tickAtSqrt(isqrt((c << 192n) / d));
  if (sqrtAtTick(h) ** 2n * d < (c << 192n)) ++h;
  const offset = t => ((t % p.spacing) + p.spacing) % p.spacing;
  const lower = l - offset(l), upper = h + offset(-h);
  if (lower < -BOUND || upper > BOUND) throw new RangeError('Aligned ticks out of range');
  return {lower, upper};
}

// Quoted costs assume the observed price remains unchanged until mint.
// All arrays are in the pool's token0/token1 order, including for a reversed UI.
export function mintCosts(words, {lower, upper}, desired) {
  if (desired.length !== 2 || desired.some(x => typeof x !== 'bigint' || x < 0n || x > U64)) {
    throw new RangeError('Invalid desired amounts');
  }
  const x = joinSqrt(words), a = sqrtAtTick(lower), b = sqrtAtTick(upper);
  if (a >= b || x < MIN || x >= MAX) throw new RangeError('Invalid position');
  const y = x < a ? a : x > b ? b : x;
  const candidates = [];
  if (y < b) candidates.push(desired[0] * (y * b / Q96) / (b - y));
  if (a < y) candidates.push(desired[1] * Q96 / (y - a));
  if (candidates.some(l => !l || l >= 1n << 128n)) throw new RangeError('Liquidity outside uint128');
  const liquidity = candidates.reduce((u, v) => u < v ? u : v);
  const ceil = (n, d) => (n + d - 1n) / d;
  const debit = [ceil(liquidity * Q96 * (b - y), b * y), ceil(liquidity * (y - a), Q96)];
  const excess = debit.map((n, i) => desired[i] - n);
  if (excess.some(x => x < 0n)) throw new RangeError('Desired bounds exceeded');
  return {liquidity, debit, excess};
}

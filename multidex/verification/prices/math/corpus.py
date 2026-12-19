"""Exact rational oracle and deterministic price vectors, with no network inputs."""
from fractions import Fraction
from itertools import combinations
from math import isqrt
from pathlib import Path
import runpy
from statistics import median
from typing import NamedTuple


ROOT = Path(__file__).resolve().parents[3]
LEGACY = ROOT / "reference/oracle.py"
ORDER = ("coinbase", "okx", "kucoin", "coingecko", "htx", "cryptocom", "binance", "kraken")
PERMUTATION = (0, 2, 3, 1, 4, 5, 6, 7)
USD = {0, 3}
LIMIT = 10**23
U64 = 2**64 - 1
U128 = 2**128 - 1
FACTORS = {3: 1495, 4: 1363, 5: 1206, 6: 1200, 7: 1140, 8: 1129}
SEED = 0x4D445850


class Reading(NamedTuple):
    price: int
    survivors: int
    dispersion_bps: int
    quality: bool
    usd_count: int
    usdt_count: int
    gap_bps: int
    survivor_mask: int


def group(entries):
    rows = list(entries)
    if not rows:
        return Fraction(0), []
    center = median([Fraction(x) for _, x in rows])
    if len(rows) >= 3:
        mad = median([abs(x - center) for _, x in rows])
        correction = Fraction(FACTORS[len(rows)], 1000)
        threshold = max(center / 200, 2 * Fraction(14826, 10000) * correction * mad)
        rows = [(i, x) for i, x in rows if abs(x - center) <= threshold] or rows
    return median([Fraction(x) for _, x in rows]), rows


def aggregate(values):
    if len(values) != 8:
        raise ValueError("one slot per configured provider")
    valid = [(i, x) for i, x in enumerate(values) if 0 < x < LIMIT]
    usd, dollars = group((i, x) for i, x in valid if i in USD)
    tether, other = group((i, x) for i, x in valid if i not in USD)
    gap = min(10**15, int(abs(usd - tether) * 10000 / usd)) if usd and tether else 0
    # At most two USD sources. The three-source override cannot fire.
    center, kept = group(valid)
    n = len(kept)
    squared_bps = Fraction(0)
    if n > 1:
        # Sum over unordered pairs, independent of the sum-of-squares implementation.
        pair_sum = sum((x - y)**2 for (_, x), (_, y) in combinations(kept, 2))
        variance = Fraction(pair_sum, n * (n - 1))
        squared_bps = variance * 10000**2 / center**2
    shown = isqrt(int(squared_bps))
    return Reading(int(center), n, shown, n >= 3 and squared_bps <= 50**2,
                   len(dollars), len(other), gap, sum(1 << i for i, _ in kept))


def slots(xs):
    return list(xs) + [0] * (8 - len(xs))


def populations():
    # Load only the historical vector generator. Its execution harness is
    # behind a __main__ guard and is deliberately never called here.
    original = list(runpy.run_path(str(LEGACY))["vectors"]())
    if len(original) != 518:
        raise ValueError("historical corpus changed")
    for row in original:
        yield "remapped", [row[i] for i in PERMUTATION]

    for row in (
        [0] * 8, [1] * 8, [LIMIT - 1] * 8, [LIMIT] * 8, [U128] * 8,
        [1, 2, LIMIT - 1, LIMIT, LIMIT + 1, U128, 0, 1],
        [1, LIMIT - 1] * 4, [1, LIMIT - 1], [1, 2], [1, 1, LIMIT//20, LIMIT-2, LIMIT-1],
        [1, 3, 3, 2, 3, 3, 3, 3], [42, 42, 42, 42, 42, 42, 42, LIMIT - 1],
        [10_000_200] * 3 + [10_050_201], [10_000_200] * 3 + [10_050_202],
    ):
        yield "edge", slots(row)
    # Each non-constant population retains all eight values. The maximum
    # crosses the precise boundary of the u128 dispersion branch.
    for maximum in (10**14 - 1, 10**14, 10**14 + 1):
        yield "edge", [maximum - d * 100_000_000 for d in range(8)]
    for usd, tether in [(100_000_000, 101_010_000), (100_000_000, 101_009_999),
                        (100_000_000, 98_990_000), (1, LIMIT - 1), (LIMIT - 1, 1),
                        (1, 10**11), (1, 10**11 + 1), (1, 10**11 + 2)]:
        yield "gap", [usd if i in USD else tether for i in range(8)]
    for m in (2_000_000_000, 98 * 10**21):
        for delta in (-1, 0, 1):
            yield "quality", slots([m - m//200, m, m + m//200 + delta])
            yield "floor", slots([m, m, m, m + m//200 + delta, m - m//200 - delta])
    for n, factor in FACTORS.items():
        for scale in (1, 10**13):
            m, mad = 10**9 * scale, 10**7 * scale
            edge = 2 * 14826 * factor * scale
            for delta in (-1, 0, 1):
                row = [m-mad] * (n//2) + [m] * (n % 2) + [m+mad] * (n//2-1)
                row.append(m + edge + delta)
                yield "mad", slots(row)
    for mask in range(256):
        yield "mask", [10**22 + (i*2-7)*10**17 if mask & (1 << i) else 0 for i in range(8)]

    state = SEED

    def pick(n):
        nonlocal state
        state = (state * 47026247687942121848144207491837523525 + 1) & U128
        return state % n

    for count in range(1, 9):
        for i in range(128):
            base = 10**18 + pick(LIMIT - 2*10**18)
            row = []
            for j in range(count):
                if i % 4 == 0:
                    row.append(1 + pick(LIMIT-1))
                elif j == 0 and i % 4 == 1:
                    row.append(1 if i % 8 == 1 else LIMIT - 1)
                else:
                    span = min(base//80, LIMIT-1-base)
                    row.append(base + pick(2*span + 1) - span)
            row = slots(row)
            for j in range(7, 0, -1):
                k = pick(j+1)
                row[k], row[j] = row[j], row[k]
            yield "wide", row


def anchors():
    for decimals in [*range(30), 38, 39, 2**32-1]:
        values = {0, 1, 99999999, 100000000, U64}
        if 8 <= decimals <= 27:
            edge = 10**(decimals-8)
            values.update([edge-1, edge, edge+1])
        for rate in sorted(values):
            # Above 27 decimals, 10^20 already exceeds any Nat64 rate.
            value = rate * 10**8 // 10**decimals if decimals <= 27 else 0
            yield rate, decimals, value


def thresholds():
    for base in (10_000, 10**8, LIMIT - 10_000, 10**27):
        for band in (250, 50, 300):
            for direction in (-1, 1):
                for delta in (-1, 0, 1):
                    price = base + direction * (base * band // 10000 + delta)
                    distance = Fraction(abs(price - base), base) * 10000
                    upward = -(-distance.numerator // distance.denominator)
                    yield price, base, band, int(distance <= band), upward

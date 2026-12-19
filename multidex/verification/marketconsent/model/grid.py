#!/usr/bin/env python3
"""Offline arithmetic study for a two-ICP market FOK. No actor is executed.

The reference follows main.mo 17246–17338 and lib/Fixed.mo 30–36 at
087d668bfece20ccdc0646e284c55848b8d407ec. The proposed custody rule
also checks u128 representation, positive ticks and the approved terms.
Only prices and slippage use E8. The quote ledger has six decimals.
"""
from fractions import Fraction
from itertools import product
import json
from math import ceil, floor

ONE = 100_000_000
LOW, HIGH = 1_000_000, 25_000_000
TOP = 2**128 - 1


def require(condition, case):
    if not condition:
        raise ValueError(f"Market arithmetic mismatch at {case}")


def reference(buy, mark, slip):
    if not (0 < mark <= TOP and LOW <= slip <= HIGH):
        return None
    ratio = 1 + Fraction(slip if buy else -slip, ONE)
    ticks = (ceil if buy else floor)(mark * ratio)
    return ticks if 0 < ticks <= TOP else None


def bound(buy, mark, slip):
    if not (0 < mark <= TOP and LOW <= slip <= HIGH):
        return None
    # The first product cannot exceed TOP / 4. The residual product is
    # below 10^16. Test the final sum before adding, even for full-width m.
    whole, rem = divmod(mark, ONE)
    delta = whole * slip + (rem * slip + ONE - 1) // ONE
    if buy:
        return mark + delta if delta <= TOP - mark else None
    return mark - delta if delta < mark else None


def approved(terms, request):
    side, mark, slip, ticks = request
    return terms == request and ticks is not None and ticks == bound(side, mark, slip)


def reserve(buy, ticks):
    if not buy:
        return 2 * ONE
    # Exactly two ICP. Divide first without losing either tick remainder.
    whole, rem = divmod(ticks, 100)
    quote = 2 * whole + (2 * rem + 99) // 100
    return quote + (quote + 999) // 1000


def settle(buy, ticks, prices):
    """One independent maker per ICP. A killed FOK changes no account."""
    hold = reserve(buy, ticks)
    if len(prices) != 2 or any((p > ticks if buy else p < ticks) for p in prices):
        return 0, 0, 0, hold, 0, 0
    gross = [p // 100 for p in prices]
    maker = sum(g // 2000 for g in gross)
    taker = sum(g // 1000 for g in gross)
    vault = sum((g // 2000 + g // 1000) // 2 for g in gross)
    debit = sum(gross) + (taker if buy else maker)
    credit = sum(gross) - (maker if buy else taker)
    return 2 * ONE, debit, credit, hold - debit if buy else 0, vault, maker + taker - vault


def check():
    cases = refused = reserves = fills = kills = 0
    slips = {-1, 0, LOW - 1, LOW + 1, 12_345_678, HIGH - 1, HIGH + 1, TOP, TOP + 1}
    slips.update(p * 1_000_000 for p in range(1, 26))
    marks = set(range(-1, 202)) | {1001, 10 * ONE, 10 * ONE + 1, 2**64 - 1}
    for slip in sorted(slips):
        if LOW <= slip <= HIGH:
            for pivot in (TOP // slip, TOP * ONE // (ONE + slip)):
                marks.update((pivot - 1, pivot, pivot + 1))
    marks.update((TOP - 1, TOP, TOP + 1))
    for buy, mark, slip in product((False, True), sorted(marks), sorted(slips)):
        ticks = bound(buy, mark, slip)
        cases += 1
        require(ticks == reference(buy, mark, slip), (buy, mark, slip))
        if ticks is None:
            refused += 1
            continue
        terms = buy, mark, slip, ticks
        require(approved(terms, terms), terms)
        require(not approved(terms, (buy, mark, slip, ticks + 1)), terms)
        quote = ceil(Fraction(2 * ONE * ticks, 10**10))
        expected = quote + ceil(Fraction(quote, 1000)) if buy else 2 * ONE
        require(reserve(buy, ticks) == expected <= TOP, terms)
        reserves += 1

    for buy, mark in product((False, True), (10 * ONE, 10 * ONE + 1)):
        ticks = bound(buy, mark, 20_000_000)
        hold = reserve(buy, ticks)
        levels = (mark, ticks - 1, ticks, ticks + 1, 999_999_999, 1_000_199_999)
        for prices in [(), (mark,), *product(levels, repeat=2)]:
            actual = settle(buy, ticks, prices)
            if len(prices) != 2 or (max(prices) > ticks if buy else min(prices) < ticks):
                require(actual == (0, 0, 0, hold, 0, 0), (buy, ticks, prices))
                kills += 1
                continue
            g = [floor(Fraction(ONE * p, 10**10)) for p in prices]
            fees = [tuple(floor(Fraction(x * rate, 10_000)) for rate in (5, 10)) for x in g]
            debit = sum(x + f[int(buy)] for x, f in zip(g, fees))
            credit = sum(x - f[int(not buy)] for x, f in zip(g, fees))
            vault = sum(sum(f) // 2 for f in fees)
            refund = hold - debit if buy else 0
            require(refund >= 0 and actual == (2 * ONE, debit, credit, refund, vault,
                                                debit - credit - vault), (buy, ticks, prices))
            fills += 1

    # Each altered rule has a concrete distinguishing input.
    m, s = 10 * ONE + 1, 20_000_000
    buy, sell = bound(True, m, s), bound(False, m, s)
    off = 999_999_999
    early = 2 * (buy // 100)
    changed = (True, 10, LOW + 1, 11)
    def wrapped(mark, slip):
        return (mark + ceil(Fraction(mark * slip, ONE))) & TOP

    controls = {
        "inwardBuy": buy != floor(Fraction(m * (ONE + s), ONE)),
        "inwardSell": sell != ceil(Fraction(m * (ONE - s), ONE)),
        "zeroFloor": bound(False, 1, LOW) is None and (ONE - LOW) // ONE == 0,
        "wrappedBuy": bound(True, TOP, HIGH) is None and wrapped(TOP, HIGH) > 0,
        "ignoredPercent": approved(changed, changed) and not approved((True, 10, LOW, 11), changed),
        "ignoredTick": bound(True, 10, LOW) == 11 and not approved((True, 10, LOW, 12), (True, 10, LOW, 12)),
        "lostRemainder": reserve(True, buy) != early + (early + 999) // 1000,
        "combinedFees": settle(True, buy, (off, off))[1] != 2 * (off // 100) + 2 * (off // 100) // 1000,
        "partial": settle(True, buy, (off, buy + 1))[0] == 0,
    }
    for name, detected in controls.items():
        require(detected, name)
    return dict(cases=cases, refused=refused, reserves=reserves, fills=fills, kills=kills,
                controls=sorted(controls))


if __name__ == "__main__":
    print(json.dumps(check(), sort_keys=True))

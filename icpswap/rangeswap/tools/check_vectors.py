"""Reproduce SPEC A3–A5 with Python integers and exact fractions.

Run without arguments to check the saved vectors. Use --emit to print the
candidate JSON for review. No upstream files, code, ledger or SDK are needed.
"""

import argparse
from fractions import Fraction
from math import ceil, floor, isqrt
import json
from pathlib import Path


Q, H, MOD = 2**96, 2**128, 2**256
LAST = 887272
MIN = 4295128739
MAX = 1461446703485210103287273052203988822378723970342
SPACING, PPM, FEE = 60, 1_000_000, 3_000
CORE = (-60, 60, 1_000_000)
CAP = (H - 1) // (2 * (LAST // SPACING) + 1)


def expect(actual, expected):
    if actual != expected:
        raise AssertionError(f"got {actual!r}, expected {expected!r}")


def powers():
    # Bound (10000/10001)^(2^k/2) in Q256 by repeated squaring.
    # Both endpoints must select the same nearest Q128 integer.
    lo = isqrt(MOD * MOD * 10000 // 10001)
    hi = lo + 1
    for _ in range(LAST.bit_length()):
        value = (lo + H // 2) // H
        expect((hi + H // 2) // H, value)
        yield value
        lo, hi = lo * lo // MOD, -(-hi * hi // MOD)


POWERS = tuple(powers())


def price(tick):
    if abs(tick) > LAST:
        raise ValueError("tick out of range")
    ratio = H
    for bit, factor in enumerate(POWERS):
        if abs(tick) & (1 << bit):
            ratio = ratio * factor // H
    if tick > 0:
        ratio = (MOD - 1) // ratio
    return ceil(Fraction(ratio * Q, H))


def tick_at(x):
    if not MIN <= x < MAX:
        raise ValueError("price out of range")
    lo, hi = -LAST, LAST
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if price(mid) <= x:
            lo = mid
        else:
            hi = mid
    return lo


def amounts(x, y, liquidity):
    distance = liquidity * abs(y - x)
    return Fraction(distance * Q, x * y), Fraction(distance, Q)


def principal(x, position, rounding):
    lower, upper, liquidity = position
    a, b = price(lower), price(upper)
    spot = max(a, min(x, b))
    return (rounding(amounts(spot, b, liquidity)[0]),
            rounding(amounts(a, spot, liquidity)[1]))


def mint(x, lower, upper, desired0, desired1):
    a, b = price(lower), price(upper)
    caps = []
    if x < b:
        start = max(a, x)
        caps.append(desired0 * (start * b // Q) // (b - start))
    if x > a:
        caps.append(desired1 * Q // (min(b, x) - a))
    return min(caps)


def next_price(x, liquidity, usable, left):
    if not left:
        return x + usable * Q // liquidity
    n = liquidity * Q
    if n + usable * x >= MOD:
        return ceil(Fraction(n, n // x + usable))
    return ceil(Fraction(n * x, n + usable * x))


def step(x, target, liquidity, remaining, left):
    usable = remaining * (PPM - FEE) // PPM
    token = 0 if left else 1
    if amounts(x, target, liquidity)[token] <= usable:
        y = target
    else:
        y = next_price(x, liquidity, usable, left)
        # Check maximal movement except on the conservative overflow branch.
        if not left or liquidity * Q + usable * x < MOD:
            further = y + (-1 if left else 1)
            expect(amounts(x, further, liquidity)[token] > usable, True)
    expect(min(x, target) <= y <= max(x, target), True)
    pair = amounts(x, y, liquidity)
    cost, output = ceil(pair[token]), floor(pair[1 - token])
    fee = ceil(Fraction(cost * FEE, PPM - FEE)) if y == target else remaining - cost
    expect(cost <= usable and cost + fee <= remaining, True)
    return y, cost, fee, output


def boundary(tick, net, left):
    # Scan the initialized tick set within a single word, without bit masks.
    compressed = tick // SPACING
    word = (compressed if left else compressed + 1) // 256
    if left:
        return max([word * 256 * SPACING] + [t for t in net if t <= tick] + [-LAST])
    return min([(word * 256 + 255) * SPACING] + [t for t in net if t > tick] + [LAST])


def inside(growth, outside, tick, position):
    a, b, _ = position
    below = outside[a] if tick >= a else growth - outside[a]
    above = outside[b] if tick < b else growth - outside[b]
    return (growth - below - above) % MOD


def simulate(left, requested, ranges=(CORE,), quote=False):
    # Fresh fixtures, initial tick zero, one exact-input direction per simulation.
    net = {}
    for a, b, units in ranges:
        net[a] = net.get(a, 0) + units
        net[b] = net.get(b, 0) - units
    expect(sum(net.values()), 0)
    outside = dict.fromkeys(net, 0)
    x, tick, remaining = Q, 0, requested
    limit = MIN + 1 if left else MAX - 1
    liquidity = sum(n for t, n in net.items() if t <= tick)
    growth = output = fees = steps = 0
    events = []
    while remaining and x != limit:
        if quote and not liquidity and (tick < min(net) if left else tick >= max(net)):
            break
        edge = boundary(tick, net, left)
        raw = price(edge)
        target = max(raw, limit) if left else min(raw, limit)
        y, cost, fee, paid = step(x, target, liquidity, remaining, left)
        if liquidity:
            growth += fee * H // liquidity
        previous = tick
        if y == raw:
            if edge in net:
                outside[edge] = (growth - outside[edge]) % MOD
                liquidity += -net[edge] if left else net[edge]
            tick = edge - 1 if left else edge
        elif y != x:
            tick = tick_at(y)
        expect(liquidity, sum(n for a, b, n in ranges if a <= tick < b))
        advanced = tick < previous if left else tick > previous
        expect(cost + fee > 0 or advanced or y == limit, True)
        # Omit only the repetitive traversal of empty words in A4.
        if edge in net or y == limit or y == x or cost + fee:
            events.append({"tick": tick, "price": str(y), "liquidity": liquidity,
                           "curve": cost, "fee": fee, "output": paid})
        steps += 1
        remaining -= cost + fee
        output += paid
        fees += fee
        x = y
    return {"requested": requested, "used": requested - remaining, "unspent": remaining,
            "output": output, "fee": fees, "tick": tick, "price": str(x), "steps": steps,
            "growth": str(growth), "inside": [str(inside(growth, outside, tick, r)) for r in ranges],
            "events": events}


def fees_at(current, snapshot, growth, units):
    delta = (current - snapshot) % MOD
    gross = delta * units // H if delta <= growth else 0
    protocol = 2 * gross // 10
    return {"gross": gross, "protocol": protocol, "lp": gross - protocol}


def swaps(left):
    short = simulate(left, 1_000)
    short_price = 79149250711305166342700278159 if left else 79307152992291059138124713654
    expect((short["used"], short["output"], short["fee"], short["price"]),
           (1_000, 996, 3, str(short_price)))
    if left:
        expect(short["events"][0], {"tick": -1, "price": str(Q), "liquidity": CORE[2],
                                    "curve": 0, "fee": 0, "output": 0})
    edge = simulate(left, 3_015)
    quote = simulate(left, 4_000, quote=True)
    partial = simulate(left, 4_000)
    for row in (edge, quote, partial):
        expect((row["used"], row["fee"], row["output"]), (3_015, 10, 2_995))
        expect(row["inside"], [str(10 * H // CORE[2])])
    expect(edge["tick"], -61 if left else 60)
    expect(quote["price"], edge["price"])
    expect(partial["price"], str(MIN + 1 if left else MAX - 1))
    expect(partial["unspent"], 985)
    dust = simulate(left, 3_017)["unspent"]
    tiny = simulate(left, 2)["output"]
    expect((dust, tiny), (2, 0))

    far = (-180, -120, 500_000) if left else (120, 180, 500_000)
    gap = simulate(left, 4_000, (CORE, far))
    expect((gap["used"], gap["fee"], gap["output"], gap["tick"]),
           (4_000, 13, 3_963, -160 if left else 159))
    expect(gap["inside"], [str(10 * H // CORE[2]), str(3 * H // far[2])])
    jump, trade = gap["events"][-2:]
    expect((jump["liquidity"], jump["curve"], jump["fee"], jump["output"]), (far[2], 0, 0, 0))
    expect((trade["curve"], trade["fee"], trade["output"]), (982, 3, 968))
    return {"A3": short, "A4_edge": edge, "A4_quote": quote, "A4_execution": partial,
            "A4_unspentFor3017": dust, "A4_outputFor2": tiny,
            "A4_gap": {"secondRange": far, **gap}}


def liquidity_checks(row):
    backing = principal(Q, CORE, ceil)
    expect(backing, (2_996, 2_996))
    from_desired = mint(Q, -60, 60, *backing)
    expect(from_desired, 1_000_215)
    growth = int(row["growth"])
    earned = fees_at(int(row["inside"][0]), 0, growth, CORE[2])
    expect(earned, {"gross": 9, "protocol": 1, "lp": 8})
    repeat = fees_at(growth, growth, growth, CORE[2])["gross"]
    expect(repeat, 0)
    after = principal(int(row["price"]), CORE, floor)
    expect(after, (5_999, 0))
    expect([fees_at(n * H, 0, n * H, 1)["protocol"] for n in (4, 5, 19)], [0, 1, 3])
    expect(fees_at(H, MOD - H, 3 * H, 1)["gross"], 2)
    expect(fees_at(H, MOD - H, H, 1)["gross"], 0)

    units = mint(Q, -60, 60, 3_000, 4_000)
    debit = principal(Q, (-60, 60, units), ceil)
    full = principal(Q, (-60, 60, units), floor)
    half = principal(Q, (-60, 60, units // 2), floor)
    expect((units, debit, full, half), (1_001_550, (3_000, 3_000), (2_999, 2_999), (1_499, 1_499)))
    return {"seedBacking": backing, "mintFromBacking": from_desired,
            "afterA4Token0Input": {"principal": after, "fee": earned, "secondClaim": repeat},
            "desired": [3_000, 4_000], "liquidity": units, "debit": debit,
            "ledgerFee1": 2, "refundNet1": 4_000 - debit[1] - 2,
            "fullBurn": full, "eachHalfBurn": half}


def precision():
    expect((price(-LAST), price(0), price(LAST)), (MIN, Q, MAX))
    for t in (-LAST, -887220, -61, -60, -1, 0, 1, 60, 887220, LAST - 1):
        expect(tick_at(price(t)), t)
        expect(tick_at(price(t + 1) - 1), t)
    for x in (MIN - 1, MAX):
        try:
            tick_at(x)
        except ValueError:
            continue
        raise AssertionError(f"accepted invalid price {x}")
    expect(boundary(-61, {-60: 1}, True), -15360)
    expect(boundary(-61, {-60: 1}, False), -60)
    expect(CAP, 11505743598341114571880798222544994)
    # Normalize 8-decimal token0 and 6-decimal token1 before reversing.
    human = Fraction(price(0)**2 * 10**8, Q**2 * 10**6)
    expect((human, 1 / human), (100, Fraction(1, 100)))
    # Distinct neighboring prices disappear if truncated to whole raw units.
    expect((price(1)**2 // (Q**2), price(1)**2 > Q**2), (1, True))
    # At the bottom of the grid the intermediate X*Y//Q vanishes.
    expect(mint(MIN, -887220, -887160, 10**30, 0), 0)
    # Isolated helper inputs, independent of bitmap word spacing. The first
    # overflows only the denominator and the second overflows the product.
    x = MAX - 1
    fallback = []
    for usable, difference in ((MOD // x, 53396), (2 * Q, 13350)):
        rounded = next_price(x, CAP, usable, True)
        exact = ceil(Fraction(CAP * Q * x, CAP * Q + usable * x))
        expect(rounded - exact, difference)
        expect(amounts(x, rounded, CAP)[0] <= usable, True)
        fallback.append({"usable": str(usable), "result": str(rounded), "excessOverExactCeil": difference})
    return {"minPrice": str(MIN), "maxExclusive": str(MAX), "maxLiquidityPerTick": str(CAP),
            "tick0Decimals8And6": {"token1Per0": str(human), "token0Per1": str(1 / human)},
            "token0OverflowAtMaxMinusOne": fallback}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--emit", action="store_true", help="print the candidate vectors")
    args = parser.parse_args()
    left = swaps(True)
    report = {"scope": "Independent integer examples, without application or ledger execution.",
              "format": "Prices use Q96. Growth uses Q128. Ranges give lower, upper and liquidity. "
                        "Steps include empty words omitted from events.",
              "scale": {"Q": str(Q), "H": str(H), "feePpm": FEE, "spacing": SPACING},
              "seed": {"tick": 0, "range": CORE}, "precision": precision(),
              "token0Input": left, "token1Input": swaps(False),
              "A5": liquidity_checks(left["A4_execution"])}
    data = json.dumps(report, indent=2) + "\n"
    if args.emit:
        print(data, end="")
    elif data != (Path(__file__).resolve().parents[1] / "evidence/vectors.json").read_text():
        raise SystemExit("Vector mismatch. Review the output of --emit.")
    else:
        print("A3–A5 arithmetic checks passed and matched evidence/vectors.json")


if __name__ == "__main__":
    main()

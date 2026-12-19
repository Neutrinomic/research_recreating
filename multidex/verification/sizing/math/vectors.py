"""Independent Python oracle over ordered prefixes, using unbounded integers."""
from dataclasses import dataclass
from itertools import chain
from typing import NamedTuple

CAP = 10**28
U = 2**128 - 1
SEED = 0x5409535A
SCALES = {"ckBTC": 10**10, "ICP": 10**10, "ckSOL": 10**11, "ckETH": 10**20}


@dataclass(frozen=True)
class Case:
    tag: str
    ds: int
    dt: int
    limit: int
    bids: list
    asks: list
    floor: int = 1
    ceiling: int = U
    expected: tuple = ()
    own: int = 0

    def line(self):
        return " ".join(map(str, (self.ds, self.dt, self.limit, self.floor, self.ceiling,
                                  len(self.bids), len(self.asks), self.own, *chain(*self.bids, *self.asks))))


class Leg(NamedTuple):
    qty: int
    cash: int
    fills: tuple


def prefix(c, sell, wanted):
    """Price a specified quantity from scratch, without either inverse."""
    rows = c.bids if sell else c.asks
    d = c.ds if sell else c.dt
    qty, cash, fills = 0, 0, []
    for key, price, total, filled in sorted(rows, key=lambda row: (-row[1] if sell else row[1], row[0])):
        if qty == wanted or (price < c.floor if sell else price > c.ceiling):
            break
        if total == filled:
            continue
        if key == c.own:
            break
        size = min(wanted - qty, total - filled)
        gross = size * price // d
        if not gross:
            break
        fee = gross // 1000
        tail = total - filled - size
        dust = tail if tail * price < d else 0
        qty += size
        cash += gross - fee if sell else gross + fee
        fills.append(f"{key}:{size}:{gross}:{fee}:{dust}")
    return Leg(qty, cash, tuple(fills))


def first(lo, hi, test):
    while lo < hi:
        mid = (lo + hi) // 2
        if test(mid):
            hi = mid
        else:
            lo = mid + 1
    return lo


def solve(c):
    if c.tag == "invalid":
        return "range"
    budget = prefix(c, True, c.limit).cash
    high = min(CAP, sum(total - filled for _, _, total, filled in c.asks))
    if c.tag == "tiny":
        # Compare *every* feasible pair, irrespective of how either leg
        # would be implemented. Break ties in favor of less source sold.
        sales = [prefix(c, True, s) for s in range(c.limit + 1)]
        buys = [prefix(c, False, q) for q in range(high + 1)]
        sale, buy = max(((s, q) for s in sales for q in buys if s.cash >= q.cash),
                        key=lambda pair: (pair[1].qty, -pair[0].qty))
    else:
        # For large native amounts, search on total requested atoms. A
        # plateau of zero-gross atoms returns the preceding paid prefix.
        stop = first(0, high + 1, lambda q: prefix(c, False, q).cash > budget)
        buy = prefix(c, False, stop - 1)
        n = first(0, c.limit, lambda s: prefix(c, True, s).cash >= buy.cash)
        sale = prefix(c, True, n)
    if not (0 <= buy.cash <= sale.cash <= budget):
        raise ValueError(f"unfunded reference plan: {c}")
    if sale.qty and prefix(c, True, sale.qty - 1).cash >= buy.cash:
        raise ValueError(f"unnecessary source atom: {c}")
    values = (budget, buy.qty, sale.qty, buy.cash, sale.cash, sale.cash - buy.cash)
    if c.expected and values != c.expected:
        raise ValueError(f"wrong named fixture {c.tag}: {values}")
    return " ".join(map(str, values)) + f" [{','.join(sale.fills)}] [{','.join(buy.fills)}]"


def cases():
    d, sol, eth = 10**10, 10**11, 10**20
    for name, source, target, expected in [
        ("plateau", 1000, 999, (999, 999, 999, 999, 999, 0)),
        ("fee_jump", 1001, 1500, (1000, 999, 999, 999, 999, 0)),
        ("exact_buy", 1002, 1500, (1001, 1000, 1002, 1001, 1001, 0)),
        ("second_plateau", 2000, 1997, (1998, 1997, 1999, 1998, 1998, 0)),
    ]:
        yield Case(name, d, d, source, [(1, d, source, 0)], [(2, d, target, 0)], expected=expected)
    yield Case("residual", d, d, 4, [(1, 5*d, 4, 0)], [(2, d, 3, 0)], expected=(20, 3, 1, 3, 5, 2))
    yield Case("dust_stop", d, d, 1001, [(1, d, 1001, 0)],
               [(2, d//2, 2000, 0), (3, d//2, 2, 0)], expected=(1000, 1999, 999, 999, 999, 0))
    yield Case("unpaid_dust", d, d, 1, [(1, d//2, 4, 0)], [(2, d, 10, 0)], expected=(0,)*6)
    yield Case("priority", d, d, 11, [(9, 2*d, 8, 4), (7, 2*d, 7, 5), (1, d, 8, 0)],
               [(5, 3*d, 9, 6), (4, d, 6, 2), (3, d, 7, 4), (2, d, 5, 5)], 2*d, 3*d,
               (12, 8, 5, 10, 10, 0))
    yield Case("price_limits", sol, d, 10**9, [(1, 9_500_000_000, 10**9, 0)],
               [(2, 1_050_000_000, 10**9, 0)], expected=(94905000, 902954199, 999999990, 94905000, 94905000, 0))
    yield Case("wide_sale", eth, d, CAP, [(1, eth, CAP, 0)], [(2, d, CAP//2, 0)])
    yield Case("wide_buy", d, eth, CAP, [(1, d, CAP, 0)], [(2, eth, CAP, 0)])
    yield Case("wide_bid", eth, d, 10, [(1, U, 10, 0)], [(2, d, 2*10**19, 0)])
    yield Case("wide_ask", d, eth, 10**19, [(1, d, 10**19, 0)], [(2, U, 10, 0)])
    yield Case("skip_inverse", d, eth, CAP, [(1, d, CAP, 0)], [(2, 1, CAP, 0)])
    yield Case("cap_second_ask", d, d, CAP, [(1, d//2, CAP, 0)],
               [(2, d//4, 3*CAP//4, 0), (3, d//4, CAP//2, 0)])
    yield Case("cap_dust", d, d, CAP, [(1, d//2, CAP, 0)],
               [(2, 1, CAP-1, 0), (3, 1, d, 0)])
    yield Case("own_ask", d, d, 40, [(1, d, 40, 0)], [(3, d, 40, 0), (2, d, 20, 0)],
               own=2, expected=(40, 0, 0, 0, 0, 0))
    yield Case("own_bid", d, d, 40, [(2, d, 20, 0), (1, 2*d, 5, 0), (3, d, 10, 0)],
               [(4, d, 20, 0)], own=2, expected=(10, 10, 5, 10, 10, 0))
    yield Case("invalid", d, d, CAP+1, [], [])
    yield Case("invalid", d, d, 100, [(1, U, CAP, 0)], [])
    yield Case("invalid", d, d, 100, [(1, d, 10, 11)], [])
    yield Case("invalid", d, d, 100, [(1, d, 10, 0)], [(2, U, CAP, 0)])

    state = SEED

    def draw(n):
        nonlocal state
        state = (state * 47026247687942121848144207491837523525 + 1) & U
        return state % n

    for source, ds in SCALES.items():
        for target, dt in SCALES.items():
            if source == target:
                continue
            for tiny in (True, False):
                for _ in range(96):
                    def rows(scale, start):
                        result = []
                        for key in range(start, start + 1 + draw(4)):
                            if tiny:
                                price = [scale//3, scale//2, scale, scale, 2*scale,
                                         499*scale, 1000*scale][draw(7)]
                                qty = 4 + draw(8)
                            else:
                                price = (20 + draw(4)) * 10**8 + draw(2)
                                qty = scale // 100 + draw(scale // 100)
                            result.append((key, price, qty, draw(qty+1)))
                        return result[::-1]
                    bids, asks = rows(ds, 1), rows(dt, 20)
                    yield Case("tiny" if tiny else f"{source}/{target}", ds, dt,
                               1 + draw(25 if tiny else ds // 20), bids, asks,
                               bids[0][1] if draw(3) == 0 else 1,
                               asks[0][1] if draw(3) == 0 else U)

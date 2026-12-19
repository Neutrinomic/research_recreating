"""Verify the six installed order scenarios offline using Python 3.11+.

The direct fixture fixes the identities, registry revision and initial balances.
Recompute its trades in integer arithmetic and allocate receipts in ledger order.
The capacity transcript records aggregate counts. Its installed scenario checks
the individual ICRC-3 blocks before emitting those totals.
"""
from copy import deepcopy
import json
from math import isqrt
from pathlib import Path


REGISTRY = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
POOL = "xgyck-y3777-77777-aaabq-cai"
LP = "r36ll-5x2nb-awvvm-c4ve5-b53ah-5rc3u-u4aip-lhgnq-2nzel-44z7c-tae"
TRADER = "qsiqu-wx7n6-lxx2u-f5yex-neiey-zamkp-6j2om-3arj6-wqb6p-qrrp7-jqe"
LEDGERS = ["xbze6-vd777-77777-aaaba-cai", "xi2pc-dl777-77777-aaaaq-cai"]
FEES = (3, 2)
MARKERS = {"orders-before": "ORDERS", "orders-interior": "ORDERS",
           "orders-bounce": "BOUNCE", "orders-dust": "DUST",
           "orders-capacity": "CAPACITY", "orders-controls": "CONTROLS"}
LABELS = """Missing Duplicate Sibling WrongId WrongSide Input SwapTime WrongOwner
Newest Selected Executing Mixed SelectedLock ExecutingLock Unlinked FalseFailure
NewMatch Gap WrongEvent Terminal Loop FalseExit WrongReceipt WrongStatus
WrongPrincipal WrongOriginal""".split()


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch in {label}")


def exact(actual, expected, path):
    """Keep JSON booleans, integers, floats and decimal strings distinct."""
    require(type(actual) is type(expected), path)
    if isinstance(expected, dict):
        require(actual.keys() == expected.keys(), path + " fields")
        for key in expected:
            exact(actual[key], expected[key], f"{path}.{key}")
    elif isinstance(expected, list):
        require(len(actual) == len(expected), path + " length")
        for i, item in enumerate(expected):
            exact(actual[i], item, f"{path}[{i}]")
    else:
        require(actual == expected, path)


def unique(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), "duplicate JSON key")
    return data


def payload(text, name):
    require(name in MARKERS, "order scenario")
    prefix = "UPGRADE14_" + MARKERS[name] + " "
    lines = [line for line in text.splitlines() if line.lstrip().startswith("UPGRADE14_")]
    require(len(lines) == 1 and lines[0].startswith(prefix), name + " marker")
    data = json.loads(lines[0][len(prefix):], object_pairs_hook=unique)
    require(isinstance(data, dict), name + " record")
    return data


# For these small ticks the exact square root rounded up to Q96 gives the
# boundary price. Each segment has constant active liquidity.
Q = 1 << 96
H = 1 << 128


def price(tick):
    a, b = (10001, 10000) if tick > 0 else (10000, 10001)
    return 1 + isqrt((Q * Q * a**abs(tick) - 1) // b**abs(tick))


BASE = min(3000 * price(60) // (price(60) - Q), 3000 * Q // (Q - price(-60)))


def segment(x, y, liquidity):
    """Gross input including the 3,000 ppm swap fee, rounded output, fee."""
    d = liquidity * abs(x - y)
    if x < y:
        cost, out = -(-d // Q), d * Q // (x * y)
    else:
        cost, out = -(-d * Q // (x * y)), d // Q
    fee = -(-3 * cost // 997)
    return cost + fee, out, fee


def trade(request, tick, *segments):
    used, out, fee = map(sum, zip(*segments, strict=True))
    return dict(id=str(request), tick=tick, used=str(used), gross=str(out), fee=str(fee))


def income(units, *steps):
    # Realize the accumulated Q128 growth once per position, then give one
    # fifth of whole earned units to the protocol.
    gross = units * sum(fee * H // active for fee, active in steps) // H
    return gross - gross // 5


def upper(interior):
    lo, hi = price(60), price(180)
    units = 3000 * (lo * hi // Q) // (hi - lo)
    active = units * 2
    base = segment(Q, lo, BASE)
    # Both siblings share the trade to the limit. The second fixture
    # adds a deposit and advances to just short of the far edge.
    x = lo + ((6062 - base[0]) * 997 // 1000) * Q // active
    require(price(120) <= x < price(121), "first trade price")
    first = segment(lo, x, active)
    trades = [trade(4, 120, base, first)]
    growth = [(first[2], active)]
    if interior:
        y = x + (3047 * 997 // 1000) * Q // active
        require(price(179) <= y < hi, "second trade price")
        more = segment(x, y, active)
        trades.append(trade(6, 179, more))
        growth.append((more[2], active))
        x = y
    canceled = [units * (hi - x) * Q // (hi * x), units * (x - lo) // Q + income(units, *growth)]
    last = segment(x, hi, units)
    trades.append(trade(7 if interior else 5, 180, last))
    filled = [0, units * (hi - lo) // Q + income(units, *growth, (last[2], units))]

    before = [4, 13 if interior else 11]
    tip, wallet = before.copy(), [0, 0]
    vault = [3000 + 6000, 3500 + 7588 + (1524 if interior else 0)]

    def leg(asset, gross):
        fee = FEES[asset] if gross else 0
        paid = gross > fee
        block = str(tip[asset]) if paid else None
        if paid:
            tip[asset] += 1
            vault[asset] -= gross
        return dict(asset=asset, state=4 if paid else 6 if gross else 0,
                    gross=str(gross), fee=str(fee), net=str(gross - fee if paid else 0),
                    block=block, kept=str(0 if paid else gross), verified=paid)

    exits = []
    for order, amounts in enumerate((canceled, filled), 1):
        legs = [leg(i, n) for i, n in enumerate(amounts)]
        for i, part in enumerate(legs):
            wallet[i] += int(part["net"])
        exits.append(dict(order=str(order), position=str(order + 1), request=str(order + 8),
                          state=4 if order == 1 else 3, automatic=order == 2, legs=legs))
    withdrawal = leg(1, 100)
    dust = exits[0]["legs"][0]["kept"]
    row = dict(case="interior" if interior else "before", claims=["UniqueExit"], pool=POOL,
               creation="8", lp=LP, trader=TRADER, ledgers=LEDGERS, tickAtKeep=120 if interior else 0,
               trades=trades, exits=exits, withdrawal=withdrawal, before=list(map(str, before)),
               after=list(map(str, tip)), vault=list(map(str, vault)), lpWallet=list(map(str, wallet)),
               dust=dust)
    summary = dict(tickAtKeep=row["tickAtKeep"], ticks=[t["tick"] for t in trades],
                   canceled=canceled, filled=filled, lpWallet=wallet, dust=int(dust),
                   withdrawalNet=int(withdrawal["net"]), withdrawalBlock=int(withdrawal["block"]))
    return row, summary


def bounce():
    lo, hi = price(-180), price(-60)
    units = 3000 * Q // (hi - lo)
    x = lo + (3 * 997 // 1000) * Q // units
    require(lo <= x < price(-179), "lower bounce")
    down, up, back = segment(hi, lo, units), segment(lo, x, units), segment(x, lo, units)
    # A downward crossing ends one tick below the boundary. An upward
    # reversal at that boundary leaves the original position resting.
    volumes = [trade(3, -181, segment(Q, hi, BASE), down), trade(4, -180, up), trade(5, -181, back)]
    for volume in volumes:
        volume["n"] = volume.pop("id")
        volume["leftIn"] = volume["n"] != "4"
    gross = units * (hi - lo) * Q // (hi * lo) + income(units, (down[2], units), (back[2], units))
    require(income(units, (up[2], units)) == 0, "bounce token1")
    row = dict(pool=POOL, before=["4", "11"], after=["5", "11"], old="1", newer="2",
               volumes=volumes, limit=-120, lower=-180, placement=6, exit=7, refused=[2, 5],
               gross=str(gross), fee=str(FEES[0]), net=str(gross - FEES[0]), block="4")
    return row, dict(ticks=[v["tick"] for v in volumes], refused=row["refused"],
                     gross=gross, fee=FEES[0], net=gross - FEES[0], block=4)


def dust():
    task = dict(id="dust/" + POOL, pool=POOL, creation="8", stage="Done", attempts=1,
                action="none", error=None, possibleOpen=False, revision=10,
                snapshot="00000000000000007fffffffffe000030101")
    status = dict(batch="dust", revision=9, confirmed=1, waitingFor=None, tasks=[task])
    fee, tip, credit = FEES[1], 11, 0
    delta = price(-60) - price(-180)
    exits = []
    for order, desired in enumerate((fee, fee + 1, fee + 2), 1):
        gross = (desired * Q // delta) * delta // Q
        paid = gross > fee
        if not paid:
            credit += gross
        exits.append(dict(request=str(7 + order), position=str(order + 1), order=str(order),
                          gross=str(gross), state=4 if paid else 6, credit=str(credit),
                          net=str(max(0, gross - fee)), block=str(tip) if paid else None))
        tip += int(paid)
    row = dict(path="direct", result=status, fee=str(fee), deposit=str(3 * (fee + 1)),
               start="11", end=str(tip), exits=exits, examined=10)
    return row, dict(gross=[int(e["gross"]) for e in exits], credit=credit, fee=fee,
                     net=int(exits[-1]["net"]), block=int(exits[-1]["block"]))


def phase_costs(cycles):
    phases = ("setup", "upgrade", "cancel", "audit")
    keys = {"pool", "registry", "ledger0", "ledger1"}
    require(isinstance(cycles, dict) and cycles.keys() == set(phases), "cycle phases")
    totals = {}
    for phase in phases:
        values = cycles[phase]
        require(isinstance(values, dict) and values.keys() == keys, phase + " canisters")
        active = {"pool", "registry"} if phase == "upgrade" else {"pool", "ledger0", "ledger1"}
        for key, n in values.items():
            require(type(n) is int and 0 <= n < 2**53 and (n > 0) == (key in active), phase + " " + key)
        totals[phase] = sum(values.values())
        require(totals[phase] < 2**53, phase + " cycle total")
    return totals


def capacity(cycles):
    costs = phase_costs(cycles)
    count, desired = 32, 3000
    a, b = price(60), price(180)
    delta = price(-60) - price(-180)
    upper_units = desired * (a * b // Q) // (b - a)
    principal = [upper_units * (b - a) * Q // (a * b), (desired * Q // delta) * delta // Q]
    gross = [count * n for n in principal]
    fees = [count * f for f in FEES]
    net = [g - f for g, f in zip(gross, fees, strict=True)]
    vaults = [3000 + desired * count - gross[0], 3500 + desired * count + 3 - gross[1]]
    row = dict(path="direct", positions=dict(before=66, after=66, final=1),
               orders=dict(upper=count, lower=count, final=0), equalTimePairs=dict(upper=16, lower=16),
               overflow=[4, 4], canceled=count * 2, paid=[count, count], uniqueBlocks=[count, count],
               gross=gross, fees=fees, net=net, wallets=net, vaults=vaults, dust=[0, 2], cycles=cycles)
    # The cancel phase includes refusal checks. Keep the denominator separate
    # so the aggregate is never presented as the price of an individual call.
    return row, dict(cancelOrders=count * 2, gross=gross, fees=fees, net=net, dust=row["dust"],
                     uniqueBlocks=row["uniqueBlocks"], cycles=costs)


def validate(data, name, archive):
    if name == "orders-controls":
        exact(data, dict(count=len(LABELS), passed=LABELS), name)
        return dict(controls=len(LABELS))
    if name in ("orders-before", "orders-interior"):
        expected, summary = upper(name == "orders-interior")
    elif name == "orders-bounce":
        expected, summary = bounce()
    elif name == "orders-dust":
        expected, summary = dust()
    elif name == "orders-capacity":
        expected, summary = capacity(data.get("cycles"))
    else:
        raise ValueError(f"unknown order scenario {name}")
    direct = archive["direct"]
    expected.update({"registry": REGISTRY, "from": direct["baseline"]["wasm"], "to": direct["keep"]["wasm"]})
    if name != "orders-dust":
        expected.update(start=9, end=10)
    exact(data, expected, name)
    return dict(start=9, end=10, **summary)


def installed(log: Path, name: str, archive: dict) -> dict:
    return validate(payload(log.read_text(encoding="utf-8"), name), name, archive)


def controls(folder: Path, archive: dict) -> int:
    """First check the real logs, then change one field per in-memory copy."""
    originals = {}
    for name in MARKERS:
        data = payload((folder / f"{name}.log").read_text(encoding="utf-8"), name)
        validate(data, name, archive)
        originals[name] = data
    cases = {
        "before": [("registry", "0" * 64), ("from", archive["direct"]["keep"]["wasm"]),
                   ("pool", LP), ("creation", "9"), ("trader", LP), ("ledgers.0", LEDGERS[1]),
                   ("case", "interior"), ("claims", []), ("trades.0.gross", "6004"),
                   ("exits.1.order", "1"), ("exits.1.request", "9"), ("exits.1.automatic", 1),
                   ("exits.1.legs.1.block", "11"), ("withdrawal.block", "12"), ("after.1", "15")],
        "interior": [("to", archive["direct"]["baseline"]["wasm"]), ("tickAtKeep", 0),
                     ("trades.1.tick", 180), ("exits.0.legs.0.block", "4"),
                     ("exits.0.legs.0.kept", "0"), ("exits.1.legs.1.verified", False),
                     ("dust", "0"), ("vault.0", "8999"), ("lpWallet.1", "6083")],
        "bounce": [("newer", "1"), ("volumes.1.tick", -181), ("refused", [2, 2]),
                   ("exit", 6), ("net", "3044"), ("block", "5")],
        "dust": [("result.tasks.0.stage", "Skipped"), ("result.tasks.0.revision", 9),
                 ("result.tasks.0.possibleOpen", True), ("exits.1.credit", "1"),
                 ("exits.1.state", 4), ("exits.2.block", "10"), ("examined", 9)],
        "capacity": [("end", 9), ("orders.lower", 31), ("equalTimePairs.upper", 15),
                     ("overflow.1", 0), ("uniqueBlocks.0", 31), ("fees.1", 65), ("net.0", 95873),
                     ("cycles.cancel.pool", -1), ("cycles.audit.ledger1", 2**53),
                     ("cycles.upgrade.registry", True), ("cycles.setup.pool", 0)],
        "controls": [("count", 25), ("passed.0", LABELS[1]), ("passed.25", "Other")],
    }
    rejected = 0
    for scenario, mutations in cases.items():
        name = "orders-" + scenario
        for path, replacement in mutations:
            data = deepcopy(originals[name])
            parent = data
            *keys, key = [int(k) if k.isdecimal() else k for k in path.split(".")]
            for k in keys:
                parent = parent[k]
            parent[key] = replacement
            try:
                validate(data, name, archive)
            except ValueError:
                rejected += 1
            else:
                raise ValueError(f"accepted altered {name}.{path}")
    return rejected

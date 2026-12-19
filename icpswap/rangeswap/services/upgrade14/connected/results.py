"""Independently account for the three installed local connected scenarios."""
import json

from orders.results import BASE, Q, price, segment, exact, require, unique, REGISTRY, LEDGERS, POOL

CATALOG = "4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161"
SCENARIOS = {"connected", "funded", "drift"}


def swap(x, left, amount):
    """Fixed input at 3000 ppm, confined to the initial active range."""
    cost = amount * 997 // 1000
    if left:
        y = -(-(BASE * Q * x) // (BASE * Q + cost * x))
    else:
        y = x + cost * Q // BASE
    require(price(-60) < y < price(60), "out of active range")
    paid, gross, fee = segment(x, y, BASE)
    require(paid == amount and fee == amount - cost, "unexpected rounding")
    return y, gross, fee


def delivered(archive):
    inputs, outputs, fees = [0, 0], [0, 0], [0, 0]
    state = {k: [] for k in ("inventory", "available", "held", "vault", "heights", "wallet")}
    root, held = Q, 100
    vault, inventory, heights = [9000, 11088], [9000, 3000], [4, 11]
    credit, wallet = [0, 7988], [0, 0]

    def capture():
        require([inventory[i] + credit[i] + (held if i else 0) for i in range(2)] == vault,
                "deposit vault")
        for key, values in zip(state, [inventory, credit, held, vault, heights, wallet], strict=True):
            state[key].append(str(values) if key == "held" else list(map(str, values)))

    for index in range(1, 11):
        asset = int(index == 1 or index % 2 == 0)
        out = 1 - asset
        require(credit[asset] >= 100, "unfunded direct input")
        root, gross, fee = swap(root, asset == 0, 100)
        tick = 3 if index % 2 == 0 else 1
        require(price(tick) <= root < price(tick + 1), "unexpected tick")
        inputs[asset] += 100
        outputs[out] += gross
        fees[asset] += fee
        credit[asset] -= 100
        inventory[asset] += 100
        credit[out] += gross
        inventory[out] -= gross
        if index >= 9:
            capture()
    withdrawal = dict(gross=str(held), fee="2", net=str(held - 2), block=str(heights[1]))
    vault[1] -= held
    wallet[1] += held - 2
    heights[1] += 1
    held = 0
    capture()
    return dict(**state, withdrawal=withdrawal, registry=REGISTRY,
                **{"from": archive["direct"]["baseline"]["wasm"]},
                to=archive["direct"]["keep"]["wasm"], catalogImage=CATALOG,
                registryId="xp3jw-ot777-77777-aaaaa-cai", pool=POOL, creation="8",
                consumer="xu6vt-ul777-77777-aaacq-cai", catalog="xt7th-zt777-77777-aaaca-cai",
                ledgers=LEDGERS, start=9, end=10, registerCalls=1, orders="2",
                stages=["Confirming", "Confirming", "Done"], privateAck=[0, 0, 0],
                refused=["pending", "unavailable", "stale", "approval"],
                fills={k: list(map(str, values)) for k, values in
                       [("input", inputs), ("output", outputs), ("fees", fees)]},
                reactor=[dict(count=str(n), confirmed=str(c), received=str(c), incoming=str(int(c == 0)),
                              outgoing="0", pending=c == 0)
                         for n, c in [(9, 0), (9, 2), (9, 5), (9, 5), (10, 5), (10, 9), (10, 10)]],
                cursors=[dict(observed=str(n), imported=str(c), saved=str(s))
                         for n, c, s in [(9, 3, 1), (9, 3, 1), (10, 10, 1), (10, 10, 10), (10, 10, 10)]])


def funded():
    heights = [2, 9]
    requests, root = [], Q
    for route, asset, amount, reject in [(2, 0, 1000, False), (2, 0, 100, True), (1, 1, 1000, False)]:
        # Approval or staging consumes one block, then pool funding consumes one.
        funding = heights[asset] + 1
        heights[asset] += 2
        if reject:
            used, gross, beneficiary = 0, 0, asset
        else:
            root, gross, _ = swap(root, asset == 0, amount)
            used, beneficiary = amount, 1 - asset
        payment = heights[beneficiary]
        heights[beneficiary] += 1
        requests.append(dict(route=route, decision=3 if reject else 2, used=str(used),
                             gross=str(gross), refund=str(amount-used), funding=str(funding),
                             payment=str(payment)))
    task = dict(id="funded/" + POOL, pool=POOL, creation="8", stage="Done", attempts=1,
                action="none", error=None, possibleOpen=False, revision=10,
                snapshot="00000000000000007fffffffffe000030101")
    transactions = set(range(1, 9)) - {5}  # The private withdrawal is still held.
    saved = {1, 7}
    return dict(result=dict(batch="funded", revision=9, confirmed=1, waitingFor=None, tasks=[task]),
                stale="17", revision="35", after="37", confirmed="1", observed="2", saved="1",
                completed=len(transactions), acknowledged=len(saved), pending=sorted(transactions - saved),
                held="100", requests=requests)


def drift(archive):
    return dict(registry=REGISTRY, **{"from": archive["direct"]["baseline"]["wasm"]},
                catalogImage=CATALOG, pool=POOL, creation="8", start=9, end=9,
                refused=("receiverLength receiverFill creation registry position dirty revision gap changed "
                         "fees truncated overAck capacity catalogCopy missingPeer copiedPeer").split(),
                attempts=[[1, "Ready", 0], [2, "Ready", 0]], installs=0, snapshots=1, saved=[1, 2],
                confirmed=2, imported=3, observed=9)


def installed(log, name, archive):
    require(name in SCENARIOS, "unknown connected scenario")
    prefix = "UPGRADE14_" + name.upper() + " "
    markers = [line for line in log.read_text().splitlines() if line.lstrip().startswith("UPGRADE14_")]
    require(len(markers) == 1 and markers[0].startswith(prefix), name + " marker")
    data = json.loads(markers[0][len(prefix):], object_pairs_hook=unique)
    expected = funded() if name == "funded" else drift(archive) if name == "drift" else delivered(archive)
    exact(data, expected, name)
    return data

"""Cross-check J5 from two local ICRC fixtures, one foreign ledger and V5."""
import json

from orders.results import REGISTRY, LEDGERS, POOL, exact, require, unique

FOREIGN = "xt7th-zt777-77777-aaaca-cai"
MARKERS = {"returns": "RETURNS", "return-drift": "RETURN_DRIFT"}


def expected(name, archive):
    # Independent block counters. The earlier deposits and registry work are
    # already on the pair ledgers. The foreign vault was minted outside history.
    initial = [2, 9, 0]
    heights = initial.copy()
    states, blocks, staged, sent, slots = [], [], [], [], []
    fees = [3, 2, 4]
    for lane, fee in enumerate(fees):
        heights[lane] += 2  # Each owner transfers to their own staging address.
        for trader, gross in enumerate((100, 21)):
            slot = (0 if lane == 2 else 128 + 2 * lane) + trader
            slots.append(slot)
            applied = not trader or lane == 2
            states.append(2 if not trader else 3 if applied else 4)
            blocks.append(str(heights[lane]) if applied else None)
            heights[lane] += int(applied)
            net = gross - fee if applied else 0
            remaining = 0 if applied else gross
            require(net + (fee if applied else 0) + remaining == gross, "staging conservation")
            staged.append(remaining)
            sent.append(net)
    heights[0] += 1
    staged[0] += fees[0]  # An unrelated top-up after the first missing reply.
    unresolved = [slot for slot, state in zip(slots, states, strict=True) if state == 2]
    pages = [sum(start <= slot < start + 32 for slot in unresolved) for start in range(0, 132, 32)]
    base = {"registry": REGISTRY, "from": archive["direct"]["baseline"]["wasm"],
            "pool": POOL, "creation": "8", "start": 9}
    strings = lambda values: list(map(str, values))
    if name == "return-drift":
        return dict(**base, ledger=FOREIGN, end=9, attempts=[[1, "Ready", 0], [2, "Ready", 0]],
                    installs=0, snapshots=1, fees=[fees[2], fees[2]+1, fees[2]],
                    heights=strings(heights), changes=2, unknown=len(unresolved))
    require(name == "returns", "unrecognized return scenario")
    held = 100
    vaults = [3000, 3500, 2996]
    final = vaults.copy()
    final[1] -= held
    settled = heights.copy()
    settled[1] += 1
    require(len(set((n//2, b) for n, b in enumerate(blocks) if b is not None)) == 4,
            "unique return receipts")
    return dict(**base, to=archive["direct"]["keep"]["wasm"], ledgers=LEDGERS+[FOREIGN],
                end=10, mode=1, trust="1", slots=slots, fees=strings(fees),
                states=[states, states, [3 if x == 2 else x for x in states]],
                blocks=blocks, heights=list(map(strings, [initial, heights, heights, heights, settled])),
                vault=[strings(vaults), strings(final)], staged=strings(staged), returned=strings(sent),
                held=strings([held, held, held, 0]), pages=pages,
                open=[len(unresolved), *range(len(unresolved), -1, -1)],
                withdrawal=dict(gross=str(held), fee=str(fees[1]), net=str(held-fees[1]), block=str(heights[1])))


def installed(log, name, archive):
    prefix = "UPGRADE14_" + MARKERS[name] + " "
    markers = [line for line in log.read_text().splitlines() if line.lstrip().startswith("UPGRADE14_")]
    require(len(markers) == 1 and markers[0].startswith(prefix), name + " marker")
    data = json.loads(markers[0][len(prefix):], object_pairs_hook=unique)
    exact(data, expected(name, archive), name)
    return data

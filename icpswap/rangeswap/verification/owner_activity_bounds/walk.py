"""Independent finite arithmetic comparison. No application or mock canister."""
from bisect import bisect_left, bisect_right
from itertools import product
from typing import NamedTuple

M = 2**64 - 1
USED = 2**128 - 1
TOTAL = USED - 1
N = 1_206_608
LANES = range(3)


class Row(NamedTuple):
    slot: int
    owner: int
    lane: int
    request: int
    settled: bool


def key(owner, lane, request):
    tag = (0, 1 << 127, (1 << 127) | (1 << 80))[lane]
    return tag | (owner << 64) | request


def index(rows):
    # Both counter values can look like valid slots if an upper bound is lost.
    slots = {TOTAL: sum(r.lane != 0 for r in rows),
             USED: sum(r.lane != 0 and r.request > 8 for r in rows)}
    high = {}
    previous = -1
    for row in rows:
        group = row.owner, row.lane
        assert high.get(group, 0) < row.request <= M
        assert previous < row.slot < N
        previous = row.slot
        high[group] = row.request
        slots[key(*group, row.request)] = row.slot
    assert len(slots) == len(rows) + 2
    return sorted(slots), slots, {row.slot: row for row in rows}


def page(data, owner, through, limit, pending):
    if len(through) not in (0, 3) or not 1 <= limit <= 32:
        raise ValueError('malformed request')
    keys, slots, by_slot = data
    probes = 0

    def head(lane, cap):
        nonlocal probes
        probes += 1
        if cap == 0:
            return -1, 0
        pos = bisect_right(keys, key(owner, lane, cap)) - 1
        if pos < 0 or keys[pos] < key(owner, lane, 1):
            return -1, 0
        return slots[keys[pos]], keys[pos] & M

    heads = [head(lane, cap) for lane, cap in enumerate(through or (M,) * 3)]
    inspected, emitted = [], []
    while len(inspected) < limit:
        lane = max(LANES, key=lambda l: heads[l][0])
        slot, request = heads[lane]
        if slot < 0:
            break
        row = by_slot[slot]
        assert (row.owner, row.lane, row.request) == (owner, lane, request)
        inspected.append(row)
        if not pending or not row.settled:
            emitted.append((slot + 1, row))
        heads[lane] = head(lane, request - 1)
    assert probes == 3 + len(inspected) <= 35
    remaining = tuple(number for _, number in heads)
    return inspected, emitted, remaining if any(remaining) else ()


def reverse_page(data, owner, through, limit, pending):
    """Source-shaped reverse iterators, inclusive base and cached heads."""
    keys, slots, by_slot = data
    lanes = []
    for lane, cap in enumerate(through or (M,) * 3):
        base = key(owner, lane, 0)
        first = bisect_left(keys, base)
        start = bisect_right(keys, base | cap) - 1
        lanes.append(iter(range(start, first - 1, -1)))
    heads = [next(lane, None) for lane in lanes]
    inspected, emitted = [], []
    for _ in range(limit):
        winner = max(((slots[keys[pos]], i) for i, pos in enumerate(heads)
                      if pos is not None), default=None)
        if winner is None:
            break
        slot, i = winner
        heads[i] = next(lanes[i], None)
        row = by_slot[slot]
        inspected.append(row)
        if not pending or not row.settled:
            emitted.append((slot + 1, row))
    remaining = tuple(keys[p] & M if p is not None else 0 for p in heads)
    return inspected, emitted, remaining if any(remaining) else ()


def walk(initial, extended, raw, owner, through, limit, pending):
    # Independent reference, direct selection by slot from the starting view.
    expected = [r for r in reversed(raw) if r.owner == owner
                and (not through or r.request <= through[r.lane])]
    pages = empty_more = 0
    while True:
        data = extended if pages else initial
        got, printed, nxt = page(data, owner, through, limit, pending)
        assert reverse_page(data, owner, through, limit, pending) == (got, printed, nxt)
        chunk, expected = expected[:limit], expected[limit:]
        assert got == chunk
        assert printed == [(r.slot + 1, r) for r in chunk if not pending or not r.settled]
        pages += 1
        if not expected:
            assert nxt == ()
            return pages, empty_more
        assert nxt == tuple(max((r.request for r in expected if r.lane == l), default=0)
                            for l in LANES)
        assert any(nxt) and chunk
        through = nxt
        empty_more += int(not printed)


def main():
    if not __debug__:
        raise RuntimeError('assertions are required')
    # Synthetic ordered index. Slots include gaps left by other principals.
    # This tests the order relation, independently of admission policy.
    rows = []
    for i in range(1, 36):
        for lane in LANES:
            for owner in (0, 1, 4095):
                if owner == 1 and lane == 2:
                    continue
                request = (1 if i == 1 else M if i == 35 else i * 101) if lane == 0 else i
                rows.append(Row(2 * len(rows), owner, lane, request, i != 3))
    # New rows include a previously absent lane and a previously nonempty one.
    extra = [Row(N - 2, 1, 2, 1, False), Row(N - 1, 4095, 1, 36, False)]
    old, new = index(rows), index(rows + extra)
    caps = [(), (0, 0, 0), (M, M, M), (M - 1, 2, 8), (1, 1, 1),
            (0, M, M), (M, 0, 0), (98, 0, 11), (0, 0, 1)]
    runs = pages = skipped = 0
    for args in product((0, 1, 4095, 2), caps, range(1, 33), (False, True)):
        checked, empty = walk(old, new, rows, *args)
        runs += 1
        pages += checked
        skipped += empty
    assert skipped > 0
    # Fresh reads must still see later admissions and the largest transaction.
    assert page(new, 4095, (), 1, True)[1] == [(N, extra[-1])]
    assert page(new, 1, (), 1, True)[1] == [(N - 1, extra[0])]
    assert page(old, 0, (1, 0, 0), 1, False)[1] == [(1, rows[0])]
    for through, limit in [((1,), 1), ((1, 2), 1), ((0,) * 4, 1),
                           ((0,) * 259, 1), ((), 0), ((), 33), ((), 255)]:
        try:
            page(old, 0, through, limit, False)
        except ValueError:
            continue
        raise AssertionError('malformed input accepted')
    print(f'{runs} walks matched {pages} pages, including {skipped} empty with next.')
    print('Fresh endpoints observed, 7 malformed requests refused.')


if __name__ == '__main__':
    main()

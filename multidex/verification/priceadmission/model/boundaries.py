#!/usr/bin/env python3
"""Compare the positive-mark guard with bounded-width integer comparisons."""
import argparse
import hashlib
from pathlib import Path

SOURCES = {
    "src/backend/main.mo": "d8ecb83df526cf838c53f0fa655b35b3bb78b1be9cf4e14eb1ea5ba8e1467215",
    "src/backend/lib/OrderBook.mo": "7086ce0c5185467361db63db2f8ca2168a6dbaa3722495eb5d38e966055e8d8b",
}
TOP = 2**128 - 1


def original(buy, mark, limit, opposite):
    """Unbounded integer transcription of main.mo, given an existing pool."""
    if not mark:
        return "ok"
    if limit > mark * 100:
        return "high"
    if limit * 100 < mark:
        return "low"
    if opposite is not None and (limit >= opposite if buy else limit <= opposite):
        room = mark * 500 // 10_000
        if limit > mark + room or limit < max(0, mark - room):
            return "collar"
    return "ok"


def bounded(buy, mark, limit, opposite):
    """Both inputs are positive. Each quantity fits in the original width."""
    if 1 + (limit - 1) // 100 > mark:
        return "high"
    if limit < 1 + (mark - 1) // 100:
        return "low"
    if opposite is None or (limit < opposite if buy else limit > opposite):
        return "ok"
    gap = max(limit, mark) - min(limit, mark)
    return "collar" if gap > mark // 20 else "ok"


def compare():
    # Complete small grid, then neighbors of each discontinuity, E8 values
    # and end-of-range values where a product or sum would overflow u128.
    marks = set(range(1, 202)) | {1001, 10**8, 1_234_000_000, 2**64 - 1}
    for pivot in (TOP // 500, TOP // 100, TOP * 20 // 21, TOP):
        marks.update(m for m in (pivot-1, pivot, pivot+1) if m <= TOP)
    results = {name: 0 for name in ("ok", "low", "high", "collar")}
    for mark in sorted(marks):
        limits = {1, TOP}
        if mark <= 201:
            limits.update(range(1, 202))
        for pivot in ((mark+99)//100, mark*100, mark-mark//20, mark+mark//20, mark):
            limits.update(p for p in (pivot-1, pivot, pivot+1) if 0 < p <= TOP)
        for limit in sorted(limits):
            touches = [None, limit]
            if limit > 1:
                touches.append(limit - 1)
            if limit < TOP:
                touches.append(limit + 1)
            for buy in (True, False):
                for touch in touches:
                    case = (buy, mark, limit, touch)
                    expected = original(*case)
                    if bounded(*case) != expected:
                        raise ValueError(f"Different branch at {case}")
                    results[expected] += 1
    if not all(results.values()):
        raise ValueError("Missing branch coverage")
    return {"marks": len(marks), "cases": sum(results.values()), "verdicts": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, help="Optional pinned local Motoko checkout")
    args = parser.parse_args()
    if args.upstream:
        for path, digest in SOURCES.items():
            if hashlib.sha256((args.upstream / path).read_bytes()).hexdigest() != digest:
                raise ValueError(f"Upstream source changed at {path}")
        print("Both original source digests matched.")
    print(compare())

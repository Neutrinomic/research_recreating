#!/usr/bin/env python3
"""Compare the pinned Motoko expression in binary64 with proposed inward E8 rounding."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

REVISION = "087d668bfece20ccdc0646e284c55848b8d407ec"
SCALE = 100_000_000


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def check_source(path):
    head = subprocess.check_output(["git", "-C", path, "rev-parse", "HEAD"], text=True).strip()
    require(head == REVISION, "wrong upstream revision")
    backend = path / "src/backend"
    main = (backend / "main.mo").read_bytes().splitlines(keepends=True)
    fixed = (backend / "lib/Fixed.mo").read_bytes().splitlines(keepends=True)
    require(b"transient let USERS_ONLY_CLAMP_PCT : Float = 0.02;" in main[943]
            and b"public let SCALE : Nat = 100_000_000;" in fixed[23], "scale or percentage drift")
    require(sha256(b"".join(main[3754:3768])).hexdigest() ==
            "db7880960b152449f6b37f1a9b9266551e4f2c26fef5ce5e8868aa22ceadcd71"
            and sha256(b"".join(fixed[40:51])).hexdigest() ==
            "6adadf05a470ead61192491c041cb23afd6b4dedbef669434799c0f1bf8b3077",
            "source expression drift")
    require(sys.float_info.radix == 2 and sys.float_info.mant_dig == 53, "requires binary64")


def compare(ref, limit, buy):
    # Only the users-only branch. None in the proposal means refuse fallback.
    if not ref:
        return limit, None
    price = float(ref) / float(SCALE)
    scaled = price * (1.0 + 0.02 if buy else 1.0 - 0.02)
    legacy = int(scaled * float(SCALE))
    exact = (102 * ref) // 100 if buy else (98 * ref + 99) // 100
    clip = min if buy else max
    return clip(limit, legacy), clip(limit, exact)


def valid(price, ref, limit, buy):
    if not ref:
        return price is None
    if price is None:
        return False
    # Characterize the tightest admissible tick independently of integer division.
    if buy:
        return price <= limit and 100 * price <= 102 * ref and (
            price == limit or 100 * (price + 1) > 102 * ref)
    return price >= limit and 100 * price >= 98 * ref and (
        price == limit or 100 * (price - 1) < 98 * ref)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, default=Path("/tmp/public-multidex"))
    check_source(parser.parse_args().upstream)
    result = {"reference": REVISION, "scale": SCALE, "wideMarksPerSide": 1001}
    mid = 10 * SCALE
    for buy, wide, tight in [(True, 12 * SCALE, 1_010_000_000), (False, 8 * SCALE, 990_000_000)]:
        side = "buy" if buy else "sell"
        changed = []
        for ref in range(mid - 500, mid + 501):
            old, new = compare(ref, wide, buy)
            require(valid(new, ref, wide, buy), f"invalid {side} collar at {ref}")
            if old != new:
                require(new == old + 1, f"unexpected discrepancy at {ref}")
                changed.append((ref, old, new))
        require(len(changed) == (4 if buy else 986), "comparison drift")
        require(compare(mid, tight, buy) == (tight, tight), "tighter customer limit lost")
        require(all(compare(r, wide, buy) == (wide, None) for r in (0, None)), "missing mark drift")
        mark = mid + 1
        price = compare(mark, wide, buy)[1]
        bad = ((price + (1 if buy else -1), mark, wide), (price, mark, tight), (wide, 0, wide))
        require(all(not valid(p, r, cap, buy) for p, r, cap in bad), "missed fault control")
        result[side] = {"changed": len(changed), "firstRefLegacyProposed": changed[0], "faults": len(bad)}
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()

"""Finite queue projection for a future staged replacement. No canister code."""
CAP = 128


def require(test, message):
    if not test:
        raise ValueError(message)


def project(rows, n, parent, successor, *, early=False, reuse=False):
    """Retire the old active row before attempting to reuse a bounded slot."""
    out = list(rows)
    if early and successor:
        out[n] = successor
    kept = 0
    for i in range(n):
        if out[i] != parent:
            out[kept] = out[i]
            kept += 1
        elif reuse and successor:
            out[kept] = successor
            kept += 1
    if successor and not reuse:
        out[kept] = successor
        kept += 1
    for i in range(kept, n):
        out[i] = None
    return out, kept


def check():
    count = overflow = priority = 0
    for n in range(1, CAP + 1):
        # Sparse consecutive ranks stand for the live prefix after arbitrary
        # historical compaction. All remaining working slots are makers.
        rows = [3 * i + 2 for i in range(n)] + [None] * (CAP - n)
        makers = CAP - n
        for position in range(n):
            for child in (None, 3 * CAP + 1):
                expected = rows[:position] + rows[position + 1:n] + ([child] if child else [])
                active, kept = project(rows, n, rows[position], child)
                require(active == expected + [None] * (CAP - len(expected)), (n, position, child))
                require(kept == len(expected) and makers + kept <= CAP, "slot accounting")
                count += 1
                if child and n == CAP:
                    try:
                        project(rows, n, rows[position], child, early=True)
                    except IndexError:
                        overflow += 1
                if child and position < n - 1:
                    wrong, _ = project(rows, n, rows[position], child, reuse=True)
                    priority += wrong[:kept] != expected
    require((count, overflow, priority) == (16512, 128, 8128), "missing queue checks")
    print(f"{count} queue projections. Controls detected {overflow} early appends and "
          f"{priority} priority inversions.")


if __name__ == "__main__":
    check()

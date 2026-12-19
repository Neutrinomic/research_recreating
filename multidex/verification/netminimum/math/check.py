#!/usr/bin/env python3
"""Reproduce the T-09 integer proofs and differential design tests offline."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CAP, RADIX, MAX = 10**28, 2**64, 2**128 - 1
SEED = 0x540900EF
MARKETS = {"ckBTC": 8, "ckETH": 18, "ICP": 8, "ckSOL": 9}
CASES = []


def prove(name, premise, claim, example):
    CASES.append(("proof", name, f"{premise} (not (and {claim}))"))
    CASES.append(("witness", name, f"{premise} {claim} {example}"))


def fault(name, example):
    CASES.append(("control", name, example))


prove("split", "(capped a) (= x (div a B)) (= y (mod a B))",
      "(small x) (limb y) (= a (+ (* B x) y))", "(= a M)")
prove("partial_products", "(limb x) (limb y) (small a) (small b)",
      """(fits (* x y)) (limb (div (* x y) B))
         (<= (* x b) (* (- B 1) (- H 1))) (<= (* a y) (* (- H 1) (- B 1)))
         (<= (* a b) (* (- H 1) (- H 1)))""",
      "(= x (- B 1)) (= y x) (= a (- H 1)) (= b a)")
prove("carry_bounds",
      """(limb c) (>= x 0) (>= y 0) (>= z 0)
         (<= x (* (- H 1) (- B 1))) (<= y (* (- H 1) (- B 1)))
         (<= z (* (- H 1) (- H 1))) (= m (+ x y c)) (= h (+ z (div m B)))""",
      "(fits x) (fits y) (fits (+ x y)) (fits m) (limb h) (limb (mod m B))",
      "(= c (- B 1)) (= x (* (- H 1) (- B 1))) (= y x) (= z (* (- H 1) (- H 1)))")
prove("reconstruction",
      """(= a (+ (* B x) y)) (= b (+ (* B z) t))
         (= (* y t) (+ (* B c) l)) (= (+ (* x t) (* y z) c) (+ (* B k) m))
         (= h (+ (* x z) k))""",
      "(= (* a b) (val h m l))",
      """(= x 1) (= z 1) (= y (- B 1)) (= t y) (= c (- B 2))
         (= l 1) (= k 2) (= m (- B 4))""")
prove("lexicographic_order", "(limb h) (limb m) (limb l) (limb x) (limb y) (limb z)",
      "(= (ge h m l x y z) (>= (val h m l) (val x y z)))",
      "(= h x) (= m (+ y 1)) (= l 0) (= z (- B 1))")

# r requested, s sold, n net destination, a absolute, f full-size minimum.
DOMAIN = """(> r 0) (> s 0) (<= s r) (>= n 0) (> a 0) (> f 0)"""
THRESHOLD = DOMAIN + """ (= x (* s f)) (= q (div (+ x (- r 1)) r))
    (= t (ite (>= a q) a q))"""
prove("proportional_ceiling", THRESHOLD,
      """(>= q 0) (<= q f) (< (* (- q 1) r) x) (<= x (* q r))
         (= (>= (* n r) x) (>= n q))""",
      "(= r 11) (= s 5) (= f 9) (= a 1) (= q 5) (= n 4)")
prove("independent_minima", THRESHOLD,
      """(> t 0) (= (protects r s n a f) (>= n t))
         (protects r s t a f) (not (protects r s (- t 1) a f))""",
      "(= r 10) (= s 4) (= f 15) (= a 6) (= n 6)")
prove("full_size", DOMAIN + " (= s r)",
      "(= (protects r s n a f) (and (>= n a) (>= n f)))",
      "(= r M) (= n M) (= a M) (= f M)")
prove("invalid_or_empty",
      "(or (<= a 0) (<= f 0) (<= r 0) (<= s 0) (> s r) (<= n 0))",
      "(not (protects r s n a f))", "(= r 10) (= s 11) (= a 1) (= f 1) (= n M)")
prove("scale_cancellation", DOMAIN + " (> d 0) (> e 0)",
      """(= (protects r s n a f)
            (protects (* r d) (* s d) (* n e) (* a e) (* f e)))""",
      "(= r 2) (= s 1) (= n 3) (= f 6) (= a 2) (= d 1000000000) (= e 1000000000000000000)")
prove("no_cash_subsidy",
      """(>= g 0) (>= h 0) (>= x 0) (>= y 0) (<= x g) (<= y h)
         (>= c 0) (>= l 0) (= t (- g x h y)) (= z (+ c t))""",
      """(= (>= (- g x) (+ h y)) (>= z c))
         (=> (>= t 0) (and (>= z 0) (>= (+ z l) (+ c l))))""",
      "(= g 1001) (= h 999) (= x 1) (= y 0) (= c 0) (= l 20) (= t 1)")

# One source fill and one destination fill with E8 prices, six quote decimals.
LEG_LIMITS = """(= p 9500000000) (= k 1050000000)
    (>= (* p 100) (* 10000000000 95)) (<= (* k 100) (* 1000000000 105))
    (= r 1000000000) (= s r) (= g (cost s p 1000000000))
    (= (net g) 94905000) (= t 902954199)
    (= (debit (cost t k 100000000)) (net g))
    (= (debit (cost (+ t 1) k 100000000)) (+ 1 (net g)))"""
prove("price_limits_do_not_guarantee_output",
      LEG_LIMITS + " (> n 0) (<= (debit (cost n k 100000000)) (net g))",
      "(<= n t) (not (protects r s n 1 950000000))", "(= n t)")
fault("price_only", LEG_LIMITS + " (not (protects r s t 950000000 950000000))")
fault("skip_absolute", """(>= (* 3 10) (* 5 4)) (not (protects 10 4 3 4 5))""")
fault("skip_proportional", "(>= 3 3) (not (protects 10 4 3 3 10))")
fault("floor_fraction", "(>= 1 (div (* 4 1) 3)) (not (protects 3 1 1 1 4))")
fault("scale_absolute", "(>= 3 (div (* 4 4) 10)) (not (protects 10 4 3 4 5))")
fault("strict_comparison", "(protects 10 4 6 6 15) (not (> (* 6 10) (* 15 4)))")
fault("saturate_product", """(= n (- M 2)) (= f (- M 1)) (= s f)
    (> (* n M) U) (= (+ (* n M) 1) (* f s)) (not (protects M s n 1 f))""")
fault("truncate_product", """(= x (+ U 1)) (= f (+ (div U M) 1)) (= n (- f 1))
    (>= (mod (* n M) x) (mod (* f M) x)) (not (protects M M n 1 f))""")
fault("gross_subsidy", """(= g (cost 2000000000 10010000000 1000000000))
    (= h (cost 200000000 10000000000 100000000))
    (= (net g) 199999800) (= (debit h) 200200000) (>= g (debit h))
    (= c 5000000) (= l 20000000) (= z (- (+ c (net g)) (debit h)))
    (>= z 0) (>= (+ z l) l) (= (- c z) 200200)""")
fault("omit_buy_fee", """(= g 1001) (= h 1000)
    (= h (net g)) (> (debit h) (net g))""")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def vectors():
    # Explicit maximum, one-product-unit gap, and low-limb carry boundaries.
    yield "maximum", (CAP, CAP, CAP, CAP, CAP)
    yield "unit_gap", (CAP, CAP - 1, CAP - 2, 1, CAP - 1)
    yield "price_example", (10**9, 10**9, 902954199, 950000000, 950000000)
    for i in range(5):
        for value in (0, CAP + 1, MAX):
            row = [1] * 5
            row[i] = value
            yield "invalid", tuple(row)
    yield "oversold", (1, 2, 3, 1, 1)
    for a in (0, 1, RADIX - 1, RADIX, RADIX + 1, CAP - 1, CAP):
        for b in (0, 1, RADIX - 1, RADIX, RADIX + 1, CAP - 1, CAP):
            yield "boundaries", (a, a, b, b, b)

    # A local deterministic stream avoids dependency on Python's RNG version.
    state = SEED

    def pick(limit):
        nonlocal state
        state = (state * 47026247687942121848144207491837523525 + 1) & MAX
        return state % limit + 1

    for source, sd in MARKETS.items():
        for target, td in MARKETS.items():
            if source == target:
                continue
            label = f"{source}/{target}"
            for _ in range(128):
                requested = pick(100 * 10**sd)
                sold = pick(requested)
                full = pick(100 * 10**td)
                q = (full * sold + requested - 1) // requested
                # Each floor binds alone and both bind together.
                for absolute in (max(1, q - 1), q, q + 1):
                    threshold = max(q, absolute)
                    for received in (threshold - 1, threshold, threshold + 1):
                        yield label, (requested, sold, received, absolute, full)
    for _ in range(4096):
        r = pick(CAP)
        yield "wide", (r, pick(r), pick(CAP), pick(CAP), pick(CAP))


def differential(out):
    compiler = ["rustup", "run", "1.91.1", "rustc"]
    rust = subprocess.check_output([*compiler, "-V"], text=True).strip()
    exe = out / "reference"
    subprocess.run([*compiler, "--edition=2021", "-C", "overflow-checks=yes", HERE / "reference.rs",
                    "-o", exe], env={**os.environ, "TMPDIR": str(out)}, check=True)
    inputs, oracle = out / "vectors.txt", out / "expected.txt"
    counts = dict(accepted=0, rejected=0, range=0, both_over_u128=0)
    pairs = set()
    with inputs.open("w") as data, oracle.open("w") as expected:
        for group, row in vectors():
            if "/" in group:
                pairs.add(group)
            print(*row, file=data)
            r, s, n, a, f = row
            if max(row) > CAP:
                counts["range"] += 1
                print("range", file=expected)
                continue
            left, right = n * r, f * s
            counts["both_over_u128"] += int(min(left, right) > MAX)
            # Compare with a separately rounded-up threshold in Python integers.
            ok = 0 < s <= r and min(a, f) > 0 and n >= max(a, -(-f * s // r))
            if group in ("invalid", "oversold", "unit_gap", "price_example") and ok:
                raise SystemExit(f"Reference incorrectly admitted {group} {row}")
            counts["accepted" if ok else "rejected"] += 1
            print(f"{left:048x} {right:048x} {int(ok)}", file=expected)
    actual = out / "actual.txt"
    with inputs.open("rb") as data, actual.open("wb") as result:
        subprocess.run([exe], stdin=data, stdout=result, check=True, timeout=30)
    if actual.read_bytes() != oracle.read_bytes():
        raise SystemExit(f"Rust comparator mismatch in {out}")
    return dict(rust=rust, seed=SEED, markets=MARKETS, directed_pairs=len(pairs), counts=counts,
                vectors_sha256=digest(inputs), output_sha256=digest(actual))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    solver = subprocess.check_output(["z3", "-version"], text=True).strip()
    if solver.split()[:3] != ["Z3", "version", "4.15.4"]:
        raise SystemExit(f"Expected Z3 4.15.4, found {solver}")
    sources = {name: digest(HERE / name) for name in ("rules.smt2", "reference.rs", "check.py")}
    # Pin only the relevant paragraphs of the two living design documents.
    for text, prefix, label in [("MULTIDEX.md", "- **T-09 ", "T-09"),
                                ("MULTIDEX.md", "T-09 governs the opt-in", "C4-paired-consent"),
                                ("SAFETY_AND_FAIRNESS.md", "A 5% bound", "price-example"),
                                ("SAFETY_AND_FAIRNESS.md", "Bind the original maximum source", "floors"),
                                ("SAFETY_AND_FAIRNESS.md", "The [whole-lot model]", "cash-subsidy")]:
        line, = [s for s in (ROOT / text).read_text().splitlines() if s.startswith(prefix)]
        sources[f"{text}#{label}"] = hashlib.sha256(line.encode()).hexdigest()
    model = (HERE / "rules.smt2").read_text()
    rows = {}
    for kind, name, terms in CASES:
        key = f"{kind}-{name}"
        query = out / (key + ".smt2")
        query.write_text(model + f"\n(assert (and {terms}))\n(check-sat)\n")
        run = subprocess.run(["z3", "-T:5", query], text=True, capture_output=True, timeout=10)
        (out / (key + ".txt")).write_text(run.stdout + run.stderr)
        answer = run.stdout.strip()
        if run.returncode or run.stderr or answer != ("unsat" if kind == "proof" else "sat"):
            raise SystemExit(f"Unexpected result for {key} in {out}: {answer}")
        rows[key] = dict(result=answer, query_sha256=digest(query))
    counts = {kind: sum(k == kind for k, _, _ in CASES) for kind in ("proof", "witness", "control")}
    report = dict(solver=solver, sources=sources, counts=counts, differential=differential(out), cases=rows)
    summary = out / "summary.json"
    summary.write_text(json.dumps(report, indent=2) + "\n")
    if args.check and summary.read_bytes() != (HERE / "summary.json").read_bytes():
        raise SystemExit(f"Review differences in {summary}")
    print(json.dumps(dict(**counts, **report["differential"]["counts"])))


if __name__ == "__main__":
    main()

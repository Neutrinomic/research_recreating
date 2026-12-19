#!/usr/bin/env python3
"""Reproduce the T-09 sizing arithmetic and local reference comparisons."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

sys.dont_write_bytecode = True
from vectors import cases, solve, SCALES, SEED

HERE = Path(__file__).resolve().parent
QUERIES = []


def prove(name, premise, claim, example):
    QUERIES.append(("proof", name, f"{premise} (not (and {claim}))"))
    QUERIES.append(("witness", name, f"{premise} {claim} {example}"))


def fault(name, example):
    QUERIES.append(("control", name, example))


prove("buy_gross", "(>= b 0) (>= x 0) (= g (maxGross b))",
      """(>= g 0) (<= g b) (<= (debit g) b) (> (debit (+ g 1)) b)
         (= (<= (debit x) b) (<= x g))""",
      "(= b 1000) (= x 1000) (= g 999)")
prove("sell_gross", "(> r 0) (>= x 0) (= g (minGross r))",
      """(>= g r) (= (net g) r) (< (net (- g 1)) r)
         (= (>= (net x) r) (>= x g))""",
      "(= r 999) (= x 1000) (= g 999) (= (net x) r)")
prove("monotone_slices", "(>= x 0) (>= y x)",
      "(<= (debit x) (debit y)) (<= (net x) (net y)) (<= (- (net y) (net x)) (- y x))",
      "(= x 1999) (= y 2000)")

# The Euclidean intervals here are independent of scale. x is a wide
# numerator and p the divisor. round_up never constructs x+p-1 in u128.
prove("round_up",
      """(> p 0) (> x 0) (= q (div x p)) (= r (mod x p))
         (= n (+ q (ite (= r 0) 0 1)))""",
      """(reduced r p) (= x (+ (* p q) r)) (= n (ceiling x p))
         (>= n 1) (< (* (- n 1) p) x) (<= x (* n p))""",
      "(= p U) (= x (* M 100000000000000000000)) (> x U)")

TRADE = """(> p 0) (> d 0) (>= n 0) (>= g 0)
    (<= (* g d) (* n p)) (< (* n p) (* (+ g 1) d))"""
prove("buy_boundary", TRADE + " (>= h 0) (= x (* (+ h 1) d))",
      "(= (<= g h) (< (* n p) x))",
      "(= h (maxGross 999)) (= d 100) (= p 50) (= n 1999) (= g 999)")
prove("sell_boundary", TRADE + " (> h 0) (= x (* h d))",
      "(= (>= g h) (>= (* n p) x))",
      "(= h (minGross 1000)) (= d 100) (= p 50) (= n 2002) (= g 1001)")

# Let t be ceil(x/p). Then t-1 is the last admissible buy and t is the
# first sufficient sale. If the branch needs inversion then the available
# maker quantity m has already crossed x. The rounded quotient fits.
prove("terminal_quantity",
      """(> p 0) (> x 0) (> m 0) (<= m M) (<= x (* m p)) (>= n 0)
         (< (* (- t 1) p) x) (<= x (* t p))""",
      """(> t 0) (<= t m) (fit t) (fit (- t 1))
         (= (< (* n p) x) (<= n (- t 1))) (= (>= (* n p) x) (>= n t))""",
      "(= n M) (= m M) (= p U) (= x (* n p)) (= t M)")
prove("gross_overshoot", TRADE + """
         (> h 0) (< (* (- n 1) p) (* h d)) (<= (* h d) (* n p))
         (> k 0) (<= p (* k d))""",
      "(>= g h) (< g (+ h k))",
      "(= d 100) (= p 500) (= h 1) (= n 1) (= g 5) (= k 5)")
prove("sale_change",
      """(> r 0) (= h (minGross r)) (>= g h) (< g (+ h k)) (= z (- (net g) r))""",
      "(>= z 0) (< z k)",
      "(= r 1) (= g 5) (= k 5) (= z 4)")

prove("net_provenance",
      """(> b 0) (>= c 0) (>= f 0) (< f b) (= r (- b f))
         (>= g 0) (>= (net g) r) (= x (+ f (net g))) (= y (- x b))""",
      "(>= y 0) (= y (- (net g) r)) (= (+ c y b) (+ c x)) (>= (+ c y) c)",
      "(= b 1000) (= f 1) (= g 1000) (= c 25) (= y 0)")
prove("positive_and_no_overfill",
      TRADE + """ (>= f 0) (<= f m) (<= n (- m f))""",
      """(= (> g 0) (>= (* n p) d)) (>= (- m f n) 0)
         (= m (+ f n (- m f n)))""",
      "(= p 50) (= d 100) (= n 1) (= m 10) (= f 9) (= g 0)")
prove("destination_cap",
      """(>= q 0) (<= q M) (>= n 0) (<= n M) (= r (- M q)) (= t (ite (<= n r) n r))
         (>= s 0) (<= s n) (<= (+ q s) M)""",
      "(fit r) (<= t n) (<= (+ q t) M) (>= t s)",
      "(= q (- M 1)) (= n 10) (= t 1) (= s 1)")
prove("maker_priority",
      """(fit g) (fit h) (> n 0) (> m 0) (distinct n m)
         (= a (- U g)) (= b (- U h))""",
      """(fit a) (fit b) (= (or (< a b) (and (= a b) (< n m)))
                        (or (> g h) (and (= g h) (< n m))))""",
      "(= g U) (= h U) (= n 7) (= m 9)")

prove("quote_bounds",
      """(>= b 0) (<= b (* 128 M)) (> r 0) (<= r M)
         (>= g 0) (<= g M) (>= h 0) (<= h (* 127 (debit M)))""",
      """(fit (+ b 1)) (fit (+ (maxGross b) 1)) (fit (minGross r))
         (fit (+ h (debit g))) (fit (+ h (net g)))""",
      "(= b (* 128 M)) (= r M) (= g M) (= h (* 127 (debit M)))")
prove("safe_add",
      "(> d 0) (fit d) (reduced a d) (reduced b d) (= z (addmod a b d))",
      """(fit (- d b)) (fit z) (reduced z d) (= (+ a b) (+ z (* (carry a b d) d)))
         (=> (< a (- d b)) (fit (+ a b)))""",
      "(= d U) (= a (- d 1)) (= b 1) (= z 0)")
prove("carry_twice",
      """(> d 0) (fit d) (reduced r d) (reduced x d)
         (= y (addmod r r d)) (= z (addmod y x d)) (= c (+ (carry r r d) (carry y x d)))""",
      "(reduced z d) (<= 0 c) (<= c 2) (= (+ (* 2 r) x) (+ (* c d) z))",
      "(= d U) (= r (- d 1)) (= x r) (= c 2)")
prove("wide_step",
      """(> d 0) (fit d) (fit a) (fit q) (fit h) (>= n 0) (or (= b 0) (= b 1))
         (reduced r d) (reduced x d) (reduced z d) (<= 0 c) (<= c 2)
         (= a (+ (* d h) x)) (= (* a n) (+ (* d q) r))
         (= (+ (* 2 r) (* b x)) (+ (* c d) z))
         (= v (* 2 q)) (= w (+ v (* b h))) (= t (+ w c))""",
      """(>= t q) (= (* a (+ (* 2 n) b)) (+ (* d t) z))
         (fit (* b x)) (fit (* b h))
         (= (fit t) (and (<= q (div U 2)) (<= (* b h) (- U v)) (<= c (- U w))))""",
      "(= d U) (= a (- U 1)) (= n 1) (= b 1) (= q 0) (= h 0) (= c 2)")

fault("conservative_buy", """(= b 999) (= q (div (* b 1000) 1001))
    (< q (upper b 100 100)) (= (debit (+ q 1)) b)""")
fault("strict_upper", "(= b 999) (= q (ceiling (* (+ 1 (maxGross b)) 100) 100)) (> (debit q) b)")
fault("ignore_buy_fee", "(= b 1000) (> (debit b) b)")
fault("sale_overround", "(= r 999) (= g (+ r (div r 999))) (= (net g) r) (= (net (- g 1)) r)")
fault("ignore_sale_fee", "(= r 1000) (< (net r) r)")
fault("sale_floor", "(= r 2) (= s (div (* (minGross r) 100) 150)) (< (net (gross s 150 100)) r)")
fault("whole_on_equal_net", "(= n 1000) (= r (net n)) (< (lower r 100 100) n)")
fault("fee_after_sum", "(= g 999) (= h 1) (> (debit (+ g h)) (+ (debit g) (debit h)))")
fault("reuse_previous", "(= m 10) (= f 9) (= n 2) (<= n m) (> (+ f n) m)")
fault("per_maker_cap", "(= m (- M 1)) (= n 2) (<= m M) (<= n M) (> (+ m n) M)")
fault("free_dust", "(= q (upper 0 50 100)) (> q 0) (= (gross q 50 100) 0)")
fault("cash_subsidy", """(= b 200200000) (= g 200200000) (= c 5000000)
    (>= g b) (< (net g) b) (>= (+ (net g) c) b)""")
fault("wrap_inverse", """(= p 100000000000000000000) (= x (* M p)) (> x U)
    (< (ceiling (mod x (+ U 1)) p) (ceiling x p))""")
fault("unnecessary_inverse", """(= p 1) (= d 100000000000000000000) (= b M)
    (<= (debit (gross M p d)) b) (> (upper b p d) U)""")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def compare(out):
    compiler = ["rustup", "run", "1.91.1", "rustc"]
    version = subprocess.check_output([*compiler, "-V"], text=True).strip()
    exe = out / "reference"
    subprocess.run([*compiler, "--edition=2021", "-C", "overflow-checks=yes", HERE / "reference.rs",
                    "-o", exe], env={**os.environ, "TMPDIR": str(out)}, check=True)
    inputs, oracle, actual = [out / (s + ".txt") for s in ("vectors", "oracle", "actual")]
    counts = dict(tiny=0, native=0, directed=0, invalid=0)
    pairs = set()
    with inputs.open("w") as data, oracle.open("w") as expected:
        for case in cases():
            print(case.line(), file=data)
            print(solve(case), file=expected)
            if "/" in case.tag:
                pairs.add(case.tag)
                counts["native"] += 1
            else:
                counts[case.tag if case.tag in counts else "directed"] += 1
    with inputs.open("rb") as data, actual.open("wb") as result:
        subprocess.run([exe], stdin=data, stdout=result, check=True, timeout=30)
    if actual.read_bytes() != oracle.read_bytes():
        raise SystemExit(f"Reference mismatch in {out}")
    return dict(rust=version, seed=SEED, scales=SCALES, directed_pairs=len(pairs), counts=counts,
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
    sources = {f: digest(HERE / f) for f in ("check.py", "rules.smt2", "reference.rs", "vectors.py")}
    model = (HERE / "rules.smt2").read_text()
    rows = {}
    failed = []
    for kind, name, terms in QUERIES:
        key = f"{kind}-{name}"
        query = out / (key + ".smt2")
        query.write_text(model + f"\n(assert (and {terms}))\n(check-sat)\n")
        run = subprocess.run(["z3", "-T:5", query], text=True, capture_output=True, timeout=10)
        (out / (key + ".txt")).write_text(run.stdout + run.stderr)
        answer = run.stdout.strip()
        if run.returncode or run.stderr or answer != ("unsat" if kind == "proof" else "sat"):
            failed.append(key)
        rows[key] = dict(result=answer, query_sha256=digest(query))
    counts = {kind: sum(k == kind for k, _, _ in QUERIES) for kind in ("proof", "witness", "control")}
    report = dict(solver=solver, sources=sources, counts=counts, differential=compare(out), cases=rows)
    summary = out / "summary.json"
    summary.write_text(json.dumps(report, indent=2) + "\n")
    if failed:
        raise SystemExit(f"Unexpected result for {failed} in {out}")
    if args.check and summary.read_bytes() != (HERE / "summary.json").read_bytes():
        raise SystemExit(f"Review differences in {summary}")
    print(json.dumps(dict(**counts, **report["differential"]["counts"])))


if __name__ == "__main__":
    main()

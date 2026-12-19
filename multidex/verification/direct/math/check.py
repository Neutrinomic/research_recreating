#!/usr/bin/env python3
"""Check local D-21 arithmetic obligations with the standalone Z3 executable."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
RULES = HERE / "rules.smt2"
SOURCES = [Path(__file__).resolve(), RULES] + [
    ROOT / "exchange/src" / filename for filename in
    ("state.rs", "spot.rs", "spot/units.rs", "spot/route/direct.rs")
]
CASES = []


def lemma(name, domain, claim, example):
    """Prove by refutation. Also require a concrete non-vacuous premise."""
    CASES.append(("proof", name, f"{domain} (not (and {claim}))"))
    CASES.append(("witness", name, f"{domain} {example} {claim}"))


def witness(name, terms):
    CASES.append(("witness", name, terms))


def control(name, counterexample):
    CASES.append(("control", name, counterexample))


# The Euclidean division law supplies the intervals in the subsequent lemmas.
lemma("floor_interval", "(>= a 0) (> d 0) (= q (div a d)) (= r (mod a d))",
      "(>= q 0) (reduced r d) (= (+ (* d q) r) a) (<= (* q d) a) (< a (* (+ q 1) d))",
      "(= a 1000000000000000000000000000000000000000000000000) (= d U) (> r 0)")

lemma("cash_ceiling", "(>= b 0) (= g (limitGross b))",
      """(>= g 0) (<= g b) (<= (reserve g) b) (> (reserve (+ g 1)) b)
         (<= (debit g) b) (<= (- b (debit g)) 1)""",
      "(= b 1002) (= g 1000)")

# For q=floor(g*D/p), v=q*p. Eliminating q makes the remaining
# inequalities linear at each deployed scale. No maker-size assumption.
for decimals in (8, 9, 18):
    scale = 10 ** (decimals + 2)
    lemma(f"size_and_change_d{decimals}",
          f"""(>= b 0) (> p 0) (= g (limitGross b)) (>= v 0)
              (<= v (* g {scale})) (< (* g {scale}) (+ v p))
              (= x (div v {scale})) (= c (ceil v {scale})) (= h (ceil p {scale}))""",
          f"""(<= 0 x) (<= x c) (<= c g) (<= (debit x) (reserve c))
              (<= (reserve c) b) (> (reserve (ceil (+ v p) {scale})) b)
              (<= (- g x) h) (<= 0 (- b (debit x)))
              (<= (- b (debit x)) (+ 1 h (ceil h 1000)))""",
          f"""(= b 1002) (= p {51 * scale // 100}) (= v (* 1960 p))
              (= x 999) (= (- b (debit x)) 3)""")

lemma("strict_shrink",
      """(>= b 0) (> d 0) (> p 0) (>= n 0) (>= q 0)
         (<= (* q p) (* (limitGross b) d))
         (>= g 0) (<= (* g d) (* n p)) (> (debit g) b)""",
      "(< q n)",
      "(= b 1002) (= p 51) (= d 100) (= n 3000) (= q 1960) (= g 1530)")

lemma("whole_or_shrunk_debit",
      """(>= b 0) (>= w 0) (>= x 0) (<= x (limitGross b))
         (= g (ite (> (debit w) b) x w))""",
      """(<= 0 g) (<= g w) (<= (debit g) b)
         (=> (<= (debit w) b) (= (debit g) (debit w)))
         (=> (> (debit w) b) (< g w))""",
      "(= w 999) (= b 999) (= x 998) (= g 999)")

lemma("remaining_funds",
      """(>= a b) (>= b 0) (>= s 0) (<= s b) (= r (- b s))
         (>= g 0) (<= (debit g) r) (= t (+ s (debit g)))""",
      "(<= s t) (<= t b) (<= t a) (>= (- r (debit g)) 0) (= (- b t) (- r (debit g)))",
      "(= a 8000) (= b 6903) (= s 5004) (= g 1896) (= t 6901)")

# A resting bid reserves two ceilings. Removing a slice must leave enough
# for its execution and the newly rounded hold on the unfilled quantity.
lemma("bid_hold_after_slice",
      """(> d 0) (>= x 0) (>= y 0) (>= h 0) (>= t 0) (>= g 0)
         (>= (* h d) (+ x y)) (< (* t d) (+ y d)) (<= (* g d) x)""",
      """(>= h (+ g t)) (>= (reserve h) (+ (reserve t) (debit g)))
         (>= (reserve h) (+ (reserve t) g (mf g)))""",
      "(= d 100) (= x 200050) (= y 150) (= h 2002) (= t 2) (= g 2000)")

# A prefix with n base atoms has gross h and taker fee f. Appending
# q atoms at p <= cap c preserves a weighted upper bound on that prefix.
lemma("fok_append",
      """(>= n 0) (>= h 0) (>= f 0) (> d 0) (> q 0) (> p 0) (<= p c) (> g 0)
         (<= (* h d) (* n c)) (<= (* 1000 f) h) (<= (* g d) (* q p))""",
      """(<= (* (+ h g) d) (* (+ n q) c))
         (<= (* 1000 (+ f (tf g))) (+ h g))""",
      "(= n 10000) (= h 5000) (= f 4) (= q 1122) (= d 100) (= p 51) (= c 62) (= g 572)")

lemma("fok_prefix_debit",
      """(>= b 0) (> d 0) (> c 0) (>= n 0) (<= n t) (>= h 0) (>= f 0)
         (<= (* t c) (* (limitGross b) d)) (<= (* h d) (* n c)) (<= (* 1000 f) h)""",
      "(<= h (limitGross b)) (<= f (tf h)) (<= (+ h f) b)",
      "(= b 6903) (= d 100) (= c 62) (= t 11122) (= n t) (= h 5572) (= f 4)")

lemma("fee_rounding_append", "(>= a 0) (>= b 0)",
      """(<= (+ (tf a) (tf b)) (tf (+ a b))) (<= (tf (+ a b)) (+ 1 (tf a) (tf b)))
         (<= (+ (mf a) (mf b)) (mf (+ a b))) (<= (mf (+ a b)) (+ 1 (mf a) (mf b)))""",
      "(= a 999) (= b 1001)")

lemma("slice_conservation", "(> g 0) (= v (vault g)) (= t (treasury g))",
      """(>= v 0) (<= v t) (<= t (+ v 1)) (= (- t v) (mod (+ (mf g) (tf g)) 2))
         (<= 0 (mf g)) (<= (mf g) (tf g)) (< (tf g) g)
         (= (debit g) (+ (- g (mf g)) v t))
         (= (+ g (mf g)) (+ (- g (tf g)) v t))""",
      "(= g 2001) (= v 1) (= t 2)")

lemma("sale_net_gate",
      """(> g 0) (>= f 0) (<= (* f 1000) g) (> m 0) (> n 0) (<= n t)
         (= x (- g f))""",
      """(>= x 1) (>= x (- g (tf g))) (<= x g)
         (= (accepted false exact own n t g f m)
            (and (not own) (or (not exact) (= n t)) (>= g (+ m f))))""",
      "(= g 5981) (= f 4) (= m 5977) (= n 12003) (= t 12004) (not own) (not exact)")

lemma("buy_minimum_and_exactness",
      """(>= g 0) (>= f 0) (> m 0) (>= n 0) (>= t 0)
         (accepted true exact own n t g f m)""",
      "(not own) (>= n m) (=> exact (= n t))",
      "(= g 5572) (= f 4) (= m 11122) (= n 11122) (= t n) exact (not own)")

# Bounds conditional on input admission and a valid book of at most 128
# makers, each with full gross <= M. A product itself need not fit u128.
lemma("ledger_bounds",
      """(<= 0 b) (<= b M) (<= 0 g) (<= g M) (<= 0 h) (<= h (* 127 M))
         (<= 0 f) (<= (* 1000 f) h) (digit r)""",
      """(fits (* b 1000)) (fits (reserve (+ g r))) (fits (debit g))
         (fits (+ (tf g) (mf g))) (fits (+ h g)) (fits (+ f (tf g)))
         (fits (+ h g f (tf g))) (fits (- (+ h g) (+ f (tf g))))""",
      "(= b M) (= g M) (= h (* 127 M)) (= f (tf h)) (= r 1)")

REDUCED = "(> d 0) (fits d) (reduced r d) (reduced x d)"
lemma("small_divisor", REDUCED + " (<= d (div U 3)) (= s (+ (* 2 r) x))",
      "(fits (* 2 r)) (fits s) (<= 0 (div s d)) (<= (div s d) 2) (reduced (mod s d) d)",
      "(= d (div U 3)) (= r (- d 1)) (= x r) (= (div s d) 2)")

lemma("one_safe_add", REDUCED + " (= y (addmod r x d)) (= c (carry r x d))",
      """(fits (- d x)) (fits y) (reduced y d) (digit c)
         (=> (= c 0) (fits (+ r x))) (=> (= c 1) (>= r (- d x)))
         (= (+ r x) (+ y (* c d)))""",
      "(= d U) (= r (- d 1)) (= x 1) (= c 1) (= y 0)")

lemma("wide_divisor", REDUCED + """ (> d (div U 3)) (= y (addmod r r d))
         (= z (addmod y x d)) (= c (+ (carry r r d) (carry y x d)))""",
      """(reduced y d) (reduced z d) (<= 0 c) (<= c 2)
         (= (+ (* 2 r) x) (+ (* c d) z))""",
      "(= d U) (= r (- d 1)) (= x r) (= c 2) (= z (- d 3))")

# Prefix n of the multiplier, next bit b, a=d*h+x and a*n=d*q+r.
# Both branches above implement the same reduced remainder z and carry c.
lemma("quotient_recurrence",
      """(> d 0) (>= a 0) (>= n 0) (>= h 0) (>= q 0) (digit b)
         (reduced x d) (reduced r d) (reduced z d) (<= 0 c) (<= c 2)
         (= a (+ (* d h) x)) (= (* a n) (+ (* d q) r))
         (= (+ (* 2 r) (* b x)) (+ (* c d) z)) (= w (+ (* 2 q) (* b h) c))""",
      "(>= w q) (= (* a (+ (* 2 n) b)) (+ (* d w) z))",
      "(= d U) (= a (- U 1)) (= n 1) (= b 1) (= q 0) (= h 0) (= c 2)")

lemma("checked_quotient",
      """(fits q) (fits h) (digit b) (<= 0 c) (<= c 2)
         (= x (* 2 q)) (= y (+ x (* b h))) (= z (+ y c))""",
      """(fits (* b h)) (<= q x) (<= x y) (<= y z)
         (= (fits z) (and (<= q (div U 2)) (<= (* b h) (- U x)) (<= c (- U y))))""",
      "(= q (div U 2)) (= h U) (= b 0) (= c 1) (= z U)")

lemma("quotient_range",
      """(> d 0) (reduced r d) (>= q 0) (= a (+ (* d q) r))""",
      "(= (fits q) (< a (* (+ U 1) d))) (= (not (= r 0)) (> a (* d q)))",
      "(= d 100000000000000000000) (= q U) (= r (- d 1))")

# Concrete cross-checks with the D-21 examples in the companion tests.
witness("walk_change", """(= d 10000000000) (= b 1000000000)
        (= h (cost 5000000000 500000000 d)) (= r (- b (debit h)))
        (= q (quantity r d 508000000)) (= g (cost q 508000000 d))
        (= (+ q 5000000000) 19744114153) (= (- r (debit g)) 2)""")
witness("improved_fok", """(= d 10000000000) (= b 1000000000)
        (= t (quantity b d 625000000)) (= t 15984015984)
        (= h (cost 5000000000 500000000 d)) (= g (cost (- t 5000000000) 600000000 d))
        (= (- b (debit h) (debit g)) 90050001)""")
witness("full_uses_floor", """(= b 999) (= p 100) (= d 100) (= q 999)
        (= (debit (cost q p d)) b) (> q (quantity b d p))""")
witness("wide_product_fits", """(= b M) (= d 100000000000000000000) (= p d)
        (> (* (limitGross b) d) U) (= (quantity b d p) (limitGross b))
        (> (* M p) U) (= (cost M p d) M)""")
witness("wide_price", """(= b M) (= p U) (= d 100000000000000000000)
        (> (* (limitGross b) d) U) (fits (quantity b d p)) (> (quantity b d p) 0)""")
witness("oversize_inverse", """(= b M) (= p 1) (= d 100000000000000000000)
        (not (fits (quantity b d p)))""")

# Each control substitutes a particular wrong operation and requires a
# concrete violation. A satisfiable control is a detected arithmetic fault.
control("no_fee_buffer", """(= b 1000) (= p 100) (= d 100)
        (= q (div (* b d) p)) (> (debit (cost q p d)) b)""")
control("round_quantity_up", """(= b 1002) (= p 501) (= d 100)
        (= q (ceil (* (limitGross b) d) p)) (> (debit (cost q p d)) b)""")
control("charge_ceiling", "(= b 999) (= g 999) (= (debit g) b) (> (reserve g) b)")
control("reset_budget", """(= b 6903) (= s 5004) (= q (quantity b 100 51))
        (> (+ s (debit (cost q 51 100))) b)""")
control("undersized_change_bound", """(= b 1002) (= q (quantity b 100 51))
        (> (- b (debit (cost q 51 100))) (+ 1 (ceil 51 100)))""")
control("fok_at_best_price", """(= b 6903) (= q (quantity b 100 50))
        (> (+ (debit 5000) (debit (cost (- q 10000) 62 100))) b)""")
control("aggregate_fees", """(= a 999) (= b 1001)
        (> (tf (+ a b)) (+ (tf a) (tf b))) (> (mf (+ a b)) (+ (mf a) (mf b)))""")
control("aggregate_vault", """(= a 1001) (= b 1001)
        (> (div (+ (mf a) (tf a) (mf b) (tf b)) 2) (+ (vault a) (vault b)))""")
control("discard_odd_fee", "(= g 1001) (< (* 2 (vault g)) (+ (mf g) (tf g)))")
control("gross_minimum", """(= g 5981) (= f 4) (= m 5978) (>= g m)
        (not (accepted false true false 12003 12003 g f m))""")
control("partial_exact", """(accepted true false false 9 10 5 0 8)
        (not (accepted true true false 9 10 5 0 8))""")
control("unchecked_remainder", """(= d U) (= r (- d 1)) (= x r)
        (> (+ (* 2 r) x) U)
        (distinct (mod (mod (+ (* 2 r) x) (+ U 1)) d) (mod (+ (* 2 r) x) d))""")
control("miss_equal_carry", """(= d U) (= r (- d 1)) (= x 1) (= r (- d x))
        (not (reduced (+ r x) d)) (= (addmod r x d) 0)""")
control("single_carry_only", """(= d U) (= r (- d 1)) (= x r)
        (not (reduced (- (+ (* 2 r) x) d) d))""")
control("wrap_quotient", """(= q (div U 2)) (= c 2) (= z (+ (* 2 q) c))
        (not (fits z)) (< (mod z (+ U 1)) q)""")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="fresh directory for queries and solver output")
    parser.add_argument("--check", action="store_true", help="compare with the reviewed summary")
    args = parser.parse_args()
    solver = subprocess.check_output(["z3", "-version"], text=True).strip()
    if solver.split()[:3] != ["Z3", "version", "4.15.4"]:
        raise SystemExit(f"Expected Z3 4.15.4, found {solver}")
    args.out.mkdir(parents=True, exist_ok=False)
    sources = {str(p.relative_to(ROOT)): digest(p) for p in SOURCES}
    rows = {}
    failed = []
    model = RULES.read_text()
    for kind, name, condition in CASES:
        key = f"{kind}-{name}"
        if key in rows:
            raise SystemExit(f"Duplicate obligation {key}")
        query = args.out / (key + ".smt2")
        query.write_text(model + f"\n(assert (and {condition}))\n(check-sat)\n")
        result = subprocess.run(["z3", "-T:6", query], capture_output=True, text=True, timeout=10)
        (args.out / (key + ".txt")).write_text(result.stdout + result.stderr)
        actual = result.stdout.strip()
        if result.returncode or result.stderr or actual != ("unsat" if kind == "proof" else "sat"):
            failed.append(key)
        rows[key] = dict(result=actual, query_sha256=digest(query))
    counts = {kind: sum(k == kind for k, _, _ in CASES) for kind in ("proof", "witness", "control")}
    report = dict(solver=solver, sources=sources, counts=counts, cases=rows)
    summary = args.out / "summary.json"
    summary.write_text(json.dumps(report, indent=2) + "\n")
    if failed:
        raise SystemExit(f"Unexpected result for {failed}, see {summary}")
    if args.check and summary.read_bytes() != (HERE / "summary.json").read_bytes():
        raise SystemExit(f"Review differences in {summary}")
    print(f"Passed {counts['proof']} proofs, {counts['witness']} witnesses, {counts['control']} controls")


if __name__ == "__main__":
    main()

"""Arithmetic obligations for segregating debt-free, internally funded ckUSDC."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
SRC = PROJECT / "exchange/src"


def parameter(file, name):
    text = (SRC / file).read_text()
    match = re.search(rf"\bconst {name}: [^=]+ = ([0-9_]+);", text)
    if not match:
        raise ValueError(f"review the bound on {name}")
    return int(match[1])


def power(file, name):
    text = (SRC / file).read_text()
    match = re.search(rf"\bconst {name}: u128 = 10u128.pow\((\d+)\);", text)
    if not match:
        raise ValueError(f"review the scale of {name}")
    return 10 ** int(match[1])


def obligation(given, guarantee, boundary, changed):
    # Check universal safety by negation. Separately demand a specific
    # tight assignment and a counterexample to the changed decision.
    terms = [f"(not {guarantee})", f"(and {boundary} {guarantee})", changed]
    program = "(set-logic QF_LIA)\n(set-option :timeout 5000)\n" + given + "\n"
    program += "".join(f"(push) (assert {q}) (check-sat) (pop)\n" for q in terms)
    result = subprocess.run(["z3", "-in"], input=program, text=True, capture_output=True,
                            check=True, timeout=20)
    if result.stdout.split() != ["unsat", "sat", "sat"] or result.stderr:
        raise ValueError((program, result.stdout, result.stderr))
    return hashlib.sha256(program.encode()).hexdigest()


def check():
    seats = parameter("state.rs", "SEATS")
    rows = parameter("state.rs", "MOVES")
    assets = parameter("state.rs", "ASSETS")
    ordinary = rows - assets * seats
    if "const ORDINARY_MOVES: usize = MOVES - SEATS * ASSETS;" not in (SRC / "state.rs").read_text():
        raise ValueError("review the deposit row policy")
    # Per-customer pool count is the original service's cap, a design parameter.
    cap = seats * 64
    last = parameter("history.rs", "MAX_RECORDS")
    legacy = parameter("history.rs", "RECOVERY_RESERVE")
    per_deposit = power("engine.rs", "MAX")
    exposure = ordinary * per_deposit
    wallet = power("spot/units.rs", "MAX_AMOUNT")
    if min(ordinary, cap, legacy, last - legacy - cap) <= 0:
        raise ValueError("invalid design parameters")
    given = f"""
(declare-const R Int) ; remaining records before this turn
(declare-const N Int) ; number of nonempty pools
(declare-const P Int) ; minimum existing non-pool obligations
(define-fun limit () Int {cap})
(define-fun legacy () Int {legacy})
(define-fun available () Int (- R N))
(assert (and (<= 0 N limit) (<= 0 R {last}) (<= 0 P legacy) (>= available P)))
"""
    checks = {}
    # A full return spends one record and extinguishes one reserved right.
    checks["last_return"] = obligation(given + "(assert (> N 0))",
        "(and (>= R 1) (= (- (- R 1) (- N 1)) available) (>= (- R 1) (+ P (- N 1))))",
        "(and (= N limit) (= P 0) (= R N))",
        "(and (= R (+ N P)) (< (- R 1) (+ N P)))")
    # New funding from zero needs both the action itself and its eventual exit.
    checks["first_funding"] = obligation(given + "(assert (< N limit))",
        "(=> (>= available (+ legacy 2)) (>= (- R 1) (+ legacy N 1)))",
        "(and (= available (+ legacy 2)) (= N (- limit 1)) (= P legacy))",
        "(and (> available legacy) (< (- R 1) (+ legacy N 1)))")
    # Partial returns leave a nonempty balance. They cannot spend the reserved full return.
    checks["ordinary"] = obligation(given + "(assert (> N 0))",
        "(=> (> available legacy) (>= (- R 1) (+ legacy N)))",
        "(and (= available (+ legacy 1)) (= P legacy) (= N limit))",
        "(and (> R legacy) (< (- R 1) (+ N P)))")
    # The old tail gate sees R-N. This step assumes that gate has budgeted
    # the next non-pool obligation P2, including any newly scheduled tasks.
    checks["protected_write"] = obligation(given + """
(declare-const P2 Int)
(assert (and (> N 0) (<= 0 P2 legacy)))
""", "(=> (>= available (+ 1 P2)) (>= (- R 1) (+ N P2)))",
        "(and (= P2 (- P 1)) (= R (+ N P)) (= P legacy))",
        "(and (>= R (+ 1 P2)) (= P P2) (< (- R 1) (+ N P2)))")
    # Any prefix of complete returns preserves the remaining rights. The
    # fault charges two records for each full return while reserving only one.
    checks["all_returns"] = obligation(given + """
(declare-const k Int)
(assert (and (> N 0) (<= 0 k N)))
""", "(and (>= (- R k) (+ P (- N k))) (=> (< k N) (> (- R k) P)))",
        "(and (= N limit) (= k N) (= R (+ N P)) (= P legacy))",
        "(and (> k 0) (= R (+ N P)) (< (- R k k) (+ P (- N k))))")
    money = f"""
(declare-const free Int)
(declare-const held Int)
(declare-const locked Int)
(declare-const pool Int)
(declare-const other Int)
(declare-const n Int)
(define-fun total () Int (+ free held locked pool other))
(assert (and (>= free 0) (>= held 0) (>= locked 0) (>= pool 0) (>= other 0)
             (<= total {exposure}) (> n 0)))
"""
    checks["floor"] = obligation(money, """(=> (and (<= n free) (< n 10000000)
(or (>= n 10000000) (= n free))) (= (- free n) 0))""",
        "(and (= free 9999999) (= n free))",
        "(and (= n 9999999) (< n free) (>= n 9999999))")
    checks["fund"] = obligation(money, f"""(=> (and (<= n free) (or (>= n 10000000) (= n free)))
(and (>= (- free n) 0) (<= (+ pool n) {wallet})
(= (+ (- free n) held locked (+ pool n) other) total)))""",
        "(and (= free 1) (= n free) (> held 0) (> locked 0))",
        "(and (>= n 10000000) (<= n (+ free held locked)) (< (- free n) 0))")
    checks["return"] = obligation(money + "(assert (<= n pool))",
        f"""(and (>= (- pool n) 0) (<= (+ free n held locked) {wallet})
(< (+ free n) {2**128}) (= (+ (+ free n) held locked (- pool n) other) total))""",
        f"(and (= total {exposure}) (= n 1) (= pool n) (= other 0))",
        "(not (= (+ (+ free n) held locked pool other) total))")
    checks["deposit_ceiling"] = obligation(f"""
(declare-const count Int)
(declare-const paid Int)
(assert (and (<= 0 count {ordinary}) (<= 0 paid (* count {per_deposit}))))
""", f"(and (<= paid {exposure}) (<= paid {wallet}) (< paid {2**128}))",
        f"(= paid {exposure})", f"(and (= count {ordinary}) (> (+ paid 1) {exposure}))")
    sources = [HERE / "check.py", *(SRC / s for s in ("state.rs", "history.rs", "engine.rs", "spot/units.rs"))]
    return {"scope": "Conditional debt-free pool design, no deployed correspondence",
            "parameters": {"seats": seats, "pools": cap, "journal": last, "legacy": legacy,
                           "depositRows": ordinary, "ceiling": str(exposure), "wallet": str(wallet)},
            "inputs": {str(p.relative_to(PROJECT)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sources},
            "obligations": checks}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    snapshot = HERE / "summary.json"
    mode = parser.parse_args()
    values = check()
    if mode.write:
        snapshot.write_text(json.dumps(values, indent=2) + "\n")
    elif json.loads(snapshot.read_text()) != values:
        raise SystemExit("Pool arithmetic or input digest changed")
    size = len(values["obligations"])
    print(f"{size} conditional checks, {size} boundary witnesses, {size} controls")

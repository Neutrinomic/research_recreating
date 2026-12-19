"""Generate and run exact two-book FOK reserve checks in a fresh directory."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "Route.smt2"
STEP = "(valid prefix) (> part 0) (>= g 0)"
PROOFS = {
    "native_cost_floor": """sized (not (and (>= sliceCost 0)
        (<= (* sliceCost (denom baseScale)) (priced part price quoteScale))
        (< (priced part price quoteScale) (* (+ sliceCost 1) (denom baseScale)))))""",
    "resting_bid_price": """sized
        (not (and (>= sliceCost 0) (>= keepCap 0) (<= (+ sliceCost keepCap) oldCap)))""",
    "resting_bid_fee": """(>= g 0) (>= k 0) (<= (+ g k) c)
        (> (+ (reserve k) g (maker g)) (reserve c))""",
    "fold_start": "(not (valid emptyLeg))",
    "fold_step": STEP + " (not (valid extended))",
    "slice_fees": STEP + " (not feeDeltaOK)",
    "slice_volume": STEP + """(or (not (= (- (size extended) (size prefix)) part))
        (not (= (- (gross extended) (gross prefix)) g))
        (not (= (- (count extended) (count prefix)) 1)))""",
    "invalid_slice": STEP + " (or (not (eligible prefix)) (not crossOK) (= g 0)) (eligible extended)",
    "per_asset_conservation": "(not (conserves after))",
    "custody_preserved": """(or (losesBacking src (source after))
        (losesBacking dst (target after)) (losesBacking usd (cash after)))""",
    "no_negative_balances": "(not (and (safe (source after)) (safe (target after)) (safe (cash after))))",
    "taker_terms": "execute (not (exactTaker after))",
    "makers_and_protocol": "execute (not (exactMakers after))",
    "atomic_rejection": """(or trapped (not admitted) (not funded)
        (not (eligible sell)) (not (eligible buy)) (distinct saleQty (size sell))
        (distinct purchaseQty (size buy)) (< (gross sell) (+ (gross buy) (tf buy) (tf sell))))
        (distinct after before)""",
    "exact_completion": """admitted funded fullPlan (not trapped)
        (>= (gross sell) (+ (gross buy) (tf sell) (tf buy)))
        (or (not execute) (not (= (published after) (+ (count sell) (count buy))))
            (< (published after) 2))""",
}

# The directed route uses 9-decimal source, 8-decimal target, 6-decimal quote.
# The separate owner order holds 20.020000 quote. No use of float prices.
def leg(slices, scale):
    expr = "emptyLeg"
    for quantity, cents in slices:
        gross = f"(cost {quantity} {cents * 1000000} {scale} 1000000)"
        expr = f"(appendFill {expr} {quantity} {gross} true)"
    return expr


def fixture(asks, bids=((2000000000, 10010),), trap=False):
    # Maker quote reserves and excess releases are fixed independently.
    reserve, refund = (200400200, 100100) if len(bids) == 1 else (201201000, 100500)
    return f"""
        (= src (book 2000000000 0 0 0 0 0 0 0 0))
        (= dst (book 0 0 0 0 0 0 200000000 0 0))
        (= usd (book 4980000 20020000 0 {250000000-reserve} {reserve} 0 0 0 0))
        (= sell {leg(bids, 1000000000)}) (= buy {leg(asks, 100000000)})
        (= bidRefund {refund}) (= askRefund 0)
        (= saleQty 2000000000) (= purchaseQty 200000000)
        admitted {'trapped' if trap else '(not trapped)'}"""


EXACT = fixture([(200000000, 9990)])
HIGH = fixture([(200000000, 10000)])
THIN = fixture([(100000000, 9990)])
TRAP = fixture([(200000000, 9990)], trap=True)
MULTI = fixture([(100000000, 9900)] * 2, [(1000000000, 10100), (1000000000, 10000)])
ODD = "(= prefix (appendFill (appendFill emptyLeg 1 1001 true) 1 1001 true))"
WITNESSES = {
    "exact_budget": EXACT + """execute (= (net sell) 199999800) (= (spend buy) 199999800)
        (= (free (cash after)) 4980000) (= (held (cash after)) 20020000)
        (= (vault (cash after)) 300000) (= (fees (cash after)) 300000)
        (= (free (source after)) 0) (= (free (target after)) 200000000)""",
    "insufficient_net": HIGH + """funded fullPlan (= (spend buy) 200200000)
        (= residual (- 200200)) (>= (+ (free usd) residual) 0) (= after before)""",
    "four_slices": MULTI + """execute (= (published after) 4) (= residual 2601000)
        (= (mf sell) 100500) (= (tf sell) 201000) (= (mf buy) 99000) (= (tf buy) 198000)
        (= (vault (cash after)) 299250) (= (fees (cash after)) 299250)""",
    "thin_destination": THIN + """funded (> residual 0) (< (size buy) purchaseQty) (= after before)""",
    "late_trap": TRAP + " fullPlan funded (= residual 0) (= after before)",
    "eighteen_decimal_dust": """(= g (cost 1 10000000000 1000000000000000000 1000000))
        (= prefix (appendFill emptyLeg 1000000000000000000 100000000 true))
        (= part 1) crossOK (= g 0) (= buy extended) (not (eligible buy))
        admitted funded (not trapped) (= (size buy) purchaseQty)
        (= (size sell) saleQty) (eligible sell) (>= residual 0) (= after before)""",
    "ineligible_maker": """(= g 1000) (= part 1) (= prefix emptyLeg) (not crossOK)
        (= sell extended) (= buy (appendFill emptyLeg 1 900 true))
        (= saleQty 1) (= purchaseQty 1) admitted (not trapped) funded
        (>= residual 0) (not execute) (= after before)""",
    "preexisting_locks": """(= src (book 2500 3 4 0 0 0 0 0 0))
        (= dst (book 0 0 0 0 0 0 4401 0 0))
        (= usd (book 0 35 25 0 2503 0 0 0 0))
        (= sell (appendFill emptyLeg 2500 (cost 2500 10000000000 100000000 1000000) true))
        (= buy (appendFill emptyLeg 4400 (cost 4400 50000000000 1000000000 1000000) true))
        (= (cost 1 50000000000 1000000000 1000000) 0)
        (= saleQty 2500) (= purchaseQty 4400) (= bidRefund 2) (= askRefund 1)
        (= movedUnknown 21) (= otherClaims 500) (= externalBalance 3042)
        (backed usd) execute (backed (cash after))
        (= (held (cash after)) 35) (= (locked (cash after)) 25)
        (= (free (cash after)) 296) (= (free (source after)) 0)
        (= (askFree (target after)) 1)""",
    "odd_slice_split": ODD + """(= (mf prefix) 0) (= (tf prefix) 2)
        (= (lp prefix) 0) (= (tr prefix) 2)""",
}
CONTROLS = {
    "spend_gross": HIGH + """(<= (spend buy) (gross sell))
        (conserves proposal) (safe (cash proposal)) (< (free (cash proposal)) (free usd))""",
    "partial_fok": THIN + """(>= residual 0) (conserves proposal)
        (not (exactTaker proposal)) (distinct proposal before)""",
    "sell_only": THIN + """(let ((bad (result (source proposal) dst
        (settleQuote usd sell emptyLeg) (count sell))))
        (and (conserves bad) (= (target bad) dst) (distinct bad before)))""",
    "leaked_on_trap": TRAP + " (conserves proposal) (distinct proposal after)",
    "pooled_assets": EXACT + """
        (let ((bad (result (book 0 0 0 1999999999 0 0 0 0 0)
                           (book 200000001 0 0 0 0 0 0 0 0) (cash after) 2)))
         (and (= (+ (total (source bad)) (total (target bad))) (+ (total src) (total dst)))
              (not (conserves bad))))""",
    "aggregate_maker_fee": ODD + " (> (maker (gross prefix)) (mf prefix))",
    "aggregate_taker_fee": """(= prefix (appendFill (appendFill emptyLeg 1 999 true) 1 999 true))
        (> (taker (gross prefix)) (tf prefix))""",
    "split_after_summing": ODD + " (> (div (+ (mf prefix) (tf prefix)) 2) (lp prefix))",
    "spend_held_quote": HIGH + """
        (let ((bad (book (free usd) (+ (held usd) residual) 0
                         (bidFree (cash proposal)) (bidHold (cash proposal))
                         (askFree (cash proposal)) 0 (vault (cash proposal)) (fees (cash proposal)))))
          (and (safe bad) (= (total bad) (total usd))
               (not (protected usd bad)) (< (held bad) (held usd))))""",
    "omit_maker_fee": EXACT + """(let ((bad (settleQuote usd
        (leg (size sell) (gross sell) 0 (tf sell) (lp sell) (tr sell) 1 true) buy)))
        (> (total bad) (total usd)))""",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--check", action="store_true", help="Compare the reviewed results")
    args = parser.parse_args()
    version = subprocess.check_output(["z3", "-version"], text=True).strip()
    if version.split()[:3] != ["Z3", "version", "4.15.4"]:
        raise SystemExit(f"Expected Z3 4.15.4, found {version}")
    args.out.mkdir(parents=True, exist_ok=False)
    results = []
    for kind, cases, expected in (("proof", PROOFS, "unsat"), ("witness", WITNESSES, "sat"),
                                  ("control", CONTROLS, "sat")):
        for name, condition in cases.items():
            path = args.out / (name + ".smt2")
            query = MODEL.read_text() + f"\n(assert (and domain {condition}))\n(check-sat)\n"
            path.write_text(query)
            p = subprocess.run(["z3", "-T:15", path], capture_output=True, text=True, timeout=20)
            (args.out / (name + ".txt")).write_text(p.stdout + p.stderr)
            actual = p.stdout.strip()
            ok = not p.returncode and not p.stderr and actual == expected
            results.append(dict(kind=kind, case=name, actual=actual, expected=expected,
                                passed=ok, query_sha256=hashlib.sha256(query.encode()).hexdigest()))
    report = dict(solver=version, results=results)
    (args.out / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
    failed = [r["case"] for r in results if not r["passed"]]
    if failed:
        raise SystemExit(f"Unexpected result for {failed}, see {args.out}")
    if args.check and report != json.loads((HERE / "summary.json").read_text()):
        raise SystemExit(f"Review differences in {args.out / 'summary.json'}")
    print(f"Passed {len(PROOFS)} proofs, {len(WITNESSES)} witnesses, {len(CONTROLS)} controls")


if __name__ == "__main__":
    main()

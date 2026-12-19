"""Check the proposed insurance payout formulas and reference contrasts in Z3."""
from pathlib import Path
import sys

MODEL = Path(__file__).with_name("Insurance.smt2")
PROOFS = {
    "individual_share": "(or (< credit 0) (> (* credit I) (* burn B)))",
    "decline_below_minimum": """
        (< (* x B) (* minCash I)) (or accepted (> burn 0) (> credit 0))""",
    "two_claims_fit": "(> aggregate B)",
    "splitting_never_improves": "(> aggregate (pay (+ x y)))",
    "split_rounding_at_most_one": "(> (- (pay (+ x y)) aggregate) 1)",
    "other_shares_protected": """
        (> I (+ x y)) (< (* (- B aggregate) I) (* B (- I (+ x y))))""",
    "no_dilution": """
        (> minted 0) (< (* I (+ nav deposit)) (* nav (+ I minted)))""",
    "no_free_round_trip": "(> minted 0) (> returnCash deposit)",
}
LOSS = "(= B 2000000000) (= I 20000000000) (= x 10000000000) (= y x) (= A 0)"
WITNESSES = {
    "equal_claims_after_loss": LOSS + " accepted (= (pay x) 1000000000) (= aggregate B)",
    "cashless_unpaid_yield": "(= B 0) (> A 0) (= burn 0) (= credit 0)",
    "positive_quote_below_minimum": "(= I 6) (= x 2) (= B 4) (= minCash 2) (= (pay x) 1) (= burn 0)",
    "one_atom_residue": "(= I 3) (= x 1) (= y 2) (= B 5) (= aggregate 4)",
    "positive_round_trip": LOSS + " (= deposit 1000000000) (> minted 0) (= returnCash deposit)",
}
CONTROLS = {
    "sequential_offset": LOSS + """
        (= (reference B I x) 1044776119)
        (= (reference (- B (reference B I x)) (- I x) y) 955223881)
        (> (* 2 (reference B I x)) B)""",
    "count_uncollected_yield": """
        (= B 5) (= A 5) (= I 10) (= x 6) (> (div (* x nav) I) B)""",
    "round_up": """
        (= B 5) (= I 2) (= x 1) (= y 1)
        (> (+ (div (+ (* B x) (- I 1)) I) (div (+ (* B y) (- I 1)) I)) B)""",
    "asymmetric_mint": """
        (= B 20000000000) (= I 10000000000) (= A 0) (= deposit 10000000000)
        (let ((m (div (* deposit (+ I 100000000)) (+ B 100000000))))
          (> (div (* m (+ B deposit)) (+ I m)) deposit))""",
}

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from solver import run

    run(MODEL, "insurance design arithmetic", PROOFS, WITNESSES, CONTROLS)

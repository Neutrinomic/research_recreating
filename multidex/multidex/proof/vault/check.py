"""Check the vault design's arithmetic obligations and deliberate faults in Z3."""
from pathlib import Path
import sys

MODEL = Path(__file__).with_name("Vault.smt2")
# A proof searches for a violating assignment. No finite amount bounds are used.
PROOFS = {
    "quote_matches_guard": "(not exactLimit)",
    "payout_within_share": "accepted (not (withinShare payout))",
    "lock_consumes_share": "accepted (not (lockedSafely charge))",
    "max_leaves_less_than_one_at_old_rate": """
        accepted
        (not (and (<= (+ x 1) u) (<= (* (+ x 1) rate) (* u D))))
        (>= (* (left charge) D) rate)""",
    "other_holders_protected": "accepted (not (preservesOthers payout charge))",
    "two_exit_bound": "twoExits (not combinedBound)",
    "index_write_rounding": "indexDomain accepted (not noUnderLock)",
    "cash_repayment_scale": "indexDomain repayment (not scaleShrinks)",
}

POOL = "(= S 1000) (= N 1000) (= H 800) (= K 0) (= b 100) (= l 0)"
WITNESSES = {
    "exact_cap": POOL + """
        (= x 80) (= q 80000) accepted (= limit x) (= payout 7968)
        (= (lockAfter charge) 20) (= (left charge) 0)""",
    "rounded_cap": """
        (= S 1000) (= N 1000) (= H 300) (= K 0) (= b 19) (= l 0)
        (= x 5) (= q 30000) accepted (= limit x) (= payout 498)
        (= charge 17) (= (left charge) 2) (< (* (left charge) D) rate)""",
    "one_over": POOL + " (= x 81) (= q 80000) (= limit 80) (not accepted)",
    "two_payouts": POOL + """
        (= x 40) (= q 80000) accepted (= d (debit charge)) (= d 50)
        (= p1 payout) (= p1 3984) (= p2 3984) twoExits combinedBound""",
    "read_back_extra_atom": POOL + """
        (= x 79) (= q 80000) accepted (= sc 700000000000000000000000)
        indexDomain (= requested 20) (= readBack 21)""",
    "partial_repayment": """
        (= S 1000) (= N 1000) (= H 800) (= K 50) (= b 100) (= l 10)
        (= x 1) (= q 80000) (= R 100) (= sc unit) indexDomain repayment
        (= numerator 140000000) (= denominator 235000000) scaleShrinks""",
}
# Require each faulty rule to violate a named property at a concrete input.
CONTROLS = {
    "balance_only_guard": POOL + """
        (= x 81) (= q 80000) (<= x u) (not accepted)
        (not (withinShare payout))""",
    "round_payout_up": POOL + """
        (= x 80) (= q 80001) accepted (withinShare payout)
        (not (withinShare (ceilDiv net (* D 10000))))""",
    "round_lock_down": POOL + """
        (= x 79) (= q 80000) accepted (lockedSafely charge)
        (not (lockedSafely (div (* x rate) D)))""",
    "skip_lock": POOL + """
        (= x 40) (= q 80000) accepted (= d x) (= p1 payout) (= p2 4700)
        (not (preservesOthers payout x))
        (<= (* p2 (- U d)) (* (- q p1) (- u d))) (not combinedBound)""",
}

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from solver import run

    run(MODEL, "vault design arithmetic", PROOFS, WITNESSES, CONTROLS)

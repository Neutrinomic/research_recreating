"""Check ICRC reserve accounting, fully funded spot fills and withdrawal outcomes."""
from pathlib import Path
import sys

MODEL = Path(__file__).with_name("Reserves.smt2")
# Link two proven steps with the exact native-atom conversion for this pair.
PRICE = """units (= c (cap qty)) (= r (cap remaining)) (= g grossAtoms)"""
FUNDED = """(= base (credit (receive emptyBook qty) qty false true))
            (= quote (credit (receive emptyBook inbound) inbound false true))"""
PROOFS = {
    "credit_ledger_partition": """(> inbound 0)
        (not (and (solvent arrived) (solvent credited)
                  (= (custody credited) (+ (custody quote) inbound))
                  (ite newCredit
                    (and (= (unposted credited) (unposted quote))
                         (= (available credited) (+ (available quote) inbound))
                         (= (credit credited inbound true true) credited))
                    (= credited arrived))))""",
    "cap_after_partial_fill": "units (not capFits)",
    "reserve_includes_fee": "budget (not fits)",
    "exact_protocol_split": "budget (not (splitOK lp protocol))",
    "stage_cancel": """canStage
        (not (and (solvent baseHeld) (solvent quoteHeld)
                  (= (unlock baseHeld qty) base)
                  (= (unlock quoteHeld (hold c)) quote)))""",
    "both_legs_and_holds": "commit (not (filledCorrectly baseOut quoteOut))",
    "reject_or_trap": """canStage (or (not admitted) trapped (<= g 0))
        (not (and (= baseOut baseHeld) (= quoteOut quoteHeld)))""",
    "release_remainder": """fundedFill
        (let ((b (unlock sold remaining)) (q (unlock bought (hold r))))
          (not (and (solvent b) (solvent q) (= (held b) (held base))
                    (= (held q) (held quote))
                    (= (available b) (- (available base) fill))
                    (= (available q) (- (available quote) pay)))))""",
    "unavailable_no_send": "(not (canSend quote)) (not (= (request quote) quote))",
    "ambiguous_before_or_after_debit": """(canSend quote)
        (not (and (quarantined quote outstanding)
                  (= (custody outstanding) (- (custody quote) (ite paid debit 0)))
                  (= (debited outstanding) (+ (debited quote) (ite paid debit 0)))))""",
    "confirmed_once": "(canSend quote) (not (paidOnce quote success))",
    "definitive_refusal": "(canSend quote) (not (= refused quote))",
    "funded_trade_then_withdraw": FUNDED + PRICE + """
        rates canStage (> g 0) admitted (not trapped) (canSend bought)
        (let ((wait (ambiguous bought paid)))
          (not (and commit (filledCorrectly baseOut quoteOut)
                    (quarantined bought wait)
                    (ite paid (paidOnce bought (resolve wait true))
                              (= (resolve wait false) bought)))))""",
}

# One order for two base tokens at a cap of 101. One fills at 100.
MIXED = FUNDED + PRICE + """
    (= B 100000000) (= Q 1000000) (= qty 200000000) (= fill 100000000)
    (= px 10000000000) (= limitPx 10100000000) (= inbound 250000000)
    (= buyerRate 100) (= sellerRate 50) commit"""
SEND = MIXED + """ (= amount 48798000) (= ledgerFee 1000) (canSend bought)"""
ODD = FUNDED + PRICE + """
    (= B 1000000) (= Q 100000000) (= qty 100001) (= fill qty)
    (= px 10000000000) (= limitPx 10100000000) (= inbound 1200000000)
    (= buyerRate 100) (= sellerRate 50) commit"""
WITNESSES = {
    "eight_to_six_partial": MIXED + """
        (= g 100000000) (= (held quoteHeld) 202202000)
        (= (available bought) 48799000) (= (held bought) 101101000)
        (= (receiver bought) 99950000) (= (receiver sold) 100000000)
        (= (vault bought) 75000) (= (treasury bought) 75000)
        (= (available (unlock bought (hold r))) 149900000)""",
    "six_to_eight_odd_fee": ODD + """
        (= g 1000010000) (= fees 1500015) (= lp 750007) (= protocol 750008)""",
    "subatom_rounding": PRICE + """
        (= B 100000000) (= Q 1000000) (= qty 100000001) (= fill qty)
        (= px 10050000000) (= limitPx px) (= c 100500002) (= g 100500001)""",
    "positive_quantity_dust": PRICE + """
        (= B 100000000) (= Q 1000000) (= qty 100000000) (= fill 1)
        (= px 50000000) (= limitPx 100000000) (= g 0) canStage
        admitted (not trapped) (not commit) (= quoteOut quoteHeld) (= baseOut baseHeld)""",
    "credit_with_unmatched_inbound": """(= inbound 13) (not used) matches
        (= evidenceLedger baseId) (= (available credited) (available quote))
        (= (unposted credited) (+ (unposted quote) 13))""",
    "refused_restores_exactly": SEND + """
        (= (resolve (ambiguous bought false) false) bought)""",
    "sent_with_fee": SEND + """
        (let ((done (resolve (ambiguous bought true) true)))
          (and (= (custody done) 201201000) (= (held done) 101101000)
               (= (available done) 0) (= (pending done) 0)))""",
    "both_unknown_outcomes": SEND + """
        (let ((a (ambiguous bought false)) (b (ambiguous bought true)))
          (and (= (custody a) 250000000) (= (custody b) 201201000)
               (= (pending a) 48799000) (= (pending a) (pending b))
               (= (available a) 0) (= (available b) 0)
               (quarantined bought a) (quarantined bought b)))""",
}
CONTROLS = {
    "reuse_receipt_against_new_inbound": """(= inbound 13) newCredit
        (let ((later (receive credited 13)))
          (and (solvent (credit later 13 false true))
               (not (= (credit later 13 false true) later))))""",
    "pool_ledger_reserves": """(= quote emptyBook) (= base emptyBook)
        (let ((a (book 10 0 11 0 0 0 0 0 0 0))
              (b (book 11 0 10 0 0 0 0 0 0 0)))
          (and (= (+ (gap a) (gap b)) 0) (not (solvent a))
               (< (custody a) (covered a))))""",
    "omit_decimal_conversion": MIXED + """
        (let ((bad (div (* fill px) 100000000)))
          (and (> bad (held quoteHeld)) (not (= bad g))))""",
    "omit_fee_hold": """budget (= g 100000) (= c 100000) (= r 0)
        (= buyerRate 100) (> pay c)""",
    "one_leg_only": MIXED + """
        (solvent sold) (solvent quoteHeld) (not (filledCorrectly sold quoteHeld))""",
    "round_vault_up": ODD + """
        (let ((bad (settle quoteHeld (hold c) (hold r) pay proceeds protocol lp)))
          (and (solvent bad) (not (filledCorrectly sold bad))))""",
    "ignore_withdrawal_fee": MIXED + """
        (= amount (available bought)) (= ledgerFee 1) (not (canSend bought))
        (let ((bad (book (- (custody bought) debit) 0 0 (held bought) (receiver bought)
                         (vault bought) (treasury bought) 0 0 0)))
          (and (= (gap bad) (- 1)) (not (solvent bad))))""",
    "refund_unresolved_before_debit": SEND + """
        (let ((bad (resolve (ambiguous bought false) false)))
          (and (solvent bad) (not (quarantined bought bad))))""",
    "refund_after_lost_success": SEND + """
        (not (solvent (resolve (ambiguous bought true) false)))""",
}

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(MODEL.parents[1]))
    from solver import run

    run(MODEL, "per-ledger spot reserve arithmetic", PROOFS, WITNESSES, CONTROLS)

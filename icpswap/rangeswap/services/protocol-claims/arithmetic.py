"""J19 integer lemmas. Emit JSON, or use --smt2 to inspect the exact solver input."""

from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys


# This is a separate arithmetic model of the local transitions. The installed
# tests check correspondence. See src/book/lp.rs, src/book/{policy,index}.rs,
# src/book/{capacity,renewal}.rs, src/positions.rs and src/liquidity.rs.
ASSUMPTIONS = [
    "Gross counters are a subset of inventory. Receiver credit and inventory are jointly bounded per asset.",
    "One committed pool turn is atomic. Dispatch refusals, storage failures and traps publish no changes.",
    "Receiver authority, policy, account availability and storage success are input predicates.",
    "Each public collection has one sequence number. The model sums visible rows per token. Earlier private rows stay outside those sums.",
    "IC times are positive nanoseconds. Zero is also checked separately as the legacy sentinel.",
    "A page uses a dense immutable prefix with a pinned inclusive high. Storage completeness is assumed.",
    "Arithmetic witnesses need not be reachable installations. No claims about liveness, ledger execution or Rust equivalence.",
]

# The actual funded envelope from book/capacity.rs is narrower than u64.
# Use the wider domain for discharge, including u64::MAX at a single asset.
PRELUDE = """
(set-logic QF_LIA)
(define-fun RADIX32 () Int 4294967296)
(define-fun RADIX64 () Int 18446744073709551616)
(define-fun U32 () Int 4294967295)
(define-fun U64 () Int 18446744073709551615)
(define-fun U128 () Int 340282366920938463463374607431768211455)
(define-fun week () Int 604800000000000)
(define-fun maxRows () Int (+ 1000000 10000 (* 2 4096 8)))
(define-fun extra () Int (+ (* 2 4096 8) 65536))
(define-fun physical () Int (+ 4000000 (* 4 extra)))
(define-fun word ((x Int)) Bool (<= 0 x U64))
(define-fun satSub ((x Int) (y Int)) Int (ite (< x y) 0 (- x y)))
(define-fun deadline ((t Int)) Int (ite (> (+ t week) U64) U64 (+ t week)))
(define-fun due ((t Int) (last Int) (retired Bool)) Bool
    (or retired (= last 0) (>= (satSub t last) week)))
(define-fun canCredit ((amount Int) (used Int)) Bool (or (= amount 0) (< used 8)))
(define-fun room ((all Int) (renewals Int)) Bool
    (not (and (>= all maxRows) (>= (- all renewals) maxRows))))
(define-fun positive ((a Int) (b Int)) Bool (not (and (= a 0) (= b 0))))
(declare-const now Int)
(declare-const lastTime Int)
(declare-const retired Bool)
(declare-const ready Bool)
(declare-const rows Int)
(declare-const renewals Int)
(declare-const height Int)
(declare-const boundary Int)
(declare-const count Int)
(assert (and (word now) (word lastTime)
             (<= 0 renewals extra) (<= renewals rows (+ maxRows extra))
             (<= 0 boundary height physical) (<= 0 count (- height boundary))))
"""

# held includes other obligations. It is not part of the receiver's available
# balance or unassigned inventory. No assumption of equal units across assets.
ASSET = """
(declare-const inv@ Int)
(declare-const free@ Int)
(declare-const held@ Int)
(declare-const cut@ Int)
(declare-const used@ Int)
(declare-const sum@ Int)
(assert (and (word inv@) (word free@) (word held@) (<= 0 cut@ inv@)
             (<= (+ inv@ free@ held@) U64) (<= 0 used@ 8)
             (<= 0 sum@ (* count U64))))
(define-fun money@ () Int (+ inv@ free@ held@))
"""

TURN = """
; ready includes successful policy, dispatch, account and append checks.
(define-fun accepted () Bool
  (and ready (< height physical) (room rows renewals) (due now lastTime retired)
       (positive cut0 cut1) (canCredit cut0 used0) (canCredit cut1 used1)))
(define-fun step () Int (ite accepted 1 0))
(define-fun newCount () Int (+ count step))
(define-fun newHeight () Int (+ height step))
(define-fun newTime () Int (ite accepted now lastTime))
"""

RESULT = """
; In overlay/src/book/lp.rs the public row is copied before the counters clear.
; sumNew is an observer total over the public history.
(define-fun invNew@ () Int (ite accepted (- inv@ cut@) inv@))
(define-fun freeNew@ () Int (ite accepted (+ free@ cut@) free@))
(define-fun cutNew@ () Int (ite accepted 0 cut@))
(define-fun reported@ () Int (ite accepted cut@ 0))
(define-fun sumNew@ () Int (+ sum@ reported@))
(define-fun balance@ () Bool
  (and (word invNew@) (word freeNew@)
       (= money@ (+ invNew@ freeNew@ held@))
       (= (- invNew@ cutNew@) (- inv@ cut@))
       (= reported@ (- freeNew@ free@)) (= reported@ (- inv@ invNew@))
       (= (- cut@ cutNew@) (- sumNew@ sum@))))
(define-fun totalFits@ () Bool
  (and (<= 0 sumNew@ (* newCount U64)) (<= sumNew@ U128)))
"""

# Range::realize splits each gross individually. No assumption about the
# number of Q128 rotations or how the market calculates that gross.
SPLIT = """
(declare-const gross Int)
(assert (word gross))
(define-fun protocol () Int (div gross 5))
(define-fun lp () Int (- gross protocol))
; Conditional on a successful later whole-balance payout above fee on side 0.
; No ledger fee
; is removed from either public amount when the counter is discharged.
(declare-const fee Int)
(assert (word fee))
(define-fun pay () Bool (> freeNew0 fee))
(define-fun net () Int (ite pay (- freeNew0 fee) 0))
(define-fun charged () Int (ite pay fee 0))
(define-fun retained () Int (ite pay 0 freeNew0))
"""

# The public cursor is an exclusive u32 sequence number.
# Prove progress also on abstract u32 bounds above any reachable log.
PAGE = """
(define-fun validPage ((a Int) (h Int) (liveN Int) (sz Int)) Bool
    (and (<= a h) (<= h liveN) (<= 1 sz 16)))
(declare-const cursor Int)
(declare-const horizon Int)
(declare-const width Int)
(assert (and (<= 0 cursor U32) (<= 0 horizon U32) (<= 0 width 255)))
(declare-const after Int)
(declare-const high Int)
(declare-const live Int)
(declare-const size Int)
(declare-const k Int)
(assert (and (<= 0 after high live U32) (<= 1 size 16) (<= 1 k U32)))
(define-fun length () Int (ite (< (- high after) size) (- high after) size))
(define-fun end () Int (+ after length))
(define-fun pages ((n Int)) Int (div (+ n 15) 16))
(define-fun included ((id Int)) Bool (and (< after id) (<= id end)))
"""


def model():
    def pair(text):
        return "".join(text.replace("@", i) for i in ("0", "1"))

    rows = []
    lines = [PRELUDE, pair(ASSET), TURN, pair(RESULT), SPLIT, PAGE]

    def case(kind, name, formula):
        if any(other == name for _, other in rows):
            raise ValueError(name)
        rows.append((kind, name))
        query = f"(not {formula})" if kind == "proof" else formula
        lines.append(f'; {kind} {name}\n(push)\n(assert {query})\n(check-sat)\n(pop)\n')

    def proof(name, formula):
        case("proof", name, formula)

    def witness(name, formula):
        case("witness", name, formula)

    def control(name, formula):
        case("control", name, formula)

    proof("rust_bounds", """(and (= RADIX32 (+ U32 1)) (= RADIX64 (+ U64 1))
        (= maxRows 1075536) (= physical 4524288)
        (< (+ maxRows extra) U32) (< (+ (* 1000000 1000000000000) 2996) U64)
        (< (* U32 U64) U128))""")
    proof("integer_fee_split", """(and (= protocol (div (* 2 gross) 10))
        (<= (* 5 protocol) gross) (< gross (* 5 (+ protocol 1)))
        (word protocol) (word lp) (= (+ lp protocol) gross))""")
    proof("per_token_balance_and_public_amount", "(and balance0 balance1)")
    proof("nonempty_exactly_on_commit",
          "(= accepted (positive reported0 reported1))")
    proof("no_double_collection",
          "(=> accepted (not (positive cutNew0 cutNew1)))")
    proof("atomic_refusal", """(=> (not accepted) (and
        (= invNew0 inv0) (= invNew1 inv1) (= freeNew0 free0) (= freeNew1 free1)
        (= sumNew0 sum0) (= sumNew1 sum1) (= cutNew0 cut0) (= cutNew1 cut1)
        (= newCount count) (= newHeight height) (= newTime lastTime)))""")
    proof("exit_right_per_positive_side", """(and
        (= (canCredit cut0 used0) (not (and (> cut0 0) (= used0 8))))
        (= (canCredit cut1 used1) (not (and (> cut1 0) (= used1 8))))
        (=> (or (not (canCredit cut0 used0)) (not (canCredit cut1 used1))) (not accepted)))""")
    proof("ordinary_limit_excludes_renewals", "(= (room rows renewals) (< (- rows renewals) maxRows))")
    proof("saturating_clock", """(= (due now lastTime retired)
        (or retired (= lastTime 0) (>= now (+ lastTime week))))""")
    proof("cooldown_after_nonzero_commit", """(=> (and accepted (> now 0))
        (and (= newTime now) (not (due now newTime false)) (due now newTime true)))""")
    proof("public_sequence_and_event", """(and (<= 0 newCount (- newHeight boundary))
        (<= newCount U32) (<= newHeight physical)
        (=> accepted (and (= newHeight (+ height 1)) (= newCount (+ count 1))
            (<= 1 newCount) (<= boundary height) (< height newHeight))))""")
    proof("public_running_totals", "(and totalFits0 totalFits1)")
    proof("lossless_u128_limbs", """(and (word (div sumNew0 RADIX64))
        (word (mod sumNew0 RADIX64))
        (= sumNew0 (+ (* (div sumNew0 RADIX64) RADIX64) (mod sumNew0 RADIX64))))""")
    proof("later_payout_and_dust", """(and
        (= money0 (+ invNew0 held0 retained net charged))
        (= (> net 0) (> freeNew0 fee))
        (=> (<= freeNew0 fee) (and (= retained freeNew0) (= charged 0))))""")
    proof("legacy_empty_suffix", """(=> (= boundary height)
        (and (= count 0) (= sum0 0) (= sum1 0)
             (= sumNew0 reported0) (= sumNew1 reported1)
             (= newCount step) (= newTime (ite accepted now lastTime))))""")
    proof("timestamp_in_row", "(=> accepted (and (word newTime) (= now newTime)))")
    proof("cursor_refusal", """(= (not (validPage cursor horizon live width))
        (or (> cursor horizon) (> horizon live) (= width 0) (> width 16)))""")
    proof("exclusive_cursor", """(and (<= 0 length size) (<= after end high)
        (= (= after high) (= length 0))
        (= (included k) (and (< after k) (<= k high) (<= k (+ after size))))
        (=> (< after high) (<= 1 (+ after 1) end U32)))""")
    proof("no_skip_or_overlap", """(and
        (= (and (< after k) (<= k high)) (or (included k) (and (< end k) (<= k high))))
        (not (and (included k) (< end k))) (=> (> k high) (not (included k))))""")
    proof("full_page_ranking", """(=> (and (= size 16) (< after high))
        (= (pages (- high after)) (+ 1 (pages (- high end)))))""")

    witness("protocol_rounds_4_to_0", "(and (= gross 4) (= protocol 0))")
    witness("protocol_rounds_5_to_1", "(and (= gross 5) (= protocol 1))")
    witness("protocol_rounds_19_to_3", "(and (= gross 19) (= protocol 3))")
    witness("two_assets", """(and accepted (= now 1) (= lastTime 0) (not retired)
        (= rows 32768) (= cut0 11) (= cut1 7) (= free0 0) (= free1 0)
        (= freeNew0 11) (= freeNew1 7) (= inv0 2996) (= inv1 2996))""")
    witness("only_left", """(and accepted (= cut0 1) (= used0 7) (= cut1 0)
        (= used1 8) (= fee 1) (= free0 0) (not pay))""")
    witness("only_right", "(and accepted (= cut0 0) (= used0 8) (= cut1 U64) (= freeNew1 U64))")
    witness("zero_counters", """(and ready (< height physical) (room rows renewals)
        (due now lastTime retired) (= cut0 0) (= cut1 0) (not accepted))""")
    witness("full_ordinary", """(and ready (< height physical) (= (- rows renewals) maxRows)
        (= used0 0) (= cut0 1) (= cut1 0) (due now lastTime retired) (not accepted))""")
    witness("retired_policy_denied", """(and retired (not ready) (= cut0 1) (= cut1 1)
        (= used0 0) (= used1 0) (< height physical) (room rows renewals) (not accepted))""")
    witness("exact_week", """(and accepted (not retired) (= lastTime 1)
        (= now (+ 1 week)) (= cut0 11) (= free0 0) (= fee 2) (= net 9))""")
    witness("exact_week_at_max", "(and accepted (not retired) (= lastTime (- U64 week)) (= now U64))")
    witness("retired_without_delay", "(and accepted retired (= now 1) (= lastTime 1))")
    witness("physical_last", """(and accepted (= height (- physical 1)) (= boundary 1)
        (= count 0) (= newCount 1) (= rows maxRows) (= renewals 1))""")
    witness("u128_required", """(and accepted (= height 10) (= count 1) (= sum0 U64)
        (= cut0 1) (= sumNew0 RADIX64))""")
    witness("private_prefix_preserved", """(and (= boundary height) (> boundary 0)
        (= lastTime 1) (= now week) (not retired) ready (room rows renewals)
        (< height physical) (= cut0 11) (= used0 0) (= cut1 0)
        (not accepted) (= newTime 1) (= newCount 0) (= sumNew0 0))""")
    witness("empty_public_history", "(and (= after 0) (= high 0) (= length 0))")
    witness("short_final_page", "(and (= after 16) (= high 17) (> live high) (= size 16) (= end 17))")

    control("truncate_gross_before_2x_division", """(and (= gross U64)
        (distinct protocol (div (mod (* 2 gross) RADIX64) 10)))""")
    control("write_wrong_timestamp", "(and accepted (< 0 now U64) (distinct (+ now 1) newTime))")
    control("wrong_token_same_total", """(and accepted (= cut0 11) (= cut1 7)
        (= (+ freeNew0 freeNew1) (+ free0 cut1 free1 cut0)) (distinct freeNew0 (+ free0 cut1)))""")
    control("forget_inventory_debit", "(and accepted (> cut0 0) (> (+ inv0 freeNew0 held0) money0))")
    control("clear_only_one_counter", "(and accepted (> cut1 0) (positive cutNew0 cut1))")
    control("log_zero_attempt", "(and (= cut0 0) (= cut1 0) (distinct newCount (+ count 1)))")
    control("credit_only_nonexhausted_side", """(and ready (room rows renewals) (due now lastTime retired)
        (< height physical) (> cut0 0) (> cut1 0) (= used0 8) (= used1 0) (not accepted)
        (distinct freeNew1 (+ free1 cut1)))""")
    control("count_renewals_against_ordinary", "(and accepted (>= rows maxRows))")
    control("one_nanosecond_early", """(and (> lastTime 0) (not retired)
        (= now (- (+ lastTime week) 1)) (not (due now lastTime retired)))""")
    control("clock_regression_wraps", """(and (> lastTime 0) (< now lastTime)
        (>= (mod (- now lastTime) RADIX64) week) (not (due now lastTime false)))""")
    control("saturating_deadline", """(and (= now U64) (= lastTime U64)
        (>= now (deadline lastTime)) (not (due now lastTime false)))""")
    control("zero_sentinel_waives_delay", """(and accepted (not retired)
        (= now 0) (= newTime 0) (due 1 newTime false))""")
    control("receiver_net_as_public_credit", """(and accepted (= cut0 11)
        (= free0 0) (= fee 2) (= net 9) (distinct reported0 net))""")
    control("u64_total_wraps", "(and accepted (> sumNew0 U64) (distinct sumNew0 (mod sumNew0 RADIX64)))")
    control("height_is_not_sequence", "(and accepted (> boundary 0) (distinct newCount newHeight))")
    control("forget_legacy_cooldown", """(and (= boundary height) (> boundary 0)
        (= lastTime 1) (= now week) (not retired)
        (not (due now lastTime retired)) (due now 0 retired))""")
    control("allow_past_high", """(and (= width 16) (= horizon live) (= cursor (+ horizon 1))
        (not (validPage cursor horizon live width)))""")
    control("allow_past_live", """(and (= width 16) (= cursor 0) (= horizon (+ live 1))
        (not (validPage cursor horizon live width)))""")
    control("inclusive_after_duplicates", "(and (= k after) (<= k high) (not (included k)))")
    control("floating_high_leaks_append", """(and (= k (+ high 1)) (<= k live)
        (<= k (+ after size)) (not (included k)))""")
    control("u32_add_before_clamp", """(and (< after high) (= high U32) (> (+ after size) U32)
        (< (mod (+ after size) RADIX32) end))""")
    return "".join(lines) + "(exit)\n", rows


def digest(raw):
    return sha256(raw).hexdigest()


def main():
    text, rows = model()
    if sys.argv[1:] == ["--smt2"]:
        sys.stdout.write(text)
        return
    if sys.argv[1:]:
        raise SystemExit("usage: arithmetic.py [--smt2]")
    executable = shutil.which("z3")
    if executable is None:
        raise FileNotFoundError("z3")
    solver = Path(executable).resolve(strict=True)
    identity = digest(solver.read_bytes())
    if identity != "83c45d593a796f35d053a2e6830e8f56f6068e2b9311ca933d423a05eb372037":
        raise ValueError("unreviewed Z3 binary")
    run = subprocess.run([solver, "-in", "-smt2"], input=text, capture_output=True,
                         timeout=30, text=True)
    if run.returncode or run.stderr:
        raise ValueError(f"Z3 failed {run.returncode}\n{run.stderr}\n{run.stdout}")
    results = run.stdout.splitlines()
    expected = ["unsat" if kind == "proof" else "sat" for kind, _ in rows]
    if results != expected:
        raise ValueError([(name, got, want) for (_, name), got, want in
                          zip(rows, results, expected) if got != want] or "Unexpected solver output")
    print(json.dumps({
        "scope": "J19 discharge, public totals and pagination arithmetic",
        "status": "passed",
        "assumptions": ASSUMPTIONS,
        "checkerSha256": digest(Path(__file__).read_bytes()),
        "z3": {"version": "4.15.4", "sha256": identity},
        "smt2Sha256": digest(text.encode()),
        "counts": {kind: sum(tag == kind for tag, _ in rows) for kind in ("proof", "witness", "control")},
        "results": [{"kind": kind, "name": name, "result": answer}
                    for (kind, name), answer in zip(rows, results, strict=True)],
    }, indent=2))


if __name__ == "__main__":
    main()

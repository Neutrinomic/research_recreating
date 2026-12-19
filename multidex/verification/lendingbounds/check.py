#!/usr/bin/env python3
"""Check conditional LP entitlements for an internal, cash-only, debt-free vault."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
SRC = PROJECT / "exchange/src"
REF = "087d668bfece20ccdc0646e284c55848b8d407ec"


def digest(data):
    return sha256(data).hexdigest()


def read_bounds(upstream):
    inputs = {str(f.relative_to(PROJECT)): digest(f.read_bytes()) for f in [HERE / "check.py"]}
    original = {}

    def local(name):
        path = SRC / name
        b = path.read_bytes()
        inputs[str(path.relative_to(PROJECT))] = digest(b)
        return b.decode()

    def motoko(name):
        path = "src/backend/" + name
        data = subprocess.run(["git", "--no-replace-objects", "show", REF + ":" + path],
                              cwd=upstream, capture_output=True, check=True, timeout=15).stdout
        original[path] = digest(data)
        return data.decode()

    def number(body, pattern):
        m = re.search(pattern, body)
        if not m:
            raise ValueError(f"review assumption {pattern}")
        return int(m[1])

    def bound(body, name):
        return number(body, rf"\bconst {name}: [^=]+ = ([0-9_]+);")

    def power(body, name):
        return 10 ** number(body, rf"\bconst {name}: u128 = 10u128.pow\((\d+)\);")

    def scale(body, name):
        return number(body, rf"\blet {name}\s*: Nat = ([0-9_]+);")

    state = local("state.rs")
    history = local("history.rs")
    seats = bound(state, "SEATS")
    per_seat = bound(local("venue/pool.rs"), "MAX_POOLS")
    deposits = bound(state, "MOVES") - seats * bound(state, "ASSETS")
    cutoff = bound(history, "RECOVERY_RESERVE")
    records = bound(history, "MAX_RECORDS")
    ceiling = power(local("engine.rs"), "MAX") * deposits
    wallet = power(local("spot/units.rs"), "MAX_AMOUNT")
    unit = 10 ** number(state, r"DECIMALS: \[u8; ASSETS\] = \[(\d+),")
    main = motoko("main.mo")
    math = motoko("lib/VaultMath.mo")
    scale8 = scale(motoko("lib/Fixed.mo"), "SCALE")
    later = scale(motoko("lib/Types.mo"), "MIN_ORDER_ICPUSD")
    first = scale(main, "LP_MIN_FIRST_DEPOSIT_USD")
    if not ("ORDINARY_MOVES: usize = MOVES - SEATS * ASSETS;" in state
            and 'SYMBOL: [&str; ASSETS] = ["ckUSDC",' in state and unit == 10**6
            and scale8 == 10**8 == scale(math, "LP_VIRTUAL_LP") == scale(math, "LP_VIRTUAL_VALUE")
            and first == 1000 * scale8 and later == 10 * scale8
            and scale(math, "LP_FEE_MAX") * 10 == scale8 and scale(main, "LP_EXIT_FEE_BPS") == 40
            and 'case ("ICPUSD") { 0.50 }' in main
            and 0 < deposits and 2 <= seats and 0 < per_seat
            and 0 < cutoff < records - seats * (1 + per_seat) - 1
            and 1000 * unit < ceiling <= wallet < 2**128):
        raise ValueError("review the unit, fee, journal and cash assumptions")
    return dict(inputs=inputs, reference=REF, blobs=original, unit=unit, depositRows=deposits,
                ceiling=str(ceiling), wallet=str(wallet), seats=seats, pools=per_seat * seats,
                journal=records, legacy=cutoff)


def declarations(*names):
    return "".join(f"(declare-const {n} Int)\n" for n in names)


def check(params, out):
    unit, total, seats = params["unit"], int(params["ceiling"]), params["seats"]
    common = f"""
(set-logic QF_NIA)
(set-option :timeout 5000)
(define-fun U () Int {unit})
(define-fun T () Int {total})
; Floor specified relationally to avoid any solver rule for division by zero.
(define-fun floorOf ((q Int) (n Int) (d Int)) Bool
  (and (> d 0) (<= (* q d) n) (< n (* (+ q 1) d))))
"""
    checks = {}

    def prove(name, given, safety, example, fault):
        if name in checks:
            raise ValueError(name)
        program = common + given + "\n"
        for term in (f"(not {safety})", f"(and {example} {safety})", fault):
            program += f"(push) (assert {term}) (check-sat) (pop)\n"
        if out:
            (out / (name + ".smt2")).write_text(program)
        result = subprocess.run(["z3", "-in"], input=program, text=True, capture_output=True,
                                check=True, timeout=20)
        if result.stdout.split() != ["unsat", "sat", "sat"] or result.stderr:
            raise ValueError((name, result.stdout, result.stderr))
        checks[name] = digest(program.encode())

    # V is the gross deposit, F its owner's free balance. Ownerless residue A
    # is swept before the first mint. Held, locked and segregated claims do
    # not appear in F. A previously funded user's first LP mint can be small.
    admission = declarations("V", "F", "A") + """
(assert (and (<= 0 A) (<= 1 V F) (<= (+ F A) T)))
(define-fun later () Bool (or (>= V (* 10 U)) (= V F)))
"""
    prove("first_minimum", admission, "(=> (>= V (* 1000 U)) (and later (>= V 2)))",
          "(and (= V (* 1000 U)) (= V F))",
          "(and (= V F (- (* 1000 U) 1)) later (< V (* 1000 U)))")
    prove("later_minimum", admission, "(=> (and later (< V (* 10 U))) (= (- F V) 0))",
          "(and (= F V (- (* 10 U) 1)) later)",
          "(and (= F (* 10 U)) (= V (- F 1)) (not later) (>= V (- (* 10 U) 1)))")
    prove("sweep_before_first_mint", admission + declarations("swept", "P") + """
(assert (and (>= V (* 1000 U)) (<= 0 swept A)
             (floorOf P (* 249 (- (+ A V) swept)) 250)))
""", """(=> (= swept A)
             (and (= (+ (- F V) swept (- (+ A V) swept)) (+ F A))
                  (<= (* P 250) (* V 249)) (<= (+ V swept) T)))""",
          "(and (= V (* 1000 U)) (= A swept 1))",
          "(and (= V (* 1000 U)) (= A 2) (= swept 0) (> (* P 250) (* V 249)))")

    # Cash is 100% of holdings and NAV. Its midpoint weight remains one.
    mint = declarations("V", "H", "S", "E", "raw", "cap") + """
(assert (and (<= 1 S H) (>= V 1) (<= (+ V H) T)
             (floorOf E (* 9 V) 10)
             (floorOf raw (* E (+ S U)) (+ H U))
             (floorOf cap (* V S) H)))
(define-fun m () Int (ite (<= raw cap) raw cap))
(define-fun protected ((q Int)) Bool (>= (* (+ H V) S) (* H (+ S q))))
"""
    prove("discount_and_supply", mint,
          "(and (<= 0 m raw E V) (<= (+ S m) (+ H V) T))",
          "(and (= H S (* 1000 U)) (= V (* 10 U)) (= m (* 9 U)))",
          """(and (= H S (* 1000 U)) (= V 11) (= m 9)
             (floorOf 10 (+ (* 9 V) 9) 10) (> (* 10 10) (* 9 V)))""")
    # Replacing a strict weight increase with a non-strict check would
    # reject every positive deposit into a cash-only vault.
    prove("constant_cash_weight", declarations("H", "V", "half", "mid") + """
(assert (and (> H 0) (> V 0) (floorOf half V 2)
             (floorOf mid (* 100000000 (+ H half)) (+ H half))))
(define-fun overCap () Bool (> (* 4 (+ H V)) (* 3 (+ H V))))
(define-fun current () Int (* H (+ H V)))
(define-fun after () Int (* (+ H V) H))
""", """(and overCap (not (> after current)) (= mid 100000000)
             (= (- mid 50000000) 50000000))""",
          "(and (= H (* 1000 U)) (= V 1) (= half 0))",
          "(and overCap (>= after current) (= H (* 1000 U)) (= V (* 10 U)))")
    low = "(and (= H 4996000) (= S U) (= V (* 10 U)) (= raw 3002001) (= m 2001601))"
    prove("no_incumbent_dilution", mint, "(and (protected m) (<= (* m H) (* V S)))",
          low, f"(and {low} (not (protected raw)))")
    prove("offset_safe_above_threshold", mint,
          "(=> (>= S (* 9 U)) (protected raw))",
          "(and (= S (* 9 U)) (= H (* 20 U)) (= V (* 10 U)) (> raw 0))",
          f"(and {low} (not (protected raw)))")
    prove("zero_or_dust_mint", mint + declarations("old") + """
(assert (and (<= 0 old S) (or (= old 0) (>= old 2))))
(define-fun accept () Bool (and (> m 0) (>= (+ old m) 2)))
""", "(=> accept (and (>= m 1) (>= (+ old m) 2) (<= (+ old m) (+ S m))))",
          "(and (= H S (* 1000 U)) (= old 0) (= V 3) (= m 2) accept)",
          "(and (= H S (* 1000 U)) (= old 0) (= V 2) (= m 1) (not accept))")
    # Express preservation directly without dividing either side. An
    # unchanged positive stake has no less gross (or fee-adjusted) value.
    protected = declarations("S", "H", "V", "M") + """
(assert (and (<= 1 S H) (<= 1 M V) (<= (+ H V) T)))
(define-fun fair () Bool (<= (* M H) (* V S)))
"""
    prove("new_position_cannot_extract_cash", protected,
          "(=> fair (<= (* M (+ H V)) (* V (+ S M))))",
          "(and (= S H (* 1000 U)) (= M V (* 10 U)) fair)",
          """(and (= H 4996000) (= S U) (= V (* 10 U)) (= M 3002001)
             (> (* 9960 M (+ H V)) (* 10000 (+ V 1) (+ S M))))""")

    # q=H=N lets us cancel H exactly before multiplying. The fee is
    # reduced from 9960/10000 to 249/250, with one final floor.
    burn = declarations("S", "H", "x", "P") + """
(assert (and (<= 1 x S H T) (floorOf P (* 249 H x) (* 250 S))))
"""
    prove("single_rounding", burn,
          """(and (floorOf P (* 9960 H x) (* 10000 S))
             (<= 0 P H) (<= (* 250 P S) (* 249 x H)))""",
          "(and (= H 7) (= S 6) (= x 2) (= P 2))",
          """(and (= H 7) (= S 6) (= x 2) (floorOf 2 (* H x) S)
                  (floorOf 1 (* 249 2) 250) (< 1 P))""")
    # The IC model avoids p*249 in a single TLC multiplication. Its two
    # encodings should return the same integer as the full-width quotient.
    prove("model_payout", declarations("p", "s", "fee", "net", "q", "r", "part", "quote") + """
(assert (and (>= p 0) (> s 0) (floorOf fee (+ p 249) 250)
             (floorOf net (- p fee) s) (= p (+ (* 250 q) r)) (<= 0 r 249)
             (floorOf part (* 249 r) 250) (floorOf quote (+ (* 249 q) part) s)))
""", "(and (= quote net) (floorOf net (* 249 p) (* 250 s)))",
          "(and (= p 14) (= s 6) (= net 2))",
          "(and (= p 1) (= s 1) (= fee 1) (= net 0) (> (- p q) net))")
    prove("full_exit_nonzero", burn, "(=> (>= x 2) (>= P 1))",
          "(and (= H S x 2) (= P 1))",
          "(and (= H S 3) (= x 1) (= P 0))")
    prove("remaining_backing", burn,
          "(and (>= (* (- H P) S) (* H (- S x))) (>= (- H P) (- S x)))",
          "(and (= H S (* 1000 U)) (= x (* 999 U)) (= (- H P) 4996000))",
          "(and (= H S 3) (= x 2) (< (* (- H P 2) S) (* H (- S x))))")
    prove("last_exit", burn + declarations("swept") + """
(assert (and (= x S) (<= 0 swept (- H P))))
""", """(=> (= swept (- H P))
             (and (<= 1 swept H) (floorOf swept (+ H 249) 250)
                  (= (- H P swept) 0)))""",
          "(and (= H S (* 1000 U)) (= (- H P) swept (* 4 U)))",
          "(and (= H S (* 1000 U)) (= swept 0) (= (- S x) 0) (> (- H P swept) 0))")
    prove("basis", burn + declarations("B", "Bnext") + """
(assert (and (<= S B H) (floorOf Bnext (* B (- S x)) S)))
""", "(and (<= (- S x) Bnext B) (<= Bnext (- H P)) (=> (= x S) (= Bnext 0)))",
          "(and (= H S B (* 1000 U)) (= x S))",
          "(and (= H S B x (* 1000 U)) (> B Bnext))")

    prove("basis_after_mint", mint + declarations("B") + """
(assert (and (<= S B H) (> m 0)))
""", "(<= (+ S m) (+ B V) (+ H V) T)",
          "(and (= S B H (* 1000 U)) (= V (* 10 U)))",
          "(and (= S B H (* 1000 U)) (= V (* 10 U)) (< B (+ S m)))")
    prove("reject_zero_issuance", mint + declarations("old") + """
(assert (<= 2 old S))
(define-fun accepts () Bool (and (> m 0) (>= (+ old m) 2)))
""", "(=> (= m 0) (not accepts))",
          "(and (= old S H (* 1000 U)) (= V 1) (= m 0))",
          "(and (= old S H (* 1000 U)) (= V 1) (= m 0) (>= (+ old m) 2))")
    # Full-value identity is an independent sanity case. It applies only
    # before fees, yield, separate asset valuation or unexpected cash flows.
    prove("par_without_fees", declarations("V", "S", "H", "x", "M", "P") + """
(assert (and (<= 0 S) (= H S) (<= 1 V) (<= (+ H V) T)
             (floorOf M (* V (+ S U)) (+ H U))
             (<= 1 x (+ S M)) (floorOf P (* x (+ H V)) (+ S M))))
""", "(and (= M V) (= P x) (= (- (+ S M) x) (- (+ H V) P)))",
          "(and (= H S 0) (= V x (* 1000 U)))",
          """(and (= H S (* 1000 U)) (= V (* 10 U)) (= x (* 5 U))
             (floorOf 9000000 (* V 9) 10) (< 9000000 M))""")

    # "other" includes peer balances, protocol funds and any other
    # ckUSDC claims. It never includes the LP share count itself.
    custody = declarations("F", "held", "locked", "pools", "other", "H", "v") + """
(define-fun claims ((free Int) (cash Int)) Int (+ free cash held locked pools other))
(define-fun total () Int (claims F H))
(assert (and (>= F 0) (>= held 0) (>= locked 0) (>= pools 0) (>= other 0)
             (>= H 0) (<= total T) (>= v 1)))
"""
    prove("cash_entry", custody, """(=> (<= v F) (and (>= (- F v) 0) (<= (+ H v) T)
              (= (claims (- F v) (+ H v)) total)))""",
          "(and (= total T) (= F v (* 1000 U)) (> held 0) (> locked 0) (> pools 0))",
          """(and (= F 0) (> locked 0) (> held 0) (> pools 0)
             (<= v (+ F locked held pools)) (< (- F v) 0))""")
    prove("cash_exit", custody, """(=> (<= v H)
             (and (>= (- H v) 0) (<= (+ F v) T)
                  (= (claims (+ F v) (- H v)) total)))""",
          "(and (= total T) (= v 1) (= H 2) (= pools 1) (= held 1) (= locked 1))",
          "(and (= total T) (<= v H) (> (claims (+ F v) H) T))")
    # Bounds are for native cash, native LP atoms and their products, not
    # for the unrestricted loan or basket equations. Products use a single
    # wide numerator before flooring. Never multiply both uncancelled Hs.
    prove("intermediates", declarations("a", "b") + """
(assert (and (<= 0 a T) (<= 0 b T)))
""", f"""(and (< (+ a U) {2**128}) (< (* 250 a) {2**128})
             (< (* 250 (+ a U) (+ b U)) {2**256}))""",
          "(= a b T)", f"(and (= a b T) (>= (* 249 a b) {2**128}))")

    # Every active margin pool and LP owner needs an exit. A staged mint
    # may create a new LP owner, so charge a decision and a potential
    # exit before accepting it, even for an existing holder who may exit.
    budget = declarations("R", "pools", "lp", "pending", "legacy") + f"""
(define-fun reserve () Int {params['legacy']})
(define-fun rights () Int (+ pools lp (* 2 pending)))
(assert (and (<= 0 R {params['journal']}) (<= 0 pools {params['pools']})
             (<= 0 lp {seats}) (>= pending 0) (<= 0 legacy reserve)
             (>= R (+ legacy rights))))
"""
    prove("stage", budget, """(=> (>= (- R rights) (+ reserve 3))
             (>= (- R 1) (+ rights 2 reserve)))""",
          f"""(and (= pools {params['pools']}) (= lp {seats}) (= pending 1)
               (= legacy reserve) (= R (+ rights reserve 3)))""",
          """(and (= legacy reserve) (= R (+ rights reserve 2))
              (< (- R 1) (+ rights 2 legacy)))""")
    prove("settle_or_cancel", budget + declarations("added") + """
(assert (and (>= pending 1) (<= 0 added 1)))
(define-fun after () Int (+ pools lp added (* 2 (- pending 1))))
""", "(and (>= (- R 1) (+ legacy after)) (>= (- R 1 after) (- R rights)))",
          "(and (= R (+ rights legacy)) (= added 1) (= pending 1) (= lp 0))",
          "(and (= added 1) (= R (+ rights legacy)) (< (- R 2) (+ legacy after)))")
    prove("full_lp_exit", budget + "(assert (>= lp 1))",
          """(and (>= R 1) (= (- R 1 (- rights 1)) (- R rights))
             (>= (- R 1) (+ legacy (- rights 1))))""",
          "(and (= lp R 1) (= pending pools legacy 0))",
          "(and (= R (+ rights legacy)) (< (- R 1) (+ legacy rights)))")

    # The coalition owns a shares before the operation. For each trade
    # compare its free cash plus gross LP value, clearing positive
    # denominators. A closure of the entire supply is covered by last_exit.
    prove("holder_top_up", protected + declarations("a") + """
(assert (<= 0 a S))
(define-fun prior () Int (* (+ (* a H) (* V S)) (+ S M)))
(define-fun after () Int (* (+ a M) (+ H V) S))
""", "(=> fair (<= after prior))",
          "(and (= H S (* 1000 U)) (= a (* 100 U)) (= V (* 10 U)) (= M (* 9 U)) fair)",
          "(and (= H 4996000) (= S U) (= a 1) (= V (* 10 U)) (= M 3002001) (> after prior))")
    prove("holder_partial_burn", declarations("a", "H", "S", "x", "P") + """
(assert (and (<= 1 x a S H) (< x S) (>= P 0)))
(define-fun prior () Int (* a H (- S x)))
(define-fun after () Int (* S (+ (* P (- S x)) (* (- a x) (- H P)))))
""", "(=> (<= (* P S) (* H x)) (<= after prior))",
          "(and (= H S a (* 1000 U)) (= x (* 500 U)) (= P (* 498 U)))",
          "(and (= H S (* 1000 U)) (= a x (* 100 U)) (= P (+ x 1)) (> after prior))")

    # Minimum acceptable proceeds are independent of minimum share count.
    # even when the expected number of minted shares did not change.
    cliff = "(and (= S 2) (= H 6666667) (= V 10000000) (= m 2) (= quote 8300000))"
    prove("entry_minimum_value", mint + declarations("quote", "minimum", "shares") + """
(assert (and (> minimum 0) (> shares 0)
             (floorOf quote (* 249 m (+ H V)) (* 250 (+ S m)))))
(define-fun accept () Bool (and (>= m shares) (>= quote minimum)))
""", """(= accept (and (>= m shares)
              (>= (* 249 m (+ H V)) (* minimum 250 (+ S m)))))""",
          f"(and {cliff} (= shares 2) (= minimum quote) accept)",
          f"(and {cliff} (= shares m) (= minimum (+ quote 1)) (not accept))")

    prove("exit_minimum_value", burn + declarations("minimum") + """
(assert (>= minimum 1))
""", "(= (>= P minimum) (>= (* 249 H x) (* 250 S minimum)))",
          "(and (= H S (* 1000 U)) (= x (* 999 U)) (= minimum P 995004000))",
          "(and (= H S (* 1000 U)) (= x minimum (* 999 U)) (> P 0) (< P minimum))")

    # Proposal only. Allocate a separate fee reserve immediately on *every*
    # burn, including partial ones. Removing gross from the vault also
    # removes the fee from LP NAV. Never apply this to customer cash twice.
    separate = declarations("S", "H", "x", "g", "p") + """
(assert (and (<= 1 x S H T) (floorOf g (* H x) S) (floorOf p (* 249 g) 250)))
"""
    prove("independent_fee_reserve", separate,
          """(and (<= 0 p g H) (>= (* (- H g) S) (* H (- S x)))
              (>= (- H g) (- S x)) (=> (>= x 2) (> p 0))
              (= (+ (- H g) p (- g p)) H) (=> (= x S) (= g H)))""",
          "(and (= H S (* 1000 U)) (= x (* 500 U)) (= p (* 498 U)) (= g x))",
          "(and (= H S (* 1000 U)) (= x (* 500 U)) (> (+ (- H p) p (- g p)) H))")
    # Link this proposed two-step payout to the one-step reference.
    prove("separate_rounding_delta", separate + declarations("net") + """
(assert (floorOf net (* 249 H x) (* 250 S)))
""", "(<= p net (+ p 1))",
          "(and (= H 7) (= S 6) (= x 2) (= p 1) (= net 2))",
          "(and (= H 7) (= S 6) (= x 2) (> net p))")
    # Only the debited gross leaves inventory. There is no intervening
    # deposit, fill, repayment, interest, external movement or other action.
    two = declarations("H", "S", "x", "y", "g1", "g2", "gross") + """
(assert (and (> x 0) (> y 0) (<= (+ x y) S H T)
          (floorOf g1 (* H x) S) (floorOf g2 (* (- H g1) y) (- S x))
          (floorOf gross (* H (+ x y)) S)))
"""
    prove("gross_split", two,
          "(and (<= (+ g1 g2) gross) (=> (= (+ x y) S) (= (+ g1 g2) H)))",
          "(and (= H 1001) (= S 1000) (= x y 500) (= g1 500) (= g2 501))",
          """(and (= H S (* 1000 U)) (= x y (* 500 U))
             (floorOf 502000000 (* (- H 498000000) y) (- S x))
             (> (+ g1 502000000) gross))""")
    prove("net_split", declarations("g1", "g2", "gross", "a", "b", "c") + """
(assert (and (>= g1 1) (>= g2 1) (<= (+ g1 g2) gross)
             (floorOf a (* 249 g1) 250) (floorOf b (* 249 g2) 250)
             (floorOf c (* 249 gross) 250)))
""", "(and (<= (+ a b) c) (=> (= (+ g1 g2) gross) (>= (+ a b 1) c)))",
          "(and (= g1 2) (= g2 2) (= gross 4) (= a b 1) (= c 3))",
          """(and (= g1 g2 2) (= gross 4)
             (floorOf 2 (+ (* 249 g1) 249) 250) (> (+ 2 2) c))""")
    return checks


def examples(unit):
    """Integer examples. Separate arithmetic quotes do not mutate a shared balance."""

    def insist(condition):
        if not condition:
            raise ValueError("review the example amounts")

    def issue(h, s, v):
        if s == 0:
            insist(h == 0 and v >= 1000 * unit)
            return v, v
        raw = (v * 9 // 10) * (s + unit) // (h + unit)
        return raw, min(raw, v * s // h)

    def pay(h, s, x):
        return 249 * h * x // (250 * s)

    def offset(u):
        s = 1000 * u
        withdrawn = pay(s, s, 999 * u)
        h, s, v = s - withdrawn, u, 10 * u
        raw = (9 * u) * (s + u) // (h + u)
        capped = min(raw, v * s // h)
        prior = pay(h, s, s)

        def quotes(m):
            return dict(minted=m, incumbent=pay(h + v, s + m, s), entrant=pay(h + v, s + m, m))

        original, guarded = quotes(raw), quotes(capped)
        insist(original["incumbent"] < prior <= guarded["incumbent"])
        insist(guarded["entrant"] < v < original["entrant"])
        return dict(unit=u, firstBurnProceeds=withdrawn, holdings=h, supply=s,
                    prior=prior, contribution=v, original=original, guarded=guarded)

    def compare(h, s, x):
        # The same owner burns x and then the rest. The second fee is
        # taken only from the holdings remaining after the first debit.
        g = h * x // s
        single = pay(h, s, s)
        p = pay(h, s, x)
        after = pay(h - g, s - x, s - x)

        def legs(a, b):
            return dict(first=a, last=b, paid=a + b, residual=h - a - b, advantage=a + b - single)

        return dict(holdings=h, supply=s, burn=x, single=single,
                    retained=legs(p, pay(h - p, s - x, s - x)),
                    immediateOneFloor=legs(p, after), immediateTwoFloors=legs(g * 249 // 250, after))

    first = 1000 * unit
    insist(issue(0, 0, first) == (first, first))
    equal = compare(first, first, 500 * unit)
    insist(equal["retained"]["paid"] == 997992000 and equal["immediateTwoFloors"]["paid"] == 996000000)
    v = 10 * unit + 1
    _, m = issue(first, first, v)
    skew = compare(first + v, first + m, 251)
    insist(skew["immediateOneFloor"]["advantage"] == 1 and skew["immediateTwoFloors"]["advantage"] == 0)
    # A guarded mint can still be priced poorly in a vault with very few
    # outstanding share atoms. A customer needs an independent quote floor.
    first = 1666666250
    h, s, v = first - pay(first, first, first - 2), 2, 10 * unit
    raw, m = issue(h, s, v)
    quote = pay(h + v, s + m, m)
    insist((h, raw, m, quote) == (6666667, 1173915, 2, 8300000))
    return dict(offsetReference=offset(10**8), offsetNative=offset(unit), feeSplit=equal,
                roundingSplit=skew, lowSupply=dict(issued=first, burned=first - 2, holdings=h,
                supply=s, contribution=v, raw=raw, minted=m, immediate=quote))


def replay_match(inputs, reference):
    """Compare four states from the original Motoko replay at its own scale."""
    observations = json.loads((HERE.parent / "lendingreference/replay.json").read_bytes())
    if observations["reference"] != REF or any(
            observations["blobs"][name.removeprefix("src/backend/")] != sha
            for name, sha in inputs["blobs"].items()):
        raise ValueError("Motoko replay uses different sources")
    cash = 1000 * reference["unit"]
    h, s, v = reference["holdings"], reference["supply"], reference["contribution"]
    m, p = reference["original"]["minted"], reference["original"]["entrant"]
    # Independent state projection, never used to define an SMT assumption.
    expected = {
        "offset.first": (cash, cash, cash, 0, 0, v),
        "offset.partial": (h, s, s, 0, cash - h, v),
        "offset.second": (h + v, s + m, s, m, cash - h, 0),
        "offset.secondExit": (h + v - p, s, s, 0, cash - h, p),
    }
    for name, amounts in expected.items():
        row = observations["rows"][name]
        if (tuple(row[k] for k in ("vCash", "supply", "aLp", "bLp", "aCash", "bCash")) != amounts
                or row["nav"] != row["vCash"] or row["lent"] != 0 or row["totalLock"] != 0):
            raise ValueError(f"Original LP replay disagrees at {name}")
    return list(expected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    parser.add_argument("--upstream", type=Path, default=Path("/tmp/public-multidex"))
    parser.add_argument("--emit", type=Path, help="Save the SMT-LIB programs in a new directory")
    args = parser.parse_args()
    # Read the pinned local git objects even if the working tree has changed.
    os.environ["GIT_NO_LAZY_FETCH"] = "1"
    os.environ["GIT_ALLOW_PROTOCOL"] = ""
    if args.emit:
        args.emit.mkdir()
    inputs = read_bounds(args.upstream)
    version = subprocess.run(["z3", "-version"], text=True, capture_output=True, check=True,
                             timeout=10).stdout.strip()
    result = dict(scope="Conditional arithmetic only, debt-free single-asset LP design",
                  solver=version, **inputs, obligations=check(inputs, args.emit), examples=examples(inputs["unit"]))
    result["referenceStates"] = replay_match(inputs, result["examples"]["offsetReference"])
    target = HERE / "summary.json"
    if args.write:
        target.write_text(json.dumps(result, indent=2) + "\n")
    elif json.loads(target.read_text()) != result:
        raise SystemExit("LP arithmetic, source, solver or controls changed")
    size = len(result["obligations"])
    print(f"{size} conditional checks, {size} witnesses, {size} controls, {len(result['examples'])} examples")

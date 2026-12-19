"""One-turn clock refinement for the v12 replacement decision. Run locally."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
# A zero in Rust denotes no deadline. In this calculation absent deadlines
# sort after every u64. All input times are nanoseconds on the same IC clock.
BASE = """
(set-logic QF_LIA)
(set-option :timeout 5000)
(define-fun maxTime () Int 18446744073709551615)
(define-fun never () Int (+ maxTime 1))
(define-fun earliest ((x Int) (y Int)) Int (ite (< x y) x y))
(declare-const prev Int)
(declare-const now Int)
(declare-const seconds Int)
(declare-const parent Int)
(declare-const peers Int)
(declare-const surviving Int)
(declare-const other Int)
(declare-const wake Int)
(declare-const deliver Int)
(declare-const extra Int)
(declare-const code Int)
(declare-const trap Bool)
(define-fun duration () Int (* seconds 1000000000))
(define-fun old () Int (ite (= seconds 0) never (+ prev duration)))
(define-fun fresh () Int (ite (= seconds 0) never (+ now duration)))
(assert (and (<= 0 prev now maxTime) (> now 0)
             (or (= seconds 0) (<= 5 seconds 86400))
             (=> (> seconds 0) (<= old maxTime))
             (< now old) (< now parent) (<= parent never)
             (< now peers) (<= peers surviving never)
             (< now other) (<= other never)
             (<= 0 extra maxTime) (<= now deliver maxTime)))
; peers = minimum over all other timed tickets, surviving = after matches.
; other = unaffected leases and already scheduled timing obligations.
(define-fun before () Int (earliest (earliest parent peers) (earliest old other)))
(assert (<= 1 wake before))
(assert (or (= code 0) (= code 3) (= code 5) (= code 6) (= code 7) (= code 12) (= code 24) (= code 25) (= code 26)))
(define-fun fits () Bool (or (= seconds 0) (<= fresh maxTime)))
(define-fun commit () Bool (and fits (not trap)))
(define-fun placed () Bool (and commit (= code 0)))
(define-fun live () Int (ite commit fresh old))
(define-fun child () Int (ite (and placed (> extra 0)) extra never))
(assert (or (= child never) (> child now)))
(define-fun hard () Int (ite commit (ite placed (earliest surviving child) peers)
                                    (earliest parent peers)))
(define-fun after () Int (earliest hard (earliest live other)))
; A timer turn reads the post-message minimum and recomputes the due mask.
(define-fun service () Bool (<= after deliver))
(define-fun fire () Bool (and service (<= live deliver)))
(define-fun early () Bool (and (<= wake deliver) (< deliver after)))
"""

# For each row disprove a violation, require a reachable positive example,
# then require a concrete counterexample to an altered assumption or rule.
CASES = {
    "untimed": (
        "(and placed (= extra 0))",
        "(and (<= wake after) (<= before after))",
        "(and (< before after never) (< peers surviving) (= wake parent))",
        # Replacing a resting ticket with an earlier forced deadline is unsafe.
        "(and (< now deliver) (< (earliest after deliver) wake))"),
    "refusal": (
        "(and commit (distinct code 0))",
        "(and (<= wake after) (= hard peers) (= live fresh))",
        "(and (= code 6) (= wake parent) (< parent old fresh never))",
        # Dropping the wake on cancellation can strand a renewed lease.
        "(and (= after fresh) (= wake parent) (< parent old fresh never) (> never after))"),
    "rollback": (
        "trap",
        "(and (= after before) (= live old) (<= wake after))",
        "(and (= wake parent) (< parent old fresh never))",
        # Publishing the projected alarm despite rollback misses the parent.
        "(and (= before parent) (< before (earliest peers (earliest fresh other))))"),
    "overflow": (
        "(not fits)",
        "(and (not commit) (= live old) (= after before))",
        "(and (= old maxTime) (= now (- maxTime 1)))",
        # A wrapping add would permit an already-expired cutoff.
        "(and (< (- fresh never) now) (> fresh never))"),
    "early": (
        "(and commit early)",
        "(and (not service) (not fire) (or (= after never) (> after deliver)))",
        "(and (= wake old deliver) (< deliver fresh never) (= after fresh))",
        # A cached pre-renewal cutoff would disconnect a live account.
        "(and (<= old deliver) (< deliver live) (not fire))"),
    "other_due": (
        "(and commit (<= other deliver) (< deliver live))",
        "(and service (not fire))",
        "(and (= old other wake deliver) (< deliver live never))",
        # A different owner's due maintenance cannot authorize the old mask.
        "(and service (<= old deliver) (not fire))"),
    "cutoff": (
        "(and commit (= deliver live))",
        "(and service fire)",
        "(and (= seconds 86400) (= live maxTime))",
        # A strict rather than inclusive cutoff loses this exact tick.
        "(and fire (not (< live deliver)))"),
    "timed": (
        "(and placed (> extra 0))",
        "(<= (earliest wake extra) after)",
        "(and (= after extra) (< now extra wake never))",
        # Omitting rearm for a newly timed successor could miss its deadline.
        "(and (< after wake) (= after extra))"),
    "disarmed": (
        "(and commit (= seconds 0) (= extra 0))",
        "(and (= live never) (not fire) (<= wake after))",
        "(and (< before never) (= after never))",
        # Silently arming a previously disarmed customer would need a new wake.
        "(and (= wake never) (< (+ now 5000000000) wake))"),
}


# Separate witnesses prevent an impossible price rejection from satisfying
# the general bound for cancellation without an earlier wake.
for code in (24,25,26):
    assumption, claim, witness, fault = CASES["refusal"]
    CASES[f"price_{code}"] = (f"(and commit (= code {code}))", claim,
                               witness.replace("(= code 6)", f"(= code {code})"),fault)

def verify(case, row):
    assumption, claim, witness, fault = row
    program = BASE + f"(assert {assumption})\n"
    for extra in [f"(not {claim})", f"(and {witness} {claim})", fault]:
        program += f"(push) (assert {extra}) (check-sat) (pop)\n"
    r = subprocess.run(["z3", "-in"], input=program, text=True, capture_output=True,
                       check=True, timeout=20)
    if r.stdout.split() != ["unsat", "sat", "sat"] or r.stderr:
        raise ValueError((case, r.stdout, r.stderr))
    return hashlib.sha256(program.encode()).hexdigest()


def report():
    # Keep the reviewed dispatch boundary explicit even on a manual refresh.
    dispatch = (PROJECT / "exchange/src/venue/mod.rs").read_text()
    guard = "replacement::REPLACE => a.extra != 0 || owner.stage_count != 0,"
    if dispatch.count(guard) != 1 or "if refresh_clock && let Some(wake)" not in dispatch:
        raise ValueError("review replacement wake policy")
    sources = [HERE / "check.py",
               PROJECT / "verification/replacementic/Replacement.tla",
               PROJECT / "verification/disconnect/Disconnect.tla"]
    sources += [PROJECT / "exchange/src" / file for file in (
        "venue/mod.rs", "venue/timer.rs", "venue/release.rs", "venue/replacement.rs",
        "maker/mod.rs", "maker/memory/v1.rs", "spot.rs", "spot/query/deadlines.rs")]
    return dict(obligations={k: verify(k, v) for k, v in CASES.items()},
                inputs={str(p.relative_to(PROJECT)): hashlib.sha256(p.read_bytes()).hexdigest()
                        for p in sources},
                witnesses=len(CASES), controls=len(CASES),
                solver=subprocess.check_output(["z3", "--version"], text=True).strip())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--write", action="store_true")
    args = parser.parse_args()
    output = report()
    path = HERE / "summary.json"
    if args.check and json.loads(path.read_text()) != output:
        raise SystemExit("Replacement timing inputs or Z3 results changed")
    if args.write:
        path.write_text(json.dumps(output, indent=2, sort_keys=True) + "\n")
    print(f"{len(CASES)} replacement timing obligations, witnesses and fault controls passed")

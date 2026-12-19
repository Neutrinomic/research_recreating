"""Relate the API's explicit continuation rules to the arithmetic page model."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from arithmetic import PAGE, PRELUDE, digest

# validPage describes offsets for a mathematical slice, including an empty
# slice. An API caller may supply no cursor or an explicit interior offset.
API = """
(declare-const continuation Bool)
(declare-const poolMatches Bool)
(declare-const creationMatches Bool)
(declare-const prefixMatches Bool)
(define-fun bound () Bool (and poolMatches creationMatches prefixMatches))
(define-fun acceptedPage () Bool (and (<= 1 width 16)
  (or (not continuation) (and bound (> cursor 0) (< cursor horizon) (<= horizon live)))))
(define-fun startIndex () Int (ite continuation cursor 0))
(define-fun top () Int (ite continuation horizon live))
(define-fun stop () Int (ite (< (+ startIndex width) top) (+ startIndex width) top))
(assert (<= live physical))
"""
PROOFS = {
    'accepted_offsets_only':'(=> acceptedPage (validPage startIndex top live width))',
    'first_page':'(=> (and acceptedPage (not continuation)) (and (= startIndex 0) (= top live)))',
    'no_empty_continuation':'(=> (and acceptedPage continuation) (< 0 startIndex stop))',
    'empty_only_at_genesis':'(=> acceptedPage (= (= startIndex stop) (and (not continuation) (= live 0))))',
    'live_width_safe':'(=> acceptedPage (and (< (+ startIndex width) U32) (< (+ startIndex 1) U32)))',
    'wrong_identity':'(=> (and continuation (not bound)) (not acceptedPage))',
    'no_edge_cursor':'(=> (and continuation (or (= cursor 0) (>= cursor horizon))) (not acceptedPage))',
    'next_is_interior':'(=> (and acceptedPage (< stop top)) (< 0 stop top))',
    'physical_bound_implies_progress':'(=> (and acceptedPage (< startIndex top)) (<= (+ startIndex 1) stop top live physical))',
    'same_slice':'(=> (and acceptedPage (= startIndex after) (= width size) (= top high)) (= end stop))',
}
EXAMPLES = {
    'initial_empty':'(and acceptedPage (not continuation) (= live 0))',
    'short_last_after_append':'(and acceptedPage continuation (= live 18) (= cursor 16) (= horizon 17) (= width 16) (= stop 17))',
    'highest_legal_offset':'(and acceptedPage continuation (= width 16) (= cursor (- physical 1)) (= stop physical))',
}
CONTROLS = {
    'zero_cursor':'(and bound continuation (= cursor 0) (> horizon 0))',
    'terminal_cursor':'(and bound continuation (= cursor horizon) (> horizon 0))',
    'switched_pool':'(and continuation (not poolMatches) (< 0 cursor horizon))',
    'switched_creation':'(and continuation (not creationMatches) (< 0 cursor horizon))',
    'switched_prefix':'(and continuation (not prefixMatches) (< 0 cursor horizon))',
}

def main():
    checks = [(k,'unsat',f'(not {v})') for k,v in PROOFS.items()]
    checks += [(k,'sat',v) for k,v in EXAMPLES.items()]
    checks += [(k,'sat',f'(and {v} (validPage cursor horizon live width) (not acceptedPage))')
               for k,v in CONTROLS.items()]
    data = PRELUDE + PAGE + API + ''.join(
        f'; {name}\n(push)\n(assert {term})\n(check-sat)\n(pop)\n' for name,_,term in checks)
    solver=Path(shutil.which('z3')).resolve()
    if digest(solver.read_bytes())!='83c45d593a796f35d053a2e6830e8f56f6068e2b9311ca933d423a05eb372037':
        raise ValueError('Z3 identity')
    result=subprocess.run([solver,'-in','-smt2'],input=data,text=True,capture_output=True,timeout=30)
    if result.returncode or result.stderr or result.stdout.splitlines()!=[v for _,v,_ in checks]:
        raise ValueError(result.stdout+result.stderr)
    print(json.dumps(dict(model=digest(data.encode()), proofs=len(PROOFS), witnesses=len(EXAMPLES),
        controls=len(CONTROLS), results={k:v for k,v,_ in checks}),indent=2))

if __name__=='__main__':
    main()

#!/usr/bin/env python3
"""Offline integer obligations for the proposed user-only fallback price."""
from pathlib import Path
import argparse
import hashlib
import json
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'staging'))
from holds import solve, require
from rounding import SCALE, compare, valid

WIDE = 2**128 - 1
# Largest Nat64 anchor with zero decimals converted to an E8 price. Also
# covers the 10^23 input bound of the venue's current primary publishers.
ANCHOR = (2**64 - 1) * SCALE


def check():
    prelude = f"""
    (declare-const ref Int)
    (declare-const limit Int)
    (assert (and (<= 1 ref {ANCHOR}) (<= 1 limit {WIDE})))
    (define-fun ceiling () Int (div (* 102 ref) 100))
    (define-fun floorPrice () Int (div (+ (* 98 ref) 99) 100))
    (define-fun bid () Int (ite (< limit ceiling) limit ceiling))
    (define-fun ask () Int (ite (> limit floorPrice) limit floorPrice))
    (define-fun bidOk ((p Int)) Bool
        (and (<= 1 p limit) (<= (* 100 p) (* 102 ref))
             (or (= p limit) (> (* 100 (+ p 1)) (* 102 ref)))))
    (define-fun askOk ((p Int)) Bool
        (and (<= limit p {WIDE}) (>= (* 100 p) (* 98 ref))
             (or (= p limit) (< (* 100 (- p 1)) (* 98 ref)))))
    """
    checks = {}
    def prove(name, claim, case, fault, extra=''):
        checks[name] = solve(name, prelude+extra, claim, case, fault)
    high = f'(and (= ref {ANCHOR}) (= limit {WIDE}))'
    prove('intermediates', f'(and (<= (* 102 ref) {WIDE}) (<= (+ (* 98 ref) 99) {WIDE}))',
          high, '(> (* 102 ref) 18446744073709551615)')
    prove('bid', '(bidOk bid)', high,
          '(and (> limit ceiling) (not (bidOk (div (+ (* 102 ref) 99) 100))))')
    prove('ask', '(askOk ask)', '(and (= ref 51) (= limit 1))',
          '(and (< limit floorPrice) (not (askOk (div (* 98 ref) 100))))')
    prove('cap', '(=> (< limit ceiling) (= bid limit))', '(and (= limit 1) (= ref 2))',
          '(and (< limit ceiling) (not (bidOk ceiling)))')
    prove('floor', '(=> (> limit floorPrice) (= ask limit))', high,
          '(and (> limit floorPrice) (not (askOk floorPrice)))')
    # Exact quote numerators for a fixed lot and base scale. A smaller
    # numerator follows from bid <= limit and a nonnegative lot size.
    prove('buyReserve',
          '(<= (hold new) (hold old))', '(and (= new 1) (= old 1000))',
          '(and (= new old) (> (+ (hold new) (hold old)) (hold old)))',
          '''
    (declare-const new Int) (declare-const old Int)
    (assert (<= 1 new old))
    (define-fun hold ((gross Int)) Int (+ gross (div (+ gross 999) 1000)))
          ''')
    require(len(set(checks.values()))==len(checks), 'repeated obligation')
    samples = 0
    for ref in (0, 1, 49, 50, 51, 10**23, ANCHOR-1, ANCHOR):
        for limit in (1, 49, 51, 10**23, WIDE):
            for buy in (True,False):
                require(valid(compare(ref, limit, buy)[1],ref,limit,buy), 'boundary price')
                samples += 1
    return dict(obligations=checks,witnesses=len(checks),faults=len(checks),
                samples=samples, maxReference=ANCHOR,
                inputs={str(p.relative_to(HERE.parent)):hashlib.sha256(p.read_bytes()).hexdigest()
                        for p in (Path(__file__),HERE/'rounding.py',HERE.parent/'staging/holds.py')})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check',action='store_true')
    report = check()
    if parser.parse_args().check:
        require(report==json.loads((HERE/'bounds.json').read_text()),'price obligations changed')
    print(json.dumps(report,indent=2))

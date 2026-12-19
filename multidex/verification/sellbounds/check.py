#!/usr/bin/env python3
"""Local Z3 checks for cumulative gross proceeds on a partially filled sell."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SCALES = {'ckBTC': 10**10, 'ckETH': 10**20, 'ICP': 10**10, 'ckSOL': 10**11}
SOURCES = ('exchange/src/state.rs', 'exchange/src/spot.rs', 'exchange/src/spot/units.rs',
           'exchange/src/spot/query/rollover.rs', 'exchange/src/spot/query/stage_views.rs',
           'exchange/src/venue/staging/replace.rs','exchange/client/staging.mjs',
           'exchange/client/stage-replace.mjs','exchange/client/stage-replace-form.mjs',
           'verification/sellbounds/check.py')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def prove(name, fields, hypotheses, conclusion, example, wrong):
    """Prove the implication, exhibit a legal case, refute the changed conclusion."""
    variables = ''.join(f'(declare-const {x} Int)\n' for x in fields.split())
    query = '(set-logic QF_NIA)\n(set-option :timeout 5000)\n' + variables + hypotheses
    for expr in (f'(not {conclusion})', f'(and {example} {conclusion})',
                 f'(and {example} {conclusion} (not {wrong}))'):
        query += f'\n(push) (assert {expr}) (check-sat) (pop)\n'
    result = subprocess.run(['z3', '-in'], input=query, capture_output=True, text=True, timeout=20)
    require(result.returncode == 0 and result.stdout.split() == ['unsat', 'sat', 'sat'],
            f'{name}: {result.stdout} {result.stderr}')
    return sha256(query.encode()).hexdigest()


def fee_step(divisor):
    # k slices have gross A and fee B. One further positive slice has
    # gross g and fee b. The empty prefix has k=A=B=0 in either role.
    return prove(f'fee{divisor}', 'k A B g b r', f'''
        (define-fun m () Int {divisor})
        (define-fun countOK ((n Int) (total Int) (paid Int)) Bool
          (and (>= n 0) (>= paid 0) (<= (* m paid) total)
               (= (= n 0) (= total 0))
               (<= n (- total (* (- m 1) paid)))))
        (assert (countOK k A B))
        (assert (and (> g 0) (>= b 0) (<= 0 r) (< r m) (= g (+ (* m b) r))))
        ''',
        '''(and (countOK 0 0 0) (>= (- g (* (- m 1) b)) 1)
                (countOK (+ k 1) (+ A g) (+ B b)))''',
        '(and (= k 0) (= g m))',
        # Subtracting m times the fee forgets the positive quotient.
        '(<= (+ k 1) (- (+ A g) (* m (+ B b))))')


def obligations():
    # Symbolic price P and positive denominator D. No machine-width
    # multiplication, rounding modes, or real-valued arithmetic in the proof.
    domain = '(assert (and (>= P 1) (>= D 1)))\n'
    invariant = domain + '''
        (define-fun valid ((F Int) (G Int) (N Int)) Bool
          (and (<= 0 N F) (<= N G) (= (= F 0) (= N 0)) (= (= G 0) (= N 0))
               (<= (* F P) (+ (* D G) (* N (- D 1))))))
        '''
    cases = {}
    cases['empty'] = prove('empty', 'P D', invariant,
        '(valid 0 0 0)', '(and (= D 1) (= P 1))',
        # The strict rounding bound is invalid on the empty prefix.
        '(< (* 0 P) (* D (+ 0 0)))')
    cases['slice'] = prove('slice', 'P D q p g r', domain + '''
        (assert (and (>= q 1) (>= p P) (> g 0) (<= 0 r) (< r D)
                     (= (* q p) (+ (* D g) r))))
        ''',
        '(and (<= (* q P) (+ (* D g) (- D 1))) (< (* q P) (* D (+ g 1))))',
        '(and (= D 10000000000) (= q 1) (= p P) (= P (- (* 2 D) 1)))',
        # A per-fill floor can drop a nonzero fraction.
        '(<= (* q P) (* D g))')
    cases['append'] = prove('append', 'P D F G N q g', invariant + '''
        (assert (valid F G N))
        (assert (and (>= q 1) (>= g 1) (<= (* q P) (+ (* D g) (- D 1)))))
        ''',
        '(valid (+ F q) (+ G g) (+ N 1))',
        '''(and (= D 10000000000) (= P (- (* 2 D) 1))
                (= F 200) (= G 200) (= N 200) (= q 1) (= g 1))''',
        # Do not lose one fill's rounding allowance on a page boundary.
        '(valid (+ F q) (+ G g) N)')
    cases['takerFee'] = fee_step(1000)
    cases['makerFee'] = fee_step(2000)
    cases['count'] = prove('count', 'F n0 n1 G0 T0 G1 T1', '''
        (define-fun small ((x Int) (y Int)) Int (ite (< x y) x y))
        (define-fun N () Int (+ n0 n1))
        (define-fun I () Int (- G0 (* 999 T0)))
        (define-fun L () Int (- G1 (* 1999 T1)))
        (define-fun maxN () Int (small F (+ (small 127 I) L)))
        (assert (and (<= 1 N F) (<= 0 n0 127) (>= n1 0)
                     (>= T0 0) (>= T1 0) (<= n0 I) (<= n1 L)))
        ''',
        '(and (<= 1 N maxN F) (<= maxN (+ G0 G1)))',
        '''(and (= F 201) (= n0 0) (= G0 0) (= T0 0)
                (= n1 201) (= G1 201) (= T1 0))''',
        # Only the initial pass has a bound from the working book size.
        '(<= N (small 128 maxN))')
    cases['floor'] = prove('floor', 'P D F G N maxN x r', invariant + '''
        (assert (and (valid F G N) (> F 0) (<= N maxN)
                     (= (* F P) (+ (* D x) r)) (<= 0 r) (< r D)))
        ''',
        '''(and (>= N 1) (>= G 1) (< (* F P) (* D (+ G N)))
                (<= x (- (+ G N) 1)) (<= x (- (+ G maxN) 1)))''',
        '''(and (= D 10000000000) (= P (- (* 2 D) 1))
                (= F 201) (= G 201) (= N 201) (= maxN 201) (= x 401))''',
        # The real discount is maxN-1, and it can be attained exactly.
        '(<= x (- (+ G maxN) 2))')
    require(len(set(cases.values())) == len(cases), 'repeated query')
    return cases


def compatible(filled, price, scale, initial, initial_fee, gross, fee):
    """Necessary seller condition on cumulative receipt fields, in native atoms."""
    later, later_fee = gross - initial, fee - initial_fee
    if price <= 0 or scale <= 0 or filled < 0 or initial_fee < 0 or later_fee < 0:
        return False
    if initial < 1000*initial_fee or later < 2000*later_fee:
        return False
    if not filled:
        return gross == 0
    cap = min(filled, min(127, initial - 999*initial_fee) + later - 1999*later_fee)
    return gross > 0 and cap >= 1 and filled*price // scale <= gross + cap - 1


def examples(scale):
    # (quantity, execution price) pairs. The price is fixed at P for later
    # maker executions. Check every prefix, even after 128 cumulative fills.
    prefixes = 0
    rows = {}

    def exercise(label, price, initial, later):
        nonlocal prefixes
        require(len(initial) <= 127 and price > 0, label)
        filled = count = 0
        gross, fees = [0, 0], [0, 0]
        for role, fills in enumerate((initial, later)):
            for q, p in fills:
                g = q*p // scale
                require(q > 0 and p >= price and g > 0 and (role == 0 or p == price), label)
                filled += q
                count += 1
                gross[role] += g
                fees[role] += g // (1000 if role == 0 else 2000)
                cap = min(filled, min(127, gross[0] - 999*fees[0]) + gross[1] - 1999*fees[1])
                floor = filled*price // scale
                require(count <= cap <= min(filled, sum(gross))
                        and floor <= sum(gross) + count - 1
                        and compatible(filled, price, scale, gross[0], fees[0], sum(gross), sum(fees)), label)
                prefixes += 1
        rows[label] = dict(filled=filled, initialGross=gross[0], initialFee=fees[0],
                           laterGross=gross[1], laterFee=fees[1], maxN=cap,
                           floor=floor, gross=sum(gross), executions=len(initial)+len(later))
        return rows[label]

    price = 2*scale - 1
    tiny = (1, price)
    late = exercise('makerOnly', price, [], [tiny]*201)
    require(late['maxN'] == late['gross'] == 201 and late['floor'] == 401, 'maker-only saturation')
    mixed = exercise('bothRoles', price, [tiny]*127, [tiny]*257)
    require(mixed['maxN'] == mixed['gross'] == 384 and mixed['floor'] == 767, 'mixed saturation')
    exact = exercise('feeBoundaries', scale, [(1, 1999*scale), (1, 1000*scale), (1, 999*scale)],
                     [(1999, scale), (2000, scale), (2001, scale)])
    require((exact['initialFee'], exact['laterFee']) == (2, 2), 'fee thresholds')
    capped = exercise('initialCap', scale, [(999, scale)]*127, [])
    require(capped['maxN'] == 127, 'initial cap')
    improved = exercise('priceImprovement', scale, [(1, 2*scale)], [(1, scale)])
    require(improved['maxN'] == 2 and improved['floor'] == 2, 'quantity cap')
    below = exercise('subAtomFloor', 1, [(1, scale)], [])
    require(below['floor'] == 0 and below['gross'] == 1, 'positive gross with zero floor')
    wide = exercise('wide', scale, [], [(10**27, scale)])
    require(wide['gross'] == 10**27 and wide['maxN'] == 10**27//2000, 'wide product')
    require(compatible(0, price, scale, 0, 0, 0, 0), 'empty prefix')
    invalid = {
        'emptyCredit': (0, price, 0, 0, 1, 0),
        'noGross': (1, 1, 0, 0, 0, 0),
        'initialFee': (1, scale, 999, 1, 999, 1),
        'laterFee': (1, scale, 0, 0, 1999, 1),
        'grossRegression': (1, scale, 2, 0, 1, 0),
        'feeRegression': (1, scale, 1000, 1, 1001, 0),
        'makerShort': (201, price, 0, 0, 200, 0),
        'mixedShort': (384, price, 127, 0, 383, 0),
        'initialCap': (129, price, 129, 0, 129, 0),
        'makerBudget': (2001, scale, 0, 0, 2000, 1),
        'takerBudget': (1001, scale, 1000, 1, 1000, 1),
        'quantityCap': (1, 3*scale, 2, 0, 2, 0),
    }
    for label, (filled, limit, *cash) in invalid.items():
        require(not compatible(filled, limit, scale, *cash), 'accepted invalid ' + label)
    return dict(prefixes=prefixes, cases=rows, rejected=sorted(invalid))


def run():
    cases = obligations()
    fixtures = {name: examples(scale) for name, scale in SCALES.items()}
    return dict(solver=subprocess.check_output(['z3', '-version'], text=True).strip(),
                obligations=cases, witnesses=len(cases), controls=len(cases),
                scales=SCALES, examples=fixtures,
                prefixes=sum(x['prefixes'] for x in fixtures.values()),
                rejected=sum(len(x['rejected']) for x in fixtures.values()),
                inputs={name:sha256((ROOT/name).read_bytes()).hexdigest() for name in SOURCES})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--write', action='store_true')
    args = parser.parse_args()
    out = HERE/'summary.json'
    result = run()
    data = json.dumps(result, indent=2, sort_keys=True) + '\n'
    if args.check:
        require(data == out.read_text(), 'seller checks or sources changed')
    elif args.write:
        out.write_text(data)
    print(data, end='')

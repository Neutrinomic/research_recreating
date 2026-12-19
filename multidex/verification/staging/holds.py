"""Local arithmetic checks for a reserved FOK release. No canister is installed."""
from hashlib import sha256
from pathlib import Path
import json
import re
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[1] / 'exchange/src'


def require(ok, why):
    if not ok:
        raise ValueError(why)


def value(file, name):
    s = (SRC / file).read_text()
    m = re.search(rf'\bconst {name}: [^=]+ = ([\d_]+);', s)
    require(m, f'Check {file} {name}')
    return int(m[1])


def solve(tag, prelude, claim, case, fault):
    # A violating assignment for the exact rule must be impossible, a
    # boundary witness reachable, and the deliberately altered rule unsafe.
    queries = [f'(not {claim})',f'(and {case} {claim})',fault]
    body = '(set-logic QF_LIA)\n(set-option :timeout 5000)\n' + prelude
    body += ''.join(f'\n(push) (assert {q}) (check-sat) (pop)' for q in queries)
    got = subprocess.run(['z3','-in'], input=body, capture_output=True, text=True, timeout=20)
    require(got.returncode == 0 and got.stdout.split() == ['unsat','sat','sat'],
            f'{tag}: {got.stdout} {got.stderr}')
    return sha256(body.encode()).hexdigest()


def buy(d):
    # x, y are the exact quote numerators for a slice and the remainder
    # at the limit. z is the slice numerator at its better or equal maker price.
    pre = f"""
    (declare-const x Int) (declare-const y Int) (declare-const z Int)
    (assert (and (>= y 0) (>= z {d}) (>= x z)))
    (declare-const g Int)
    (assert (and (<= (* g {d}) z) (< z (* (+ g 1) {d}))))
    (define-fun up ((n Int) (q Int)) Bool
        (and (< (* (- q 1) {d}) n) (<= n (* q {d}))))
    (define-fun fee ((n Int) (f Int)) Bool
        (and (< (* (- f 1) 1000) n) (<= n (* f 1000))))
    (declare-const gross Int) (declare-const left Int)
    (declare-const oldFee Int) (declare-const leftFee Int) (declare-const taker Int)
    (assert (and (up (+ x y) gross) (up y left) (fee gross oldFee) (fee left leftFee)
                 (<= (* 1000 taker) g) (< g (* 1000 (+ taker 1)))))
    (define-fun h () Int (+ gross oldFee))
    (define-fun keep () Int (+ left leftFee))
    (define-fun debit () Int (+ g taker))
    """
    return solve('buy',pre,'(>= h (+ debit keep))',
                 f'(and (= x {d*1000}) (= x z) (= y 1) (= h (+ debit keep)))',
                 '(and (= y 0) (< gross debit))')


def conservation(maker_buys):
    buyer, seller = ('m','t') if maker_buys else ('t','m')
    pre = f"""
    (declare-const g Int) (declare-const quantity Int) (declare-const slice Int)
    (assert (and (> g 0) (> slice 0) (<= slice quantity)))
    (define-fun m () Int (div g 2000))
    (define-fun t () Int (div g 1000))
    (define-fun vault () Int (div (+ m t) 2))
    (define-fun treasury () Int (- (+ m t) vault))
    (define-fun cost () Int (+ g {buyer}))
    (define-fun net () Int (- g {seller}))
    (define-fun remaining () Int (- quantity slice))
    """
    return solve('conservation',pre,
                 '(and (>= remaining 0) (= quantity (+ remaining slice)) (> net 0) '
                 '(<= cost (+ g t)) (= cost (+ net vault treasury)))',
                 '(and (= g 2000) (= slice quantity) (= treasury 2))',
                 '(not (= cost (+ net vault vault)))')


def budget():
    n = value('spot.rs','ORDERS')
    require(n == value('history.rs','ORDER_CANCELS'), 'book and cancellation limits differ')
    tail = value('history.rs','RECOVERY_RESERVE')
    other = (value('state.rs','ASSETS') + value('state.rs','MOVES') +
             value('state.rs','MAX_PENDING') * (1 + value('history.rs','SCAN_PAGES')) +
             value('state.rs','SEATS'))
    # Only for terminal FOK. A pending stage can refund OR release and
    # terminate, never require another cancel after its terminal decision.
    pre = f"""
    (declare-const live Int) (declare-const pending Int) (declare-const release Int)
    (assert (and (>= live 0) (>= pending 0) (>= release 0)
                 (<= release pending) (<= (+ live pending) {n})))
    (define-fun reserved () Int (+ {other} {n}))
    (define-fun consumed () Int (+ {other} live (- pending release) release))
    """
    return solve('closures',pre,
                 f'(and (<= consumed reserved) (<= reserved {tail}))',
                 f'(and (= pending {n}) (= release pending) (= consumed 797))',
                 '(> (+ consumed release) reserved)')


def exercise(scales):
    # Compile the actual helper, with the exact constants from the exchange.
    # Python arbitrary-precision arithmetic supplies independent expectations.
    rows = []
    for asset,d in enumerate(scales,1):
        for price in (1, 100000000, 10100000000, 10**19+1):
            for gross in (1, 999, 1000, 1999, 2000, 2001, 10**23):
                part = (gross*d+price-1)//price
                for remainder in (0,1,part//2,part,part*126):
                    qty = part + remainder
                    if qty > 10**28 or (qty*price+d-1)//d > 10**27:
                        continue
                    for execution in sorted({price, max(1,price-1), max(1,price//2)}):
                        cost = part*execution//d
                        if cost == 0:
                            continue
                        def hold(x):
                            v = (x*price+d-1)//d
                            return v + (v+999)//1000
                        m,t = cost//2000,cost//1000
                        rows.append([asset,qty,price,part,execution,hold(qty),hold(remainder),
                                     cost,m,t,(m+t)//2,(m+t+1)//2])
    require(any(row[1]*row[2] >= 2**128 for row in rows), 'wide domain missing')
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp)
        p = path / 'main.rs'
        p.write_text(f'''const ASSETS:usize={len(scales)+1};
const DECIMALS:[u8;ASSETS]=[6,8,18,8,9];
const PRICE:u128={value('state.rs','PRICE')};
const BUY:u8={value('spot.rs','BUY')};
const SELL:u8={value('spot.rs','SELL')};
#[path={json.dumps(str(SRC / 'spot/units.rs'))}] mod units;
''' + (HERE/'slices.rs').read_text())
        subprocess.run(['rustc','--edition=2024','-C','overflow-checks=yes','-A','dead_code',p],
                       cwd=path,check=True)
        subprocess.run([path/'main'], input=''.join(' '.join(map(str,row))+'\n' for row in rows),
                       text=True,check=True)
    return len(rows)


if __name__ == '__main__':
    require('const DECIMALS: [u8; ASSETS] = [6, 8, 18, 8, 9];' in (SRC/'state.rs').read_text(),
            'Review scales and native constants')
    scales = [value('state.rs','PRICE')*10**(places-6) for places in (8,18,8,9)]
    checks = [buy(d) for d in sorted(set(scales))] + [conservation(False),conservation(True),budget()]
    require(len(set(checks)) == 6, 'duplicate solver input')
    print(f'{len(checks)} hold and closure proofs, {len(checks)} witnesses, {len(checks)} faults, '
          f'{exercise(scales)} native slice comparisons')

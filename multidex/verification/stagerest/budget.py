"""Integer bounds for mixed FOK and limit reservations, using the installed constants."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'staging'))
from holds import require, solve, value


def check():
    n = value('spot.rs','ORDERS')
    require(n == value('history.rs','ORDER_CANCELS'), 'slot limits differ')
    tail = value('history.rs','RECOVERY_RESERVE')
    pages = value('history.rs','SCAN_PAGES')
    other = (value('state.rs','ASSETS') + value('state.rs','MOVES') +
             value('state.rs','MAX_PENDING') * (1 + pages) + value('state.rs','SEATS'))
    pre = f"""
    (declare-const live Int) (declare-const fok Int) (declare-const waiting Int)
    (declare-const release Int) (declare-const rest Int) (declare-const extra Int)
    (assert (and (>= live 0) (>= fok 0) (>= waiting 0) (>= release 0)
                 (>= rest 0) (<= rest release) (<= release waiting)
                 (<= (+ live fok waiting) {n}) (<= 0 extra) (<= extra {other})))
    (define-fun protected () Int (+ extra {n} waiting))
    (define-fun used () Int (+ extra live fok (* 2 (- waiting release)) release rest))
    """
    checks = {'mixed':solve('mixed closures',pre,
        f'(and (<= used protected) (<= protected {tail}))',
        f'(and (= waiting {n}) (= release waiting) (= rest waiting) (= used 925))',
        f'(> used (+ extra {n}))')}
    # Subtracting the waiting count from the gate would let another operation
    # consume a promised record. Check each cost separately, including retry.
    for name,cost in [('prepare',4+pages), ('dispatch',2+pages), ('retry',2), ('surplus',1)]:
        check_pre = pre + f"""
        (declare-const remaining Int)
        (assert (and (>= remaining 1) (<= remaining {tail})))
        (define-fun accepts () Bool (>= remaining (+ protected {cost})))
        (define-fun unsafe () Bool (< (- remaining {cost}) used))
        """
        checks[name] = solve(name,check_pre,'(=> accepts (not unsafe))',
            f'(and accepts (= waiting 126) (= live 2) (= used 923) (= remaining {923+cost}))',
            f'(and (>= remaining (+ extra {n} {cost})) unsafe (= remaining (+ protected {cost} (- 1))))')
    return dict(obligations=checks, witnesses=len(checks), controls=len(checks),
                fullBook=other+2*n, other=other, tail=tail)


if __name__ == '__main__':
    print(json.dumps(check(), sort_keys=True))

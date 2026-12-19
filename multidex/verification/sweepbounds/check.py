#!/usr/bin/env python3
"""Offline T-03 integer obligations and extracted matcher checks. See README for scope."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE.parent / 'staging'))
from holds import SRC, buy, conservation, require, solve, value
from native import exercise

REVISION = '087d668bfece20ccdc0646e284c55848b8d407ec'
SOURCE = ('state.rs', 'spot.rs', 'spot/units.rs', 'spot/query/rollover.rs',
          'spot/query/maker.rs', 'spot/query/stages.rs', 'spot/route.rs',
          'spot/route/direct.rs', 'spot/route/partial.rs', 'venue/staging.rs',
          'venue/mod.rs', 'venue/reducer.rs', 'venue/release.rs', 'venue/timer.rs', 'venue/stall.rs')
FIXTURES = ('test_walk_scan_budget', 'test_sweep_expired_order', 'test_self_trade_prevention',
            'test_unfunded_maker_notice', 'test_zombie_free')


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def upstream(path):
    def git(*args):
        return subprocess.check_output(['git', '-C', path, *args])
    require(git('rev-parse', 'HEAD').decode().strip() == REVISION, 'wrong reference revision')
    budgets = {}
    files = {'main.mo': ['DEFERRED_EXPIRY_NS', 'MAX_EXPIRY_RELEASES_PER_PASS',
                         'EXPIRY_PASS_FILL_BUDGET', 'MAX_RELEASES_PER_PASS',
                         'RELEASE_PASS_FILL_BUDGET', 'SWEEP_SCAN_MAX_PER_SIDE', 'WALK_SCAN_MAX'],
             'lib/MatchingEngine.mo': ['MAX_MATCH_ITERATIONS_PER_CALL']}
    for file, names in files.items():
        text = git('show', REVISION + ':src/backend/' + file).decode()
        for name in names:
            n, = re.findall(r'\blet ' + name + r' : (?:Nat|Int) = ([\d_]+);', text)
            budgets[name] = int(n)
    tests = {name: sha256(git('show', REVISION + ':tests/' + name + '.sh')).hexdigest()
             for name in FIXTURES}
    return dict(revision=REVISION, budgets=budgets, fixtures=tests)


def obligations(cap):
    result = {}

    def prove(name, fields, body, claim, witness, fault):
        variables = ''.join(f'(declare-const {x} Int)\n' for x in fields.split())
        result[name] = solve(name, variables + body, claim, witness, fault)

    # Count by physical prefix (n), live orders (r), fills (f) and pending
    # intents (p). Dead tickets occupy physical slots until the next packing.
    state = f'''
        (define-fun cap () Int {cap})
        (assert (and (<= 0 r) (<= 0 f) (<= (+ r f) n) (<= n cap)
                     (<= 0 p) (<= (+ r p) cap)))
    '''
    prove('releaseSlot', 'n r f p', state + '''
        (assert (>= p 1))
        (define-fun base () Int (ite (= n cap) r n))
        (define-fun prior () Int (ite (= n cap) 0 f))
        ''',
        '(and (< base cap) (<= (+ prior r) base) (<= (+ r 1 (- p 1)) cap))',
        '(and (= n cap) (= r (- cap 1)) (= p 1) (= f 1))',
        # Skip packing the terminal rows before releasing onto a full prefix.
        '(> (+ n 1) cap)')

    prove('walk', 'n r f p candidates skipped slices dust tail', state + '''
        (assert (and (< n cap) (<= 0 skipped) (<= 0 slices) (<= 0 dust 1)
                     (<= 0 tail) (<= candidates r)
                     (= candidates (+ skipped slices dust tail))))
        (define-fun visits () Int (+ skipped slices dust))
        ''',
        '(and (< visits cap) (<= (+ f slices) n) (<= (+ n visits) (* 2 (- cap 1))))',
        '(and (= n (- cap 1)) (= skipped (- n 1)) (= slices 1))',
        # Restart at the skipped prefix on the next maker.
        '(and (> slices 0) (>= (+ visits skipped) cap))')

    prove('spotFill', 'n r f p x y', state + '''
        (assert (and (>= r 2) (> x 0) (> y 0)))
        (define-fun take () Int (ite (< x y) x y))
        (define-fun live ((z Int)) Int (- r (ite (= x z) 1 0) (ite (= y z) 1 0)))
        ''',
        '(and (<= 1 take x) (<= take y) (<= 0 (live take)) (<= (+ 1 f (live take)) n))',
        '(and (= n cap) (= r 2) (= f (- n 2)) (= x 1) (= y 2))',
        # One atom short can leave both parties live while adding a fill.
        '(and (> take 1) (> (+ 1 f (live (- take 1))) n))')

    # A route can finish a taker with unspent input. Per leg, at most
    # the final maker may stay live. Different legs use disjoint markets.
    prove('terminalLegs', 'n r f p legs sales buys a b', state + '''
        (assert (and (<= 1 legs 2) (<= (+ n legs) cap)
                     (<= 0 a 1) (<= 0 b 1) (<= a sales) (<= b buys)
                     (=> (= legs 1) (= buys 0)) (<= (+ sales buys) r)))
        (define-fun fills () Int (+ f sales buys))
        (define-fun live () Int (+ (- r sales buys) a b))
        ''',
        '(and (<= 0 live r) (<= fills (- cap legs)) (<= (+ live fills) (+ n legs)))',
        '(and (= legs 2) (= a 1) (= b 1) (= sales (- cap 3)) (= buys 1))',
        # Leave one additional maker partially open on a leg.
        '(and (= a 1) (>= sales 2) (> (+ live 1 fills) (+ n legs)))')

    prove('packStable', 'n r f p i j before between after', state + '''
        (assert (and (<= 0 i) (< i j) (< j n)
                     (<= 0 before i) (<= 0 between (- j i 1)) (<= 0 after (- n j 1))
                     (= r (+ 2 before between after))))
        (define-fun first () Int before)
        (define-fun second () Int (+ first 1 between))
        ''',
        '(and (<= 0 first i) (< first second) (<= second j) (< second r))',
        '(and (= n cap) (= i 1) (= j (- n 1)) (= first 0) (= second 1))',
        # A stale slot of the first ticket can now identify the second.
        '(and (= i second) (not (= i first)))')

    prove('remainder', 'amount planned kind crossed dust', '''
        (assert (and (> amount 0) (<= 0 planned amount) (<= 0 kind 3)
                     (<= 0 crossed 1) (<= 0 dust 1) (=> (= kind 3) (= planned 0))))
        (define-fun left () Int (- amount planned))
        (define-fun kill () Bool (or (and (= kind 3) (= crossed 1))
                                     (and (= kind 2) (> left 0))))
        (define-fun filled () Int (ite kill 0 planned))
        (define-fun close () Bool (or (= kind 1) (= dust 1)))
        (define-fun live () Int (ite (or kill close) 0 left))
        (define-fun returned () Int (ite kill amount (ite close left 0)))
        ''',
        '''(and (= amount (+ filled live returned))
            (=> (> live 0) (and (or (= kind 0) (= kind 3)) (= dust 0)))
            (=> (and (= kind 2) (< planned amount)) (= returned amount)))''',
        '(and (= kind 0) (= amount 3) (= planned 2) (= live 1))',
        # A short FOK must unwind its tentative fills as well as the tail.
        '(and (= kind 2) kill (< 0 planned) (< (+ filled live left) amount))')

    prove('fundedTail', 'free original other locked spent keep', '''
        (assert (and (<= 0 free) (<= 0 other) (<= 0 locked) (<= 0 spent) (<= 0 keep)
                     (<= (+ spent keep) original)))
        (define-fun old () Int (+ other original))
        (define-fun moved () Int (- original keep))
        (define-fun held () Int (- old moved))
        (define-fun available () Int (+ free (- moved spent)))
        (define-fun total () Int (+ old free locked))
        ''',
        '''(and (= held (+ other keep)) (>= available free)
                (= total (+ available held spent locked))
                (= total (+ available keep other spent locked)))''',
        '''(and (= free 47798000) (= original 202202000) (= spent 100100000)
                (= keep 101101000) (= available 48799000) (= (+ available keep) 149900000))''',
        # Cancelling from the immutable stage reserve overpays the customer.
        '(and (> keep 0) (> spent 0) (> (+ available original other spent locked) total))')

    prove('clockOrder', 'older newer dispatch applied now oldEnd newEnd', '''
        (assert (and (< 0 older) (<= older newer now) (< now oldEnd)
                     (> newEnd newer) (<= dispatch applied now) (> dispatch 0)))
        (define-fun ready ((created Int) (end Int)) Bool
            (and (< created dispatch) (< now end)))
        ''',
        '''(and (=> (ready newer newEnd) (ready older oldEnd))
                (=> (or (= now newEnd) (= dispatch newer)) (not (ready newer newEnd))))''',
        '(and (= older newer) (= dispatch (+ newer 1)) (ready newer newEnd))',
        # Relax strict expiry on a candidate first processed at its deadline.
        '(and (= now newEnd) (< newer dispatch) (not (ready newer newEnd)))')

    prove('batchRank', 'n r f p released expired refunds', state + '''
        (assert (and (<= 0 released 1) (<= 0 expired) (<= 0 refunds)
                     (<= 1 (+ expired refunds released) p) (=> (> refunds 0) (= released 0))))
        (define-fun pending () Int (- p expired refunds released))
        ''',
        '(and (<= 0 pending) (< pending p) (<= (+ r released pending) cap))',
        '(and (= p cap) (= released 1) (= pending (- cap 1)))',
        # Failing to remove a released row fails both progress and occupancy.
        '(and (= released 1) (= (+ pending 1) p) (> (+ r released pending 1) cap))')

    # Across a fixed cohort, count all of its new fills in cumulative,
    # including executions already packed away. A last partial maker and
    # a resting taker cannot coexist for the min-quantity spot rule.
    prove('cohortFills', 'n r f p cumulative slices partial rests', state + '''
        (assert (and (>= p 1) (<= 0 cumulative) (<= (+ cumulative p r) cap)
                     (<= 0 slices r) (<= 0 partial slices) (<= 0 rests)
                     (<= (+ partial rests) 1)))
        (define-fun live () Int (+ (- r slices) partial rests))
        (define-fun total () Int (+ cumulative slices))
        ''',
        '(and (< total cap) (<= (+ total live (- p 1)) cap))',
        '(and (= p 1) (= r 1) (= cumulative (- cap 2)) (= slices 1) (= rests 1))',
        # Also keep a partially consumed maker when the taker rests.
        '(and (> slices 0) (= rests 1) (> (+ total live 1 (- p 1)) cap))')

    # The funded-tail implication uses these price/fee lemmas as hypotheses.
    require('const DECIMALS: [u8; ASSETS] = [6, 8, 18, 8, 9];' in (SRC/'state.rs').read_text(),
            'review decimals')
    for places in (8, 9, 18):
        result[f'buy{places}'] = buy(value('state.rs', 'PRICE') * 10**(places-6))
    result['makerBuys'] = conservation(True)
    result['takerBuys'] = conservation(False)
    require(len(set(result.values())) == len(result), 'duplicate solver input')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='compare with the reviewed summary')
    mode.add_argument('--write', action='store_true', help='refresh the summary after review')
    parser.add_argument('--upstream', type=Path, default=Path('/tmp/public-multidex'))
    args = parser.parse_args()
    cap = value('spot.rs', 'ORDERS')
    require(cap == 128, 'review the bounds and the native scenarios for the new capacity')
    inputs = [SRC / name for name in SOURCE] + [HERE / name for name in
             ('check.py', 'native.py', 'probe.rs')] + [HERE.parent / 'staging/holds.py']
    checks = obligations(cap)
    report = dict(scope='T-03 funded spot, local arithmetic and extracted matcher',
                  inputs={str(p.relative_to(ROOT)): digest(p) for p in inputs},
                  reference=upstream(args.upstream), slots=cap, obligations=checks,
                  witnesses=len(checks), controls=len(checks), native=exercise())
    target = HERE / 'summary.json'
    if args.check:
        require(report == json.loads(target.read_text()), 'sweep evidence or reviewed inputs changed')
    elif args.write:
        target.write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')
    print(json.dumps({**report, 'obligations':len(checks), 'inputs':len(inputs),
                      'reference':REVISION}, sort_keys=True))


if __name__ == '__main__':
    main()

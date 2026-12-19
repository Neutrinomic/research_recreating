#!/usr/bin/env python3
"""Offline T-03 maker-protection oracle from committed Motoko blobs."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
REVISION = '087d668bfece20ccdc0646e284c55848b8d407ec'
MOPS = Path.home()/'.cache/mops'
MOC = Path(os.environ.get('MOC', MOPS/'moc/1.9.0/moc'))
CORE = Path(os.environ.get('MOTOKO_CORE', MOPS/'packages/core@2.5.0/src'))
MODULES = ['Accounts', 'AMM', 'Fixed', 'MatchingEngine', 'OrderBook', 'SafeMath', 'Types']
E8, T, WIDE = 10**8, 100*10**9, 2**128 - 1
MARKETS = {'ckBTC': 8, 'ckETH': 18, 'ICP': 8, 'ckSOL': 9}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def run(*cmd, cwd=None, data=None):
    call = subprocess.run(cmd, cwd=cwd, input=data, capture_output=True, timeout=90)
    require(call.returncode == 0, call.stderr.decode(errors='replace'))
    return call.stdout


def ceil(n, d):
    return (n+d-1)//d


def examples():
    # The small-domain marks and prices have scale 100. Keep their atom
    # counts unchanged and rescale prices to exercise the exact source units.
    small = E8//100
    for name, mark, price, qty, bids, asks in [
        ('size-equal',100,100,20,[],[50,50]),
        ('size-below',100,100,19,[],[50,50]),
        ('low-edge',100,98,21,[],[50,50]),
        ('high-edge',100,102,20,[],[50,50]),
        ('low-outside',100,97,21,[],[50,50]),
        ('high-outside',100,103,20,[],[50,50]),
        ('sum-asks',101,101,20,[],[50,50]),
        ('odd-proximity',101,104,21,[],[50,50]),
        ('separate-bids',100,100,20,[(1,49),(1,49)],[50,49]),
    ]:
        yield (name, mark*small, price*small, qty, [(q,p*small) for q,p in bids], asks, 4)
    for name, mark in [('absent-pool',None),('zero-mark',0)]:
        yield (name, mark, E8, 50*E8, [(250*E8,E8)], [], 4)
    yield ('empty', E8, E8, 50*E8, [], [], 4)
    yield ('wrong-level', E8, E8, 50*E8, [], [250*E8], 3)
    for delta in [-1,0,1]:
        yield ('atom-size'+str(delta), E8, E8, 50*E8+delta, [(100*E8,E8)], [150*E8], 4)
    for mark in [E8, E8+49]:
        for side in (-1,1):
            for delta in (0,1):
                price = mark + side*(mark//50+delta)
                yield (f'tick-{mark}-{price}', mark, price, 60*E8, [], [250*E8], 4)
    # Deliberately put the denominator one atom above a multiple of five.
    yield ('bid-rounding', E8, E8, 50*E8+51, [(125*E8+2,E8+1)]*2, [], 4)
    yield ('ask-rounding', E8+1, E8, 502*E8//10+50, [], [1255*E8//10]*2, 4)
    yield ('native-denies', E8, E8, 50*E8+1, [(250*E8+4,E8)], [], 4)
    yield ('native-admits', E8, E8, 50*E8, [], [250*E8+1], 4)


def proposed(mark, price, qty, bids, asks, decimals, quote_decimals):
    # Compare identical physical quantities. The guard can keep E8 even
    # when customer balances, fees and settlement are in quote atoms (E6).
    units = 10**decimals
    base = units//E8
    scale = units*(10**(8-quote_decimals))
    buys = sum(ceil(q*base*p,scale) for q,p in bids)
    sells = sum(asks)*base*(mark or 0)//scale
    new = qty*base*price//scale
    total = buys+sells
    good = bool(mark and total and total <= WIDE and new >= ceil(total,5) and abs(price-mark) <= mark//50)
    return dict(bid=buys, ask=sells, new=new, qualifies=good)


def obligations():
    # Linear integer checks. The basis-point ceiling <= 200 is equivalent
    # to numerator <= 200*mark for positive mark. No product of variables
    # and no bounded sample of possible quantities is needed for these steps.
    amount = 10**28
    new_max = 100*(amount+1)-1
    constraints = f"""
(declare-const n Int)
(declare-const r Int)
(declare-const m Int)
(declare-const d Int)
(assert (and (<= 0 n {new_max}) (< 0 r) (< 0 m) (<= 0 d)))
"""
    results = {}
    def check(name, claim, witness, fault):
        body = '(set-logic QF_LIA)\n(set-option :timeout 5000)\n'+constraints
        for condition in [f'(not {claim})',f'(and {claim} {witness})',f'(and {claim} {fault})']:
            body += f'\n(push) (assert {condition}) (check-sat) (pop)'
        flags = run('z3','-in',data=body.encode()).decode().split()
        require(flags == ['unsat','sat','sat'],name+' '+str(flags))
        results[name] = digest(body.encode())
    check('notional',
          '(= (>= (* 10000 n) (* 2000 r)) (>= n (div (+ r 4) 5)))',
          '(and (= n 1) (= r 5))',
          '(and (< (* 5 n) r) (>= n (div r 5)))')
    check('proximity',
          '(= (<= (* 10000 d) (* 200 m)) (<= d (div m 50)))',
          '(and (= m 100) (= d 2))',
          '(and (> (* 50 d) m) (<= d (div (+ m 49) 50)))')
    check('admittedE8',
          f'(=> (<= (div r 100) {amount}) (< r {new_max+1}))',
          f'(= r {new_max})',
          f'(and (<= (div r 100) {amount}) (> r {100*amount}))')
    check('exposureOverflow',
          f'(=> (> r {WIDE}) (> r (* 5 n)))',
          f'(and (= r {WIDE+1}) (= n {new_max}))',
          f'(and (> r {WIDE}) (<= (mod r {WIDE+1}) (* 5 n)) (> (mod r {WIDE+1}) 0))')
    check('boundedSums',
          f'(=> (<= r {128*(new_max+1)}) (and (<= r {WIDE}) (<= (* 5 n) {WIDE})))',
          f'(= r {128*(new_max+1)})',
          f'(and (<= r {128*amount}) (> r {2**64-1}))')
    # One ask at a small resting price passes quote admission. Its value
    # at a later large mark exceeds u128 even after full-width division.
    max_mark = (2**64-1)*E8
    exposure = amount*max_mark//E8
    require(0 < amount//(100*E8) <= amount and exposure > WIDE, 'unreachable overflow fixture')
    return dict(solver=run('z3','--version').decode().strip(), checks=results,
                largestNewE8=new_max, askExposureE8=exposure)


def original(mark, price, qty, bids, asks, level):
    bid = sum(ceil(q*p,E8) for q,p in bids)
    ask = sum(asks)*(mark or 0)//E8
    new = qty*price//E8
    good = bool(mark and bid+ask and 10_000*new >= 2000*(bid+ask) and ceil(abs(price-mark)*10_000,mark) <= 200)
    return [bid,sum(asks),ask,new,int(good),int(good and level == 4),int(good and level == 4)]


def lookups():
    late = T + 60*10**9
    # Market X stamp, market Y stamp, wallet stamp, fresh X, fresh Y, stale.
    return {
        'after-dispatch':[T,0,T,1,0,1],
        'equal-dispatch':[T,0,T,0,0,1],
        'before-dispatch':[T,0,T,0,0,1],
        'loss-of-level':[T,0,T,0,0,0],
        'dust-does-not-renew':[T,0,T,1,0,1],
        'exact-ttl':[T,0,T,1,0,1],
        'past-ttl':[T,0,T,0,0,0],
        'older-landing':[late+1,0,late+1,1,0,1],
        'equal-landing':[0,0,0,0,0,0],
        'two-markets':[late+2,late+3,late+3,0,1,1],
        'other-market-newer':[0,late+3,late+3,0,1,1],
        'kill-older-market':[late+5,0,0,1,0,0],
        'cancel-older-same-market':[0,0,0,0,0,0],
        'no-revival':[late+9,0,0,1,0,0],
        'pool-clear':[late+9,0,0,1,0,0],
        'same-time-landing':[0,0,0,0,0,0],
    }


# Name, buyer, first seller, market of stamp, timeout, dispatch offset,
# age in ns, first seller expired, expected maker index, self-cancel count.
TTL = 30*10**9
WALKS = [
    ('fresh-before','b','a','x',False,-1,TTL,False,2,0),
    ('fresh-equal','b','a','x',False,0,TTL,False,1,0),
    ('fresh-other','b','a','y',False,-1,TTL,False,1,0),
    ('fresh-expired','b','a','x',False,-1,TTL+1,False,1,0),
    ('timeout-other','b','a','y',True,-1,TTL,False,2,0),
    ('timeout-expired','b','a','x',True,-1,TTL+1,False,1,0),
    ('timeout-amm','b','ammPrincipal()','x',True,-1,TTL,False,2,0),
    ('fresh-amm','b','ammPrincipal()','x',False,-1,TTL,False,1,0),
    ('pool-not-shielded','b','p1','x',True,-1,TTL,False,1,0),
    ('wallet-vs-pool','a','p1','x',True,-1,TTL,False,2,1),
    ('sibling-pools','p2','p1','x',True,-1,TTL,False,2,1),
    ('shield-before-self','p1','a','x',True,-1,TTL,False,2,0),
    ('expiry-before-self','a','p1','x',True,-1,TTL,True,2,0),
    ('same-raw','a','a','x',False,0,TTL,False,2,1),
]


def replay(src, work):
    version = run(MOC,'--version').decode().strip()
    require(version.startswith('Motoko compiler 1.9.0 '), 'expected pinned moc 1.9.0')
    blobs = {}
    def blob(name):
        data = run('git','--no-replace-objects','show',REVISION+':src/backend/'+name,cwd=src)
        blobs[name] = digest(data)
        return data
    for name in MODULES:
        (work/(name+'.mo')).write_bytes(blob('lib/'+name+'.mo'))
    actor = blob('main.mo').decode().splitlines(keepends=True)
    def code(start,end):
        return ''.join(actor[start-1:end])
    # The only rewrite within the actor fragments is removing the actor-only
    # transient qualifier on constants. The order book and engine are intact.
    parts = dict(
        actor=''.join(code(a,b) for a,b in [
            (1150,1150),(1192,1193),(1217,1218),(1231,1231),(1237,1238),
            (5856,5856),(5858,5858),(6055,6055),(1290,1302),(11435,11440),
            (7360,7364),(7375,7386),(1511,1548),(1562,1571),(1578,1580),
        ]).replace('transient ', ''),
        arm=code(14004,14007),fresh=code(4221,4221),stale=code(4327,4329),
    )
    require('isRepricingIntent(caller' in parts['arm'] and 'isMMShieldedStale' in parts['stale'],
            'actor selection changed')
    qs = list(examples())
    parts['probes'] = '\n'.join(f'probe("{name}",{"null" if mark is None else "?"+str(mark)},'
        f'{bids},{asks},{price},{qty},{lvl});' for name,mark,price,qty,bids,asks,lvl in qs)
    parts['walks'] = '\n'.join(f'walk("{name}",{buyer},{seller},{market},{str(slow).lower()},'
        f'{T+offset},{T+age},{str(exp).lower()});'
        for name,buyer,seller,market,slow,offset,age,exp,_,_ in WALKS)
    program = (HERE/'fixture.mo.in').read_text()
    for part, fragment in parts.items():
        key = '// @'+part
        require(program.count(key)==1, key)
        program = program.replace(key,fragment)
    (work/'Replay.mo').write_text(program)
    output = run(MOC,'--package','core',CORE,'--implicit-package=core','-r','Replay.mo',cwd=work)
    seen = {}
    for line in output.decode().splitlines():
        tag, name, *numbers = line.split()
        require((tag,name) not in seen, 'duplicate output '+name)
        seen[tag,name] = [int(n) for n in numbers]
    arithmetic, changed = {}, []
    for name,mark,price,qty,bids,asks,lvl in qs:
        row = seen.pop(('Q',name))
        require(original(mark,price,qty,bids,asks,lvl) == row, f'{name} arithmetic {row}')
        native = proposed(mark,price,qty,bids,asks,8,6)
        for d in MARKETS.values():
            require(native == proposed(mark,price,qty,bids,asks,d,6),'asset scaling '+name)
            guard = proposed(mark,price,qty,bids,asks,d,8)
            require(guard == dict(bid=row[0],ask=row[2],new=row[3],qualifies=bool(row[4])),
                    'E8 guard mismatch '+name)
        if native['qualifies'] != bool(row[4]):
            changed.append(name)
        arithmetic[name] = dict(source=dict(bid=row[0],ask=row[2],new=row[3],
            qualifies=bool(row[4]),stamped=bool(row[5])), quoteAtoms=native)
    require(changed == ['size-equal','low-edge','high-edge','native-denies','native-admits'],
            'precision boundaries changed')
    states = lookups()
    for name,expected in states.items():
        require(seen.pop(('S',name)) == expected, 'stamp state '+name)
    matches = {}
    for name,buyer,_,_,_,_,_,_,selected,cancels in WALKS:
        gross = E8 if selected == 1 else E8+10**6
        buy_fee = gross*(100 if buyer == 'b' else 60)//100_000
        sell_fee = 0 if selected == 1 else gross*50//100_000
        observed = seen.pop(('M',name))
        require(observed == [selected,cancels,gross+buy_fee,gross-sell_fee,buy_fee+sell_fee],
                f'{name} match {observed}')
        matches[name] = dict(offer=selected,selfCloses=cancels,spent=observed[2],credit=observed[3],fees=observed[4])
    require(not seen, 'unexpected additional rows')
    controls = {}
    # Alter only disposable copies. A compiler failure never counts. Demand
    # a counterexample in the expected numeric row from each modified run.
    for label, file, before, after, row in [
        ('bid-floor','OrderBook.mo','let v : Int = Fixed.mul(remaining(o), o.price, true)',
         'let v : Int = Fixed.mul(remaining(o), o.price, false)','Q separate-bids'),
        ('strict-size','Replay.mo','10_000 < restingNotional','10_000 <= restingNotional','Q size-equal'),
        ('equal-dispatch','Replay.mo','stamp > refNs and','stamp >= refNs and','M fresh-equal'),
        ('early-expiry','Replay.mo','now - stamp <= MM_STAMP_TTL_NS',
         'now - stamp < MM_STAMP_TTL_NS','S exact-ttl'),
        ('late-clear','Replay.mo','stamp <= ts','stamp < ts','S same-time-landing'),
    ]:
        path = work/file
        clean = path.read_text()
        require(clean.count(before) == (2 if label == 'early-expiry' else 1), 'mutation site '+label)
        try:
            path.write_text(clean.replace(before,after))
            changed_output = run(MOC,'--package','core',CORE,'--implicit-package=core','-r','Replay.mo',cwd=work)
        finally:
            path.write_text(clean)
        def find(data):
            rows = [s for s in data.decode().splitlines() if s.startswith(row+' ')]
            require(len(rows) == 1, 'missing mutation witness '+row)
            return list(map(int,rows[0].split()[2:]))
        expected, bad = find(output), find(changed_output)
        require(expected != bad,'undetected '+label)
        controls[label] = dict(row=row, expected=expected, observed=bad)
    core = {str(p.relative_to(CORE)):digest(p.read_bytes()) for p in sorted(CORE.rglob('*.mo'))}
    require(len(core)>30,'incomplete core package')
    return dict(reference=REVISION,compiler=version,coreDigest=digest(json.dumps(core,sort_keys=True).encode()),
                blobs=blobs,program=digest(program.encode()),output=digest(output),
                inputs={p.name:digest(p.read_bytes()) for p in [HERE/'fixture.mo.in',Path(__file__)]},
                markets=MARKETS, arithmeticCases=len(qs),stampCases=len(states),matchingCases=len(matches),
                guardComparisons=len(qs)*len(MARKETS), changed=changed,arithmetic=arithmetic,
                states=states,matches=matches,controls=controls,bounds=obligations())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream',type=Path,default=Path('/tmp/public-multidex'))
    parser.add_argument('--check',action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as path:
        result = replay(args.upstream,Path(path))
    if args.check:
        require(result == json.loads((HERE/'replay.json').read_text()), 'replay changed')
    print(json.dumps(result, indent=2))

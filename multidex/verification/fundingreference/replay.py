#!/usr/bin/env python3
"""Replay F-03 and F-04 in a local interpreter against exact Motoko source slices."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
REVISION = '087d668bfece20ccdc0646e284c55848b8d407ec'
MOPS = Path(os.environ.get('XDG_CACHE_HOME', Path.home()/'.cache'))/'mops'
MOC = Path(os.environ.get('MOC', MOPS/'moc/1.9.0/moc'))
CORE = Path(os.environ.get('MOTOKO_CORE', MOPS/'packages/core@2.5.0/src'))
UNIT = 10**8
MODULES = ('AMM','Accounts','Fixed','SafeMath','Types')
COLUMNS = 'balance held available admitted credited reserved charged registered confirmed claimed pending'.split()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def run(*cmd, cwd=None):
    call = subprocess.run(cmd, cwd=cwd, capture_output=True, timeout=60)
    require(call.returncode == 0, call.stderr.decode(errors='replace'))
    return call.stdout


def scenarios():
    """Input expressions and expected observations in whole E8 units unless noted."""
    cases, calls, expected = [], [], {}

    def begin(label, token='ICPUSD', production=False):
        nonlocal group
        group = label
        calls.append(f'suite("{label}", "{token}", {str(production).lower()});')
        cases.append(f'if (groupName == "{label}") {{')

    def check(name, expr, verdict, admitted, reserved, charged, journal=(), bridge=(0,0,0),
              held=0, seed=0, atoms=False):
        full = group+'.'+name
        require(full not in expected, 'duplicate case '+full)
        cases.append(f'  show("{name}", {expr});')
        scale = 1 if atoms else UNIT
        deltas = [n*scale for n in journal]
        balance = seed*scale + sum(deltas)
        high = sum(max(0,d) for d in deltas)
        row = [balance, held*scale, balance-held*scale, admitted*scale, high, reserved*scale,
               charged*scale, int(bool(high)), *(n*scale for n in bridge)]
        expected[full] = dict(result=verdict, **dict(zip(COLUMNS,row,strict=True)),
                              journal=([seed*scale] if seed else [])+deltas, events=deltas)

    group = ''
    begin('overlap')
    check('reserve7','playDepositReserve(a, token, 7*unit, 7*unit)','ok',7,7,7)
    check('reserve7Again','playDepositReserve(a, token, 7*unit, 7*unit)','ok',7,7,7)
    cases.append('l.confirmed := 7*unit;')
    check('lost','settle(true)','lost',7,0,7,(7,),(7,0,0))
    check('reserve3','playDepositReserve(a, token, 3*unit, 10*unit)','ok',10,3,10,(7,),(7,0,0))
    cases.append('l.confirmed := 10*unit; l.pending := 2*unit;')
    check('reserve2','playDepositReserve(a, token, 2*unit, 12*unit)','ok',12,5,12,(7,),(10,0,2))
    check('retry10','settle(false)','ok',12,2,12,(7,3),(10,10,2))
    for name, expr, verdict in [
        ('again10','creditAndRegister(a, token, 10*unit, 10*unit, ?(2*unit))','ok'),
        ('old7','creditAndRegister(a, token, 7*unit, 7*unit, null)','ok'),
        ('nothing','settle(false)','nothing'),
        ('divergent','creditAndRegister(a, token, 3*unit, 14*unit, ?(2*unit))','diverged'),
        ('overCeiling','creditAndRegister(a, token, unit, 10*unit, ?(RELAY_CEILING+1))','ceiling'),
        ('zero','creditAndRegister(a, token, 0, 10*unit, null)','zero'),
    ]:
        check(name,expr,verdict,12,2,12,(7,3),(10,10,2))
    cases.append('l.confirmed := 12*unit; l.pending := 0;')
    check('finish','settle(false)','ok',12,0,12,(7,3,2),(12,12,0))
    cases.append('};')

    begin('legacy','SOL')
    cases.append('price(unit,0); _testPlayDepositCap := ?(3*unit);')
    check('reserve2','playDepositReserve(a, token, 2*unit, 2*unit)','ok',2,2,2)
    legacy = 'creditAndRegister(a, token, 3*unit, 3*unit, ?(2*unit))'
    check('oneLeft',legacy,'cap',2,2,2)
    cases.append('_testPlayDepositCap := ?(5*unit);')
    check('threeLeft',legacy,'ok',2,2,5,(3,))
    check('replay',legacy,'ok',2,2,5,(3,))
    cases.append('price(19*unit,0);')
    check('pendingConfirmed','creditAndRegister(a, token, 2*unit, 5*unit, ?0)','ok',2,0,5,(3,2))
    cases.append('};')

    # The optional hint is part of the protection. Compare a missing hint
    # with an excessive one under the same 3-unit cap and 2 pending units.
    for label, hint in [('absentHint','null'),('largeHint','?(5*unit)')]:
        begin(label,'SOL')
        cases.append('price(unit,0); _testPlayDepositCap := ?(3*unit);')
        check('reserve2','playDepositReserve(a, token, 2*unit, 2*unit)','ok',2,2,2)
        expr = f'creditAndRegister(a, token, 3*unit, 3*unit, {hint})'
        if label == 'absentHint':
            check('legacy',expr,'ok',2,0,3,(3,))
            check('later','creditAndRegister(a, token, 2*unit, 5*unit, ?0)','cap',2,0,3,(3,))
        else:
            check('legacy',expr,'cap',2,2,2)
        cases.append('};')

    begin('mixed','SOL')
    cases.append('price(unit,0); _testPlayDepositCap := ?(8*unit);')
    check('reserve4','playDepositReserve(a, token, 4*unit, 4*unit)','ok',4,4,4)
    mixed = 'creditAndRegister(a, token, 4*unit, 4*unit, ?(2*unit))'
    cases.append('price(2*unit,300_000_000_001);')
    check('stale',mixed,'mark',4,4,4)
    cases.append('price(2*unit,300_000_000_000); Map.add(pendingPriceJumps, Text.compare, token, true);')
    check('pended',mixed,'mark',4,4,4)
    cases.append('ignore Map.delete(pendingPriceJumps, Text.compare, token);')
    check('exactAge',mixed,'ok',4,2,8,(4,))
    cases.append('price(400*unit,300_000_000_001);')
    check('noReprice','creditAndRegister(a, token, 2*unit, 6*unit, ?0)','ok',4,0,8,(4,2))
    cases.append('};')

    begin('rounding','SOL')
    cases.append('price(unit+1, 0); _testPlayDepositCap := ?1;')
    cases.append('ignore Map.delete(principalEmail, Text.compare, Principal.toText(a));')
    check('unbound','playDepositReserve(a,token,1,1)','binding',0,0,0,atoms=True)
    cases.append('Map.add(principalEmail, Text.compare, Principal.toText(a), "test-user");')
    check('shortOneAtom','creditAndRegister(a,token,1,1,?0)','cap',0,0,0,atoms=True)
    cases.append('_testPlayDepositCap := ?2;')
    check('exact','creditAndRegister(a,token,1,1,?0)','ok',0,0,2,(1,),atoms=True)
    cases.append('};')

    for production in (False,True):
        begin('production' if production else 'play',production=production)
        # A credited play wallet carries its previous nonzero allowance debit.
        # Production starts from an already funded account, outside the Bridge.
        if production:
            cases.append('Accounts.addBalance(accounts,a,token,10*unit);')
        else:
            check('reserve','playDepositReserve(a, token, 10*unit, 10*unit)','ok',10,10,10)
            check('fund','creditAndRegister(a, token, 10*unit, 10*unit, ?0)','ok',10,0,10,(10,))
        cases.append('addReserved(a,token,4*unit);')
        def exit_case(name, amount, verdict, debits=(), held=4):
            check(name,f'withdraw(token,{amount},"dummy")','disabled' if production else verdict,
                  0 if production else 10,0,0 if production else 10,
                  () if production else (10,)+debits,held=held,seed=10 if production else 0)
        for name, amount, verdict in [('zero','0','zero'),('full','10*unit','held'),
                                       ('oneOver','6*unit+1','held'),('free','6*unit','ok')]:
            exit_case(name,amount,verdict,(-6,) if name=='free' else ())
        exit_case('repeat','6*unit','held',(-6,))
        cases.append('assert subReserved(a,token,4*unit);')
        exit_case('unlocked','4*unit','ok',(-6,-4),held=0)
        cases.append('};')
    return '\n'.join(cases), '\n'.join(calls), expected


def observations(output):
    rows = {}
    for line in output.decode().splitlines():
        fixed, tail = line.split(' J')
        values, records = tail.split(' E')
        label, status, *fields = fixed.split()
        require(label not in rows,'duplicate '+label)
        rows[label] = dict(result=status, **dict(zip(COLUMNS,map(int,fields),strict=True)),
                           journal=list(map(int,values.split())),events=list(map(int,records.split())))
    return rows


def replay(source, work):
    version = run(MOC,'--version').decode().strip()
    require(version.startswith('Motoko compiler 1.9.0 '),'Expected moc 1.9.0')
    blobs, slices = {}, {}
    def blob(name):
        data = run('git','--no-replace-objects','show',REVISION+':src/'+name,cwd=source)
        blobs[name] = digest(data)
        return data

    for name in MODULES:
        (work/(name+'.mo')).write_bytes(blob('backend/lib/'+name+'.mo'))
    actor, bridge, wallet = 'backend/main.mo', 'bridge/main.mo', 'backend/mixins/UserAccount.mo'
    texts = {name:blob(name).decode().splitlines(keepends=True) for name in [actor,bridge,wallet]}

    def select(part, name, *ranges):
        slices[part] = dict(file=name, lines=[list(bounds) for bounds in ranges])
        return ''.join(''.join(texts[name][a-1:b]) for a,b in ranges)

    parts = dict(
        actor=select('actor', actor, (190,190),(289,289),(1037,1037),(1068,1068),
                     (1607,1646),(8165,8165),(8188,8189),(8354,8364),(8375,8420),(8445,8458)),
        reserve=select('reserve', actor, (8717,8722),(8725,8759)),
        credit=select('credit', actor, (8198,8198),(8202,8206),(8208,8320),(8323,8323),(8325,8326)),
        withdraw=select('withdraw', wallet, (235,235),(248,262),(264,265)),
        claim=select('claim', bridge, (403,404),(418,418)),
        ack=select('ack', bridge, (420,423)),
    )
    parts['actor'] = parts['actor'].replace('transient ', '')
    for name in ['reserve','credit','withdraw']:
        require(parts[name].count('public shared (msg) ')==1 and parts[name].count(': async ')==1,name)
        parts[name] = parts[name].replace('public shared (msg) ', '').replace(': async ', ': ')
    require(parts['claim'].count('await dex.creditAndRegister(')==1,'Bridge call changed')
    parts['claim'] = parts['claim'].replace('await dex.creditAndRegister(', 'creditAndRegister(')
    parts['cases'], parts['calls'], expected = scenarios()
    program = (HERE/'fixture.mo.in').read_text()
    for part, fragment in parts.items():
        key = '// @'+part
        require(program.count(key)==1,'missing or repeated '+key)
        program = program.replace(key,fragment)
    require('// @' not in program,'missing source segment')

    def execute(text):
        (work/'Replay.mo').write_text(text)
        return run(MOC,'--package','core',CORE,'--implicit-package=core','-r','Replay.mo',cwd=work)

    output = execute(program)
    rows = observations(output)
    require(rows.keys()==expected.keys(),'missing or extra observations')
    for key, row in rows.items():
        require(row==expected[key],f'{key}: {row} != {expected[key]}')

    controls = {}
    # Run every deliberate error in a fresh interpreter. A crash or a missing
    # row never counts as a counterexample. Check the exact wrong observable.
    for name, old, new, key, field, wrong in [
        ('double-credit','let creditAmt : Nat = seq - prevSeq;', 'let creditAmt : Nat = amount;',
         'overlap.retry10','balance',17*UNIT),
        ('miss-ack','l.claimed += claimable;', 'l.claimed += 0;',
         'overlap.retry10','claimed',0),
        ('duplicate-reserve','if (seq <= Option.get(Map.get(playAdmitSeq',
         'if (seq < Option.get(Map.get(playAdmitSeq','overlap.reserve7Again','charged',14*UNIT),
        ('allow-divergence','if (creditAmt > amount)', 'if (false)',
         'overlap.divergent','balance',14*UNIT),
        ('spend-pending','let fenced : Nat = Nat.min(reserved, Option.get(pendingUnits, 0));',
         'let fenced : Nat = 0;', 'legacy.oneLeft','reserved',0),
        ('lose-pending','setReservedUnits(sk, fenced);','setReservedUnits(sk, 0);',
         'legacy.threeLeft','reserved',0),
        ('price-all','markValueUsdFresh(token, excess, Time.now())',
         'markValueUsdFresh(token, creditAmt, Time.now())','mixed.exactAge','result','cap'),
        ('round-down','Fixed.mul(amount, p.refPrice, true)','Fixed.mul(amount, p.refPrice, false)',
         'rounding.shortOneAtom','result','ok'),
        ('spend-held','let avail = availableBalance(msg.caller, token);',
         'let avail = Accounts.getBalance(accounts, msg.caller, token);','play.full','balance',0),
        ('disable-interlock','if (isProduction) {\n      return #err("Withdrawals are disabled',
         'if (false) {\n      return #err("Withdrawals are disabled','production.free','balance',4*UNIT),
    ]:
        require(program.count(old)==1,'mutation site '+name)
        bad = observations(execute(program.replace(old,new)))
        require(bad.keys()==rows.keys() and bad[key][field]==wrong and wrong!=rows[key][field],
                f'{name} control missed on {key}.{field}: {bad[key]}')
        controls[name] = dict(row=key, field=field, expected=rows[key][field], observed=bad[key][field])

    core = {str(p.relative_to(CORE)):digest(p.read_bytes()) for p in sorted(CORE.rglob('*.mo'))}
    require(len(core)>30,'incomplete core package')
    return dict(reference=REVISION,compiler=version,coreDigest=digest(json.dumps(core,sort_keys=True).encode()),
                blobs=blobs,slices=slices,program=digest(program.encode()),output=digest(output),
                inputs={p.name:digest(p.read_bytes()) for p in [HERE/'fixture.mo.in',Path(__file__)]},
                scenarios=len(parts['calls'].splitlines()),observations=len(rows),rows=rows,controls=controls)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream',type=Path,default=Path('/tmp/public-multidex'))
    parser.add_argument('--check',action='store_true')
    args = parser.parse_args()
    os.environ['GIT_NO_LAZY_FETCH'] = '1'
    with tempfile.TemporaryDirectory() as path:
        result = replay(args.upstream,Path(path))
    if args.check:
        require(result == json.loads((HERE/'replay.json').read_text()),'funding replay changed')
    print(json.dumps(result,indent=2))

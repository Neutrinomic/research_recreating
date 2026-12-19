#!/usr/bin/env python3
"""Replay the original MULTI/DEX vault share decisions and staged LP lifecycle offline."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
from scenarios import COLUMNS, scenarios

HERE = Path(__file__).resolve().parent
REVISION = '087d668bfece20ccdc0646e284c55848b8d407ec'
MOPS = Path(os.environ.get('XDG_CACHE_HOME', Path.home()/'.cache'))/'mops'
MOC = Path(os.environ.get('MOC', MOPS/'moc/1.9.0/moc'))
CORE = Path(os.environ.get('MOTOKO_CORE', MOPS/'packages/core@2.5.0/src'))
MODULES = 'AMM Accounts BorrowEngine Fixed MarginEngine MarginPools SafeMath Types VaultLock VaultMath'.split()
SLICES = {
    'state': [(186,186),(188,188),(289,289),(617,646),(716,716),(794,801),(821,821),
              (1037,1037),(2835,2836),(5839,5839),(5844,5844),(5856,5856),(6039,6039),
              (6107,6109),(6235,6235),(7230,7230),(7263,7265),(7276,7277),(7286,7288),
              (7292,7292),(11554,11554),(19374,19375),(19386,19389),(19394,19441),
              (20379,20380),(20421,20425)],
    'lookup': [(754,764),(1607,1640),(8820,8822),(8877,8892),(8929,8937),(19451,19456)],
    'loans': [(19481,19492),(19516,19595),(19620,19623),(19639,19642),(19693,19738)],
    'value': [(19809,19881),(19896,20001),(20042,20139)],
    'mint': [(18353,18531)],
    'burn': [(21594,21790)],
    'stage': [(21799,22007)],
    'deposit': [(22016,22055)],
    'withdraw': [(22063,22087)],
    'cancel': [(22101,22112)],
    'status': [(22116,22133)],
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def run(*cmd, cwd=None):
    call = subprocess.run(cmd, cwd=cwd, capture_output=True, timeout=60)
    require(call.returncode == 0, call.stderr.decode(errors='replace'))
    return call.stdout


def observations(output):
    rows = {}
    for line in output.decode().splitlines():
        fixed, tail = line.split(' T ')
        label, status, *fields = fixed.split()
        require(label not in rows,'duplicate '+label)
        rows[label] = dict(result=status, **dict(zip(COLUMNS,map(int,fields),strict=True)),
                           outcome=tail)
    return rows


def replay(source, work):
    version = run(MOC,'--version').decode().strip()
    require(version.startswith('Motoko compiler 1.9.0 '),'Expected moc 1.9.0')
    blobs = {}
    def blob(name):
        data = run('git','--no-replace-objects','show',REVISION+':src/backend/'+name,cwd=source)
        blobs[name] = digest(data)
        return data

    for name in MODULES:
        (work/(name+'.mo')).write_bytes(blob('lib/'+name+'.mo'))
    actor = blob('main.mo').decode().splitlines(keepends=True)
    parts = {k: ''.join(''.join(actor[a-1:b]) for a,b in ranges) for k,ranges in SLICES.items()}
    for key in parts:
        parts[key] = parts[key].replace('transient ', '').replace('public type ', 'type ')
    for key in ['deposit','withdraw','cancel','status']:
        qualifier = 'public '+ ('query' if key == 'status' else 'shared') + ' (msg) '
        require(parts[key].count(qualifier)==1 and parts[key].count(': async ')==1,key)
        parts[key] = parts[key].replace(qualifier,'').replace(': async ',': ').replace('ensureInit<system>();','')
    parts['cases'], parts['calls'], expected, mutations = scenarios()
    program = (HERE/'fixture.mo.in').read_text()
    for part, fragment in parts.items():
        key = '// @'+part
        require(program.count(key)==1,'missing or repeated '+key)
        program = program.replace(key,fragment)
    require('// @' not in program,'missing source segment')

    def execute(text):
        (work/'Replay.mo').write_text(text)
        return run(MOC,'--package','core',CORE,'--implicit-package=core','-r','Replay.mo',cwd=work)

    def wasm(text):
        (work/'Replay.mo').write_text(text)
        run(MOC,'--package','core',CORE,'-wasi-system-api','-c','Replay.mo',cwd=work)
        return run('node',HERE/'run-wasi.mjs',cwd=work)
    output = wasm(program)
    rows = observations(output)
    require(list(rows)==list(expected),'missing or extra observations')
    for key, row in rows.items():
        for field in expected[key]:
            require(row[field]==expected[key][field],f'{key}.{field}: {row[field]} != {expected[key][field]}')

    controls = {}
    # Compare both Motoko execution modes on all ordinary traces.
    without_scan = program.replace('suite("scan");','')
    ordinary = observations(execute(without_scan))
    require(ordinary == {k:v for k,v in rows.items() if not k.startswith('scan.')},
            'interpreter and Wasm disagree')
    for name, old, new, key, field, wrong in mutations:
        require(program.count(old)==1,'mutation site '+name)
        # Execute a complete prefix, requiring the exact intended divergence.
        group, test = key.split('.')
        calls = f'suite("{group}");'
        probe = program.replace(parts['calls'],calls)
        group_start = probe.index(f'if (groupName == "{group}") {{')
        target = probe.index('\n',probe.index(f'show("{test}",',group_start))
        altered = (probe[:target]+' return;'+probe[target:]).replace(old,new)
        bad = observations(wasm(altered) if group == 'scan' else execute(altered))
        keys = [k for k in rows if k.startswith(group+'.')]
        prefix = keys[:keys.index(key)+1]
        require(list(bad)==prefix and all(bad[k]==rows[k] for k in prefix[:-1]),
                f'{name} diverged before {key}')
        require(bad[key][field]==wrong and wrong!=rows[key][field],
                f'{name} control missed on {key}.{field}: {bad[key]}')
        controls[name] = dict(row=key, field=field, expected=rows[key][field], observed=bad[key][field])

    core = {str(p.relative_to(CORE)):digest(p.read_bytes()) for p in sorted(CORE.rglob('*.mo'))}
    require(len(core)>30,'incomplete core package')
    return dict(reference=REVISION,compiler=version,coreDigest=digest(json.dumps(core,sort_keys=True).encode()),
                blobs=blobs,slices={k:list(map(list,v)) for k,v in SLICES.items()},program=digest(program.encode()),output=digest(output),
                inputs={p.name:digest(p.read_bytes()) for p in [HERE/'fixture.mo.in',HERE/'scenarios.py',HERE/'run-wasi.mjs',Path(__file__)]},
                interpreterMatches=len(ordinary),scenarios=len(parts['calls'].splitlines()),observations=len(rows),rows=rows,controls=controls)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream',type=Path,default=Path('/tmp/public-multidex'))
    parser.add_argument('--check',action='store_true')
    args = parser.parse_args()
    os.environ['GIT_NO_LAZY_FETCH'] = '1'
    with tempfile.TemporaryDirectory() as path:
        result = replay(args.upstream,Path(path))
    if args.check:
        require(result == json.loads((HERE/'replay.json').read_text()),'vault replay changed')
    print(json.dumps(result,indent=2,ensure_ascii=False))

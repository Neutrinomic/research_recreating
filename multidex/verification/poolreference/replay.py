#!/usr/bin/env python3
"""Replay the original MULTI/DEX margin accounts and pre-fill guards offline."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
from scenarios import scenarios

HERE = Path(__file__).resolve().parent
REVISION = '087d668bfece20ccdc0646e284c55848b8d407ec'
MOPS = Path(os.environ.get('XDG_CACHE_HOME', Path.home()/'.cache'))/'mops'
MOC = Path(os.environ.get('MOC', MOPS/'moc/1.9.0/moc'))
CORE = Path(os.environ.get('MOTOKO_CORE', MOPS/'packages/core@2.5.0/src'))
MODULES = 'AMM Accounts BorrowEngine Fixed MarginEngine MarginPools OrderBook SafeMath Types'.split()
COLUMNS = 'next count mode aliceCount boCount alice available bo pool free second debt staged resting visible positions firstId firstSize transfers journal'.split()
SLICES = {
    'state': [(186,188),(232,232),(289,289),(313,331),(372,372),(391,391),(396,396),(406,406),
              (416,423),(473,473),(650,650),(716,716),(765,768),(1037,1037),(1068,1068),
              (1203,1203),(1239,1239),(1681,1681),(1690,1690),(1703,1703),(1705,1705),
              (2835,2836),(5839,5839),(5844,5844),(5855,5858),(5866,5868),(5896,5903),
              (6013,6013),(6075,6075),(7326,7326),(9829,9829),(11554,11554)],
    'indices': [(1290,1300),(1369,1381),(1707,1783),(336,348)],
    'cash': [(1607,1640),(1808,1809)],
    'pools': [(6014,6027),(6034,6039),(6049,6071),(6086,6097),(6113,6116),(6912,6928),(3515,3525)],
    'marks': [(5485,5496),(8929,8937),(8951,8962)],
    'staging': [(733,739),(2921,3080),(3086,3098)],
    'create': [(14848,14878),(14886,14904)],
    'fund': [(14921,14944)],
    'withdraw': [(14948,14990)],
    'open': [(15044,15220)],
    'orders': [(15561,15581)],
    'transfers': [(15736,15741)],
    'cancel': [(15590,15647)],
    'reset': [(22555,22556),(22564,22587),(22593,22594)],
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
        fixed, tail = line.split(' T')
        label, status, *fields = fixed.split()
        require(label not in rows,'duplicate '+label)
        rows[label] = dict(result=status, **dict(zip(COLUMNS,map(int,fields),strict=True)),
                           history=tail.split())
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
    for key in ['state','cash']:
        parts[key] = parts[key].replace('transient ', '').replace('public type ', 'type ')
    for key in ['create','fund','withdraw','open','cancel','orders','transfers']:
        qualifier = 'public '+ ('query' if key in ['orders','transfers'] else 'shared') + ' (msg) '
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

    output = execute(program)
    rows = observations(output)
    require(rows.keys()==expected.keys(),'missing or extra observations')
    for key, row in rows.items():
        require(row==expected[key],f'{key}: {row} != {expected[key]}')

    controls = {}
    for name, old, new, key, field, wrong in mutations:
        require(program.count(old)==1,'mutation site '+name)
        # Execute a complete prefix, requiring the exact intended divergence.
        group, test = key.split('.')
        calls = f'suite("{group}");'
        probe = program.replace(parts['calls'],calls)
        group_start = probe.index(f'if (groupName == "{group}") {{')
        target = probe.index('\n',probe.index(f'show("{test}",',group_start))
        bad = observations(execute((probe[:target]+' return;'+probe[target:]).replace(old,new)))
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
                inputs={p.name:digest(p.read_bytes()) for p in [HERE/'fixture.mo.in',HERE/'scenarios.py',Path(__file__)]},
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
        require(result == json.loads((HERE/'replay.json').read_text()),'pool replay changed')
    print(json.dumps(result,indent=2,ensure_ascii=False))

#!/usr/bin/env python3
"""Replay just the positive-mark guard and price clamp from pinned Motoko sources."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile

from rounding import REVISION, SCALE, check_source, compare, valid, require

HERE = Path(__file__).resolve().parent
MOPS = Path.home()/'.cache/mops'
MOC = Path(os.environ.get('MOC', MOPS/'moc/1.9.0/moc'))
CORE = Path(os.environ.get('MOTOKO_CORE', MOPS/'packages/core@2.5.0/src'))


def run(*cmd, cwd):
    return subprocess.check_output(cmd, cwd=cwd, text=True)


def exercise(src, work):
    check_source(src)
    version = run(MOC, '--version', cwd=work).strip()
    require(version.startswith('Motoko compiler 1.9.0 '), 'expected pinned moc 1.9.0')
    backend = src/'src/backend'
    def original(name):
        text = run('git', 'show', REVISION + ':src/backend/' + name, cwd=src)
        require(text == (backend/name).read_text(), 'different local source ' + name)
        return text
    lines = original('main.mo').splitlines(keepends=True)
    fixed = original('lib/Fixed.mo')
    (work/'Fixed.mo').write_text(fixed)
    branch = ''.join(lines[3758:3764])
    require(branch.count('Fixed.fromFloat') == 2, 'missing clamp')
    # The guard and both case arms are taken verbatim. The caller has
    # already selected user-only liquidity and found the relevant pool.
    program = '''import Debug "mo:core/Debug";
import Nat "mo:core/Nat";
import Fixed "Fixed";
''' + lines[943].replace('transient ', '') + '''
func test(side : {#buy; #sell}, limit : Nat, price : Nat) {
  let d = {side};
  let p = {refPrice = price};
  var effLimit = limit;
''' + branch + '''
  Debug.print(Nat.toText(effLimit));
};
var n = 999_999_500;
while (n <= 1_000_000_500) {
  test(#buy, 1_200_000_000, n);
  test(#sell, 800_000_000, n);
  n += 1;
};
test(#buy, 1_010_000_000, 1_000_000_000);
test(#sell, 990_000_000, 1_000_000_000);
test(#buy, 1_200_000_000, 0);
test(#sell, 800_000_000, 0);
'''
    (work/'Clamp.mo').write_text(program)
    values = list(map(int,run(MOC,'--package','core',CORE,'--implicit-package=core',
                             '-r','Clamp.mo',cwd=work).splitlines()))
    mid = 10*SCALE
    inputs = [(r, side, cap*SCALE) for r in range(mid-500,mid+501)
              for side,cap in [(True,12),(False,8)]]
    inputs += [(mid,True,1010000000),(mid,False,990000000),(0,True,12*SCALE),(0,False,8*SCALE)]
    changed = {'buy':0,'sell':0}
    differences = []
    for (ref, buy, limit), observed in zip(inputs,values,strict=True):
        expected, proposed = compare(ref,limit,buy)
        require(expected == observed and valid(proposed,ref,limit,buy), 'price drift at '+str(ref))
        if proposed is not None and observed != proposed:
            require(proposed == observed+1, 'unexpected direction or magnitude')
            changed['buy' if buy else 'sell'] += 1
            differences.append([ref,buy,observed,proposed])
    require(changed == {'buy':4,'sell':986}, 'clamp differences changed')
    return dict(reference=REVISION, compiler=version, executed=len(values), differences=changed,
                tightCases=2, zeroReferenceCases=2, branch=sha256(branch.encode()).hexdigest(),
                fixed=sha256(fixed.encode()).hexdigest(),
                differenceDigest=sha256(json.dumps(differences).encode()).hexdigest(),
                inputs={p.name:sha256(p.read_bytes()).hexdigest() for p in (HERE/'rounding.py',Path(__file__))})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upstream',type=Path,default=Path('/tmp/public-multidex'))
    parser.add_argument('--check',action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as path:
        result = exercise(args.upstream,Path(path))
    if args.check:
        require(result == json.loads((HERE/'motoko.json').read_text()), 'replay changed')
    print(json.dumps(result, indent=2))

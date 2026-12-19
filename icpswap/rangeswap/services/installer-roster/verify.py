"""Recheck the sealed local J21 client reports and print a comparison record."""
from hashlib import sha256
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'target/checked'
BUILD = ROOT.parent.parent / 'target/installer13-roster/exact/checked/build'
HOST = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'


def require(ok, label):
    if not ok:
        raise ValueError(f'Inconsistent local installer-batch evidence for {label}')


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def check():
    proof = read(OUT / 'report.json')
    require(proof['status'] == 'checks-passed' and not proof['skipped'] and
            not proof['qualified'] and proof['implementation'] == 'unresolved', 'proof scope')
    source = proof['inputs']
    require({'proof/InstallerBatch.tla', 'proof/dependencies.sha256', 'proof/verification.toml',
             'batch.mjs', 'batch.test.mjs', 'scenario.mjs', 'DESIGN.md', 'package.json',
             'package-lock.json'} <= source.keys(), 'source closure')
    for name, value in source.items():
        path = (ROOT / name).resolve()
        require(path.is_relative_to(ROOT) and digest(path) == value, path)

    good, *others = proof['checks']
    require(good['kind'] == 'model' and good['status'] == 'bounded' and good['distinctStates'] == 3219
            and len(good['witnesses']) == 11, 'model')
    summary = read(OUT / 'good/summary.json')
    require(summary['target'] == 'ic' and set(summary['loadedModules']) ==
            {'ICRules', 'Integers', 'Naturals', 'InstallerBatch'}, 'loaded modules')
    controls = others[:-3]
    require(len(controls) == 11, 'model controls')
    for c in [good, *controls]:
        path = OUT / c['name'] / 'summary.json'
        require(path.resolve().is_relative_to(OUT) and digest(path) == c['sha256'], path)
        if c is not good:
            require(c['kind'] == 'control' and c['status'] == 'fault-detected' and
                    c['counterexample']['invariant'] == 'ApprovedOnly' and
                    c['counterexample']['initial'] is False and c['counterexample']['actions'], c['name'])
    for c, name in zip(others[-3:], ('dependencies', 'native', 'installed'), strict=True):
        require(c['name'] == name and c['kind'] == 'custom' and c['status'] == 'app-command-passed'
                and c['exitCode'] == 0, name)

    pins = {}
    for line in (ROOT / 'proof/dependencies.sha256').read_text().splitlines():
        expected, file = line.split('  ')
        path = (ROOT / file).resolve()
        require(path.parent == BUILD and path.name not in pins and digest(path) == expected, file)
        pins[path.name] = expected
    require(set(pins) == {'releases.' + suffix for suffix in
            ('wasm', 'wire.json', 'wire.ts', 'wire.runtime.mjs', 'wire.codec.mjs', 'manifest.json')},
            'artifact closure')
    manifest = read(BUILD / 'releases.manifest.json')
    require(manifest['wasmSha256'] == pins['releases.wasm'], 'artifact')
    for file in sorted(pins.keys() - {'releases.manifest.json'}):
        item, = (i for i in manifest['outputs'] if Path(i['path']).name == file)
        require(item['sha256'] == pins[file] and (BUILD / file).stat().st_size == item['bytes'], file)
    native = (OUT / 'native.log').read_text()
    for field, value in [('pass', 16), ('fail', 0), ('skipped', 0), ('cancelled', 0), ('todo', 0)]:
        require(re.search(rf'\b{field} {value}$', native, re.MULTILINE), field)
    result = read(OUT / 'installed.json')
    require(result['status'] == 'PASS' and result['assertionsPassed'] is True and
            result['pocketIc']['sha256'] == HOST and result['scenario']['sha256'] == source['scenario.mjs']
            and result['artifact']['sha256'] == pins['releases.manifest.json'] and
            result['installedWasmSha256'] == pins['releases.wasm'], 'local installation')
    key = 'INSTALLER_BATCH '
    stats, = [json.loads(row[len(key):]) for row in (OUT / 'installed.log').read_text().splitlines()
              if row.startswith(key)]
    require(stats['wasm'] == pins['releases.wasm'] and stats['calls'] == 96
            and stats['batchSize'] == 16 and stats['installed'] == 17 and stats['firstRevision'] == 4
            and all(stats[k] is True for k in ('originalRetained', 'staleAtCommit', 'restart',
                                               'otherSigner', 'lateReplay'))
            and 0 < stats['peakRequest'] <= 512 and stats['cycles'] > 0, 'installed outcomes')
    return dict(scope='Local installer batch client. No hosted signer, rollback defense or deployment.',
                report=digest(OUT / 'report.json'), installed=digest(OUT / 'installed.json'),
                native=digest(OUT / 'native.log'), measurements=digest(OUT / 'installed.log'),
                implementation=proof['implementation'], qualified=proof['qualified'],
                cli=proof['cliSha256'], tlc=summary['jarSha256'], pocketIc=HOST, artifacts=pins,
                model=dict(states=good['distinctStates'], witnesses=good['witnesses'],
                           controls=[c['name'] for c in controls]), tests=16, sample=stats,
                sources=source)


if __name__ == '__main__':
    print(json.dumps(check(), indent=2))

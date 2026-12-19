"""Recheck two existing local runs, without installing code or rewriting receipts."""
import argparse
import hashlib
import json
from pathlib import Path
import posixpath
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
OLD = ROOT / 'services/journeys13/wallet'
POOL = 'target/candidate14/rangeswap'
REGISTRY = 'target/reg14-strict/final/build/registry'
PRIOR = 'a50c2d8d3ec5433067183c9093454c371ec3e5076fde2a064827e944d15aeb1e'
LOCK = '92081d74235011fd2a66d3fe518b71a178da398132728c8594ac6c9fc79b7304'
DRIVER = '0534f2237ed6ab61964d8d5c72987bf4ec685b4db1135b250356df9d3ec22b7c'
AUDIT = 'bb66544144e5ede5e420fdfbd8cfcd450c2ceef11088f47a39c690757c60a18c'
ARCHIVE = '6a48ccd1823b08792e7436de154f9d49e9547ac523f4af3ab1a612b8aed1e12a'
CASES = {
    'handoff': 'creator/candidate9/handoff.mjs',
    'funding': 'liquidity-client/scenario.mjs',
    'positions': 'liquidity-client/positions-scenario.mjs',
    'replacement': 'liquidity-client/replacement-scenario.mjs',
    'creator': 'creator/entry13.mjs',
    'authorization': 'creator/candidate9/entry13.mjs',
    'indexed': 'creator/growth/entry13.mjs',
    'recovery': 'creator/exit12/entry13.mjs',
    'consent': 'registry/test/consent.mjs',
}
MARKERS = {
    'creator': 'independent receipts, staging and original-price return verified',
    'authorization': '12 approved submissions across six methods, both ICRC-21 displays and exact Wire bytes',
    'indexed': 'Verified 261 receipts, one-call filtered pages, eight-query issue review, high-ID return',
    'recovery': 'four ordinary refusals, sixteen protected refusals, one shared exit, exact ICRC-21 payloads, recovery after two lost replies and one net payout',
    'consent': 'ICRC-10, both ICRC-21 displays and all six creator methods verified',
}


def require(ok, label):
    if not ok:
        raise ValueError(f'Unexpected evidence in {label}')


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def identity(path):
    return {'path': str(path), 'bytes': path.stat().st_size, 'sha256': digest(path)}


def read(path, pin=None):
    if pin:
        require(digest(path) == pin, path)
    return json.loads(path.read_bytes())


def check_artifacts(pins):
    base = ROOT / 'services/owner-activity'
    verifier = base / 'verify_archive.py'
    require(digest(verifier) == AUDIT, verifier)
    result = subprocess.check_output([sys.executable, '-I', '-B', str(verifier), '--archive-only',
                                      '--logs', str(base / 'target/build-a663kpx2')])
    archive = read(base / 'archive.json', ARCHIVE)
    require(result == (base / 'archive.json').read_bytes(), 'archived C14 inputs and outputs')
    require(archive['candidate']['manifest'] == pins[POOL + '.manifest.json'] and
            archive['candidate']['wasm'] == pins[POOL + '.wasm'], 'pool')
    pool = {m['name'] for m in read(ROOT / (POOL + '.wire.json'))['methods']}
    registry = {m['name'] for m in read(ROOT / (REGISTRY + '.wire.json'))['methods']}
    require('configure' not in pool and {'authorize_registry', 'activate_pool', 'owner_activity'} <= pool,
            'unseeded C14 pool')
    require({'approve_hash', 'queue_pool', 'create_pool', 'growth_capacity'} <= registry, 'registry V5')
    manifest = ROOT / (REGISTRY + '.manifest.json')
    outputs = read(manifest)['outputs']
    require(len(outputs) == 19, 'registry output count')
    for output in outputs:
        path = Path(output['path'])
        require(path.parent == manifest.parent and identity(path) == output, path)
    entries = read(ROOT / (REGISTRY + '.policies.json'))['entries']
    compiler, = [e for e in entries if e['scope'] == 'compiler/wasm64-unknown-unknown']
    return {k: compiler[k] for k in ('scope', 'identity', 'raw')}


def creator_adapter(work, pins):
    folder = 'services/creator/candidate9'
    path = work / folder

    def adapt(text):
        return text.replace('target/candidate9/', 'target/candidate14/').replace(
            'target/registry/main9/build/', 'target/reg14-strict/final/build/')

    expected = adapt((path / 'verify.mjs').read_text()).replace('./pins.json', './pins13.json')
    require((path / 'verify13.mjs').read_text() == expected, 'creator adapter')
    names = [adapt(name) for name in read(path / 'pins.json')]
    mapped = {key: pins[posixpath.normpath(f'{folder}/{key}')] for key in names}
    require(len(mapped) == 38 and read(path / 'pins13.json') == mapped, 'creator pins')


def tap(path, count):
    lines = path.read_text().splitlines()
    for metric in ('tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'):
        expected = count if metric in ('tests', 'pass') else 0
        require([line for line in lines if line.startswith('# ' + metric + ' ')] ==
                [f'# {metric} {expected}'], path)
    require([int(m[1]) for line in lines if (m := re.match(r'^ok (\d+) - ', line))] ==
            list(range(1, count + 1)) and not any(l.startswith('not ok') for l in lines), path)


def verify_run(run, prior, pins, old_pins, compiler, emulator):
    work = run / 'fixture'
    for name, value in pins.items():
        require(digest(work / name) == value, work / name)
    creator_adapter(work, pins)
    require(digest(run / 'pool-archive.log') == ARCHIVE, run)
    require((run / 'cli.log').read_text().strip() == prior['cli'], run)
    manifest = identity(ROOT / (REGISTRY + '.manifest.json'))
    pool, registry = pins[POOL + '.wasm'], pins[REGISTRY + '.wasm']
    require(read(run / 'registry.log') == {'manifest': manifest['path'], 'compiler': compiler,
                                          'wasm_sha256': registry}, 'V5 verification')
    for suite, count in prior['unit'].items():
        tap(run / ('unit-' + suite.replace('/', '-') + '.log'), count)
    installed = {}
    for case, source in CASES.items():
        script = work / 'services' / source
        report = read(run / (case + '.json'))
        require(report['status'] == 'PASS' and report['assertionsPassed'] is True and
                report['pocketIc'] == emulator and report['scenario'] == identity(script) and
                report['installedWasmSha256'] == registry and report['artifact'] == manifest, case)
        ticks = report['ticks']
        require(ticks['submitted'] > 0 and ticks['asynchronous'] == ticks['completed'], case)
        installed[case] = report['scenario']['sha256']
        # Reverse only the image pins and the corresponding versioned console label.
        text = script.read_bytes()
        for new, old in ((pool, prior['pool']), (registry, prior['registry']),
                         (pins[POOL + '.manifest.json'], old_pins['target/candidate13/rangeswap.manifest.json']),
                         ('Candidate14 and registry V5', 'Candidate13 and registry V4')):
            text = text.replace(new.encode(), old.encode())
        require(hashlib.sha256(text).hexdigest() == prior['installed'][case], source)
        log = (run / (case + '.log')).read_text()
        require(f'Local fresh-install test passed. Report: {run}/{case}.json' in log and
                prior['ledger'] in log, case)
        if case in MARKERS:
            require(MARKERS[case] in log, case)
        else:
            line, = [s for s in log.splitlines() if s.startswith('Wallet ') and 'verified {' in s]
            require(json.loads(line[line.index('{'):]) == dict(prior[case], poolWasm=pool), case)
    require({k for k in installed if installed[k] != prior['installed'][k]} ==
            {'creator', 'authorization', 'indexed', 'recovery'}, 'version-only adaptations')
    expected = dict(prior, pool=pool, registry=registry, driver=DRIVER, inputs=LOCK, installed=installed)
    require(read(run / 'evidence.json') == expected, run)
    return expected, digest(run / 'evidence.json')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runs', nargs=2, default=('accepted', 'repeated'))
    labels = parser.parse_args().runs
    require(len(set(labels)) == 2 and all(re.fullmatch('[a-z0-9][a-z0-9-]{0,40}', s) for s in labels),
            'two independent run directories')
    prior = read(OLD / 'evidence.json', PRIOR)
    old_pins = read(OLD / 'inputs.json', prior['inputs'])
    pins = read(HERE / 'inputs.json', LOCK)
    require(digest(OLD / 'run.mjs') == prior['driver'] and digest(HERE / 'run.mjs') == DRIVER, 'drivers')
    require(digest(HERE / 'handoff.mjs') == digest(OLD / 'handoff.mjs') == prior['installed']['handoff'],
            'creator to LP handoff')
    paths = {old: old.replace('target/candidate13/', 'target/candidate14/').replace(
        'target/reg13-strict/', 'target/reg14-strict/') for old in old_pins}
    require(set(paths.values()) == pins.keys() and len(pins) == 62 and
            sum(k == v for k, v in paths.items()) == 50, 'input set')
    for old, new in paths.items():
        require(digest(ROOT / new) == pins[new] and (old != new or pins[new] == old_pins[old]), new)
    compiler = check_artifacts(pins)
    emulator = identity(Path.home() / '.local/bin/pocket-ic')
    require(emulator['sha256'] == prior['pocketIC'], 'PocketIC')
    a, b = [verify_run(HERE / 'target' / s, prior, pins, old_pins, compiler, emulator) for s in labels]
    require(a == b, 'replay consistency')
    result, raw = a
    result['manifests'] = {'pool': pins[POOL + '.manifest.json'], 'registry': pins[REGISTRY + '.manifest.json']}
    result['equivalence'] = {
        'prior': PRIOR, 'poolArchive': ARCHIVE, 'registryCompiler': compiler,
        'unchangedInputs': 50, 'imageInputs': 12, 'unchangedScenarios': 5, 'versionedScenarios': 4,
        'runs': 2, 'unitPerRun': sum(prior['unit'].values()), 'installedPerRun': len(CASES), 'summary': raw,
    }
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()

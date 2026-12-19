#!/usr/bin/env python3
"""Exercise direct swap rollback on disposable PocketIC instances only."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import importlib.util
import tempfile

CHECKS = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('direct_probe', CHECKS / 'route/probe.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)

APP = probe.APP
ROOT = APP.parent
CANDIDATE = APP / 'artifacts/direct/exchange.manifest.json'
RELEASE = ROOT / 'results/direct-release.json'

# Reuse the paired-route harness's source-copy and verification machinery.
# This instance runs in its own Python process and never changes APP.
probe.PATCH = {
    'src/spot/route/direct.rs': ('        receipt.last_fill = d.working_fills();', '''        receipt.last_fill = d.working_fills();
        if a.key == 43 && receipt.last_fill == 1 && receipt.fee == 200_200 {
            cdk_rsx::trap("LOCAL_DIRECT_PROJECTED");
        }'''),
    'src/venue/reducer.rs': ('        assert!(d.direct.insert(key, receipt).is_none());', '''        assert!(d.direct.insert(key, receipt).is_none());
        if key.1 == 44 && d.archive.tickets.len() == 125 && d.direct.get(&key).is_some() {
            cdk_rsx::trap("LOCAL_DIRECT_INSERTED");
        }'''),
    'src/lib.rs': ('    code(runtime::submit(&a))', '''    let result = runtime::submit(&a);
    if a.op == 27 && result == 0 {
        if a.key == 45 && runtime::inspect(|d| d.vault[0] + d.treasury[0] == 300_300) {
            cdk_rsx::trap("LOCAL_DIRECT_COMMITTED");
        }
        if a.key == 46 && runtime::inspect(|d| d.vault[0] + d.treasury[0] == 0) {
            cdk_rsx::trap("LOCAL_DIRECT_KILLED");
        }
    }
    code(result)'''),
}


def build():
    out = Path(tempfile.mkdtemp(prefix='direct-rollback.', dir=APP / 'target'))
    print(f'Disposable direct rollback fixture in {out}', flush=True)
    fixture = out / 'probe'
    for name in probe.sources(CANDIDATE, APP):
        target = fixture / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(probe.expected(name))
    for variant in ('trap', 'clean'):
        if variant == 'clean':
            for name in probe.PATCH:
                shutil.copyfile(APP / name, fixture / name)
        subprocess.run(['bash', 'build.sh', 'artifacts/' + variant], cwd=fixture,
                       env={**os.environ, 'CARGO_NET_OFFLINE':'true'}, check=True)
    probe.verify(out, CANDIDATE)
    return out


SCENARIOS = ('route-trap.mjs', 'direct-trap.mjs', 'direct-control.mjs')
DECISION = ('Four local traps rolled back direct swaps and book rollover. After KEEP one retry '
            'archived 125 tickets, committed one fill and 300300 fee atoms, preserving the '
            '20020000 hold and all five ledger histories.')


def inputs():
    files = [Path(__file__).resolve(), CHECKS / 'route/probe.py', RELEASE,
             ROOT / 'results/direct-cases.json', CANDIDATE,
             *(CHECKS / name for name in SCENARIOS)]
    return {str(p.relative_to(ROOT)):probe.sha(p) for p in files}


def read(path):
    return json.loads(path.read_bytes())


def check(report):
    """Check the retained result without relying on the disposable build tree."""
    require = probe.require
    release = read(RELEASE)
    cases = read(ROOT / 'results/direct-cases.json')
    server = cases['reports']['direct-swaps']['runner']
    require(len(probe.sources(CANDIDATE, APP)) == release['localSources'],
            'candidate inputs changed')
    require(report['inputs'] == inputs() and report['hooks'] == sorted(probe.PATCH),
            'scenario sources, release records or instrumentation changed')
    require(probe.sha(CANDIDATE) == release['manifest'] == cases['manifestSha256']
            and release['wasm'] == cases['wasm'] == probe.sha(CANDIDATE.with_name('exchange.wasm'))
            and release['localReview']['sha256'] == probe.sha(ROOT/'results/direct-cases.json'),
            'release identity changed')
    for kind in ('trap', 'control'):
        receipt = report[kind]
        require(receipt['status'] == 'PASS' and receipt['pocketIc']['sha256'] == server
                and receipt['scenario']['sha256'] == probe.sha(CHECKS / f'direct-{kind}.mjs')
                and receipt['ticks']['submitted'] > 125, f'incomplete {kind} rehearsal')
    require(report['trap']['ticks']['submitted'] > report['control']['ticks']['submitted'],
            'missing additional trap observations')
    control = report['control']
    require(control['assertionsPassed'] is True
            and control['artifact']['sha256'] == release['manifest']
            and control['installedWasmSha256'] == release['wasm'], 'wrong control image')
    stage, = report['trap']['stages']
    preflight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and stage['check'] == DECISION and preflight['status'] == 'compiler-policy-match'
            and report['trap']['baseline']['sha256'] != stage['candidate']['sha256']
            and preflight['baseline']['wasm_sha256'] != release['wasm']
            and preflight['baseline']['wasm_sha256'] != preflight['candidate']['wasm_sha256'],
            'wrong KEEP stage, result or image')
    print(DECISION)


def exercise(out):
    test, clean = probe.verify(out, CANDIDATE)
    run = Path(tempfile.mkdtemp(prefix='run.', dir=out))
    scripts = run / 'verification'
    scripts.mkdir()
    for name in SCENARIOS:
        shutil.copyfile(CHECKS / name, scripts / name)
    (run / 'exchange').mkdir()
    (run / 'exchange/test').symlink_to(APP / 'test')
    (run / 'node_modules').symlink_to(APP / 'test/node_modules')
    print(f'Direct rollback reports in {run}', flush=True)
    data = dict(inputs=inputs(), hooks=sorted(probe.PATCH))
    for kind, args in [('trap', ['upgrade', 'rehearse', '--baseline',test,'--candidate',clean]),
                       ('control', ['test', '--artifact',CANDIDATE])]:
        path = run / f'{kind}.json'
        subprocess.run(['cdk-rsx', *args, '--scenario',scripts / f'direct-{kind}.mjs',
                        '--output',path], cwd=APP, check=True)
        data[kind] = read(path)
    stage, = data['trap']['stages']
    for role, manifest, ref in [('baseline',test,data['trap']['baseline']),
                                ('candidate',clean,stage['candidate'])]:
        image = stage['preflight'][role]
        probe.require(ref['sha256'] == probe.sha(manifest)
                      and image['wasm_sha256'] == probe.sha(manifest.with_name('exchange.wasm')),
                      f'wrong {role} build')
    for name in SCENARIOS:
        probe.require(probe.sha(scripts / name) == probe.sha(CHECKS / name), f'stale {name}')
    probe.verify(out, CANDIDATE)
    check(data)
    (run / 'verified.json').write_text(json.dumps(data, indent=2)+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--check', type=Path, help='validate an existing verified.json')
    modes.add_argument('--reuse', type=Path, help='reuse verified trap and clean builds')
    args = parser.parse_args()
    if args.check:
        check(read(args.check))
    else:
        exercise(args.reuse.resolve() if args.reuse else build())

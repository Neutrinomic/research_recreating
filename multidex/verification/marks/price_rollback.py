#!/usr/bin/env python3
"""Replay three local price update traps against the frozen marks release."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
spec = importlib.util.spec_from_file_location('paired', CHECKS / 'paired/rollback.py')
paired = importlib.util.module_from_spec(spec)
spec.loader.exec_module(paired)
APP, ROOT, probe = paired.APP, paired.ROOT, paired.probe
require, sha, read, digest = paired.require, paired.sha, paired.read, paired.digest
CANDIDATE = APP / 'artifacts/marks/exchange.manifest.json'
RESULT = ROOT / 'results/marks-price-traps.json'
SCRIPT = CHECKS / 'price-trap.mjs'
CONTROL = b"export {args, control as seed} from './price-trap.mjs';\n"
DIAGNOSTICS = ['LOCAL_PRICE_QUORUM', 'LOCAL_PRICE_TIMEOUT', 'LOCAL_PRICE_ROTATION']

# Mutate only the copy under exchange/target. Each diagnostic requires the
# changed data in the Store owner, including the per-round decision record.
HOOKS = {
    'src/prices/reducer.rs': [
        ('        d.markets[asset as usize - 1] = market;',
         '''        d.markets[asset as usize - 1] = market;
        if let Some(r) = row.and_then(|r| d.rounds.get(&key(asset, r.id)).copied()) {
            let m = &d.markets[asset as usize - 1];
            if d.epoch == 1 && asset == 1 && r.id == 2 && r.reason == 1 && r.outcome == 1
                && r.decision_mask == 31 && m.accepted == 2 && m.price == 10_100_000_000 {
                cdk_rsx::trap("LOCAL_PRICE_QUORUM");
            }
            if d.epoch == 1 && asset == 3 && r.id == 1 && r.reason == 3 && r.outcome == 2
                && m.fallbacks == 1 && m.price == 9_950_000_000 && m.published == 1 {
                cdk_rsx::trap("LOCAL_PRICE_TIMEOUT");
            }
        }'''),
        ('        d.markets = [Market::default(); 4];',
         '''        d.markets = [Market::default(); 4];
        if d.epoch == 2 && d.publishers == publishers && d.rounds.len() == 3
            && d.markets.iter().all(|m| m.price == 0 && m.anchor == 0 && m.latest == 0) {
            cdk_rsx::trap("LOCAL_PRICE_ROTATION");
        }'''),
    ]
}
paired.CANDIDATE, paired.HOOKS = CANDIDATE, HOOKS
probe.PATCH = paired.patches()

# Freeze the reviewed release even if artifacts/marks is later replaced.
MANIFEST = 'c39a4b1a2e91d18549b7ae9c4720b2dbdbc3ca56b4f23e4c0ed92586482a6b23'
WASM = '6145fdb9eb3404075a3cfb47bfdc487cfdfb3627954545d2ec629c4e0f162608'
WIRE = '836fe81e5aebbb56fc6a944b0444f27adb8e065cda2593fc96039cf9832f98eb'
DECISION = ('Three named price traps rolled back a quorum, a timeout and an epoch change. '
            'After KEEP one new primary, one fallback and one rotation committed. '
            'Five ledger histories and both customer accounts stayed unchanged.')
OBSERVED = dict(primaryAccepts=2, decisionMask=31, fallbacks=1, epoch=2, replacementMask=1,
                held=20_020_000, locked=1_000_000_000, ledgers=5)


def identity():
    require(sha(CANDIDATE) == MANIFEST and sha(CANDIDATE.with_name('exchange.wasm')) == WASM
            and read(CANDIDATE)['wasmSha256'] == WASM
            and sha(CANDIDATE.with_name('exchange.wire.json')) == WIRE, 'marks release changed')
    sources = probe.sources(CANDIDATE, APP)
    require(set(HOOKS) | {'test/ledgers.mjs', 'Cargo.lock', 'build.sh'} <= sources.keys(),
            'incomplete marks source manifest')
    paths = [HERE, SCRIPT, CHECKS / 'paired/rollback.py', CHECKS / 'route/probe.py',
             CHECKS / 'route-trap.mjs', CHECKS / 'prices/CONTRACT.md',
             ROOT / 'ledger-fixtures/release.json', ROOT / 'ledger-fixtures/pin.mjs']
    return dict(manifest=MANIFEST, wasm=WASM, wire=WIRE, localSources=len(sources),
                inputs={str(p.relative_to(ROOT)): sha(p) for p in paths},
                patches={name: digest(probe.expected(name)) for name in HOOKS},
                wrapper=digest(CONTROL))


def fingerprint(obj):
    return digest(json.dumps(obj, sort_keys=True, separators=(',', ':')).encode())


def check(data):
    require(data['identity'] == identity(), 'source, price hooks or release identity changed')
    require(data['diagnostics'] == DIAGNOSTICS, 'missing named price traps')
    require(data['receiptSha256'] == fingerprint({k: v for k, v in data.items() if k != 'receiptSha256'}),
            'modified receipt')
    require(set(data['reports']) == {'trap', 'control'} and set(data['builds']) == {'baseline', 'candidate'},
            'require one KEEP and one release control')
    trap, control = data['reports']['trap'], data['reports']['control']
    for name, result in data['reports'].items():
        expected = SCRIPT.read_bytes() if name == 'trap' else CONTROL
        require(result['status'] == 'PASS' and result['scenario']['sha256'] == digest(expected)
                and result['scenario']['bytes'] == len(expected)
                and result['pocketIc']['sha256'] == data['runner'] and result['ticks']['submitted'] >= 90,
                f'missing or mismatched {name} result')
    stage, = trap['stages']
    flight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and stage['check'] == DECISION and flight['status'] == 'compiler-policy-match'
            and flight['baseline']['compiler'] == flight['candidate']['compiler'],
            'missing or incompatible KEEP')
    require(trap['ticks']['submitted'] > control['ticks']['submitted'], 'missing trap checks')
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        require(data['builds'][role] == dict(manifest=ref['sha256'], wasm=flight[role]['wasm_sha256'], wire=WIRE)
                and ref['path'] == flight[role]['manifest'], f'mismatched scratch {role}')
    require(trap['baseline']['sha256'] != stage['candidate']['sha256']
            and flight['baseline']['wasm_sha256'] not in {WASM, flight['candidate']['wasm_sha256']},
            'instrumented Wasm must differ from both clean images')
    require(control['assertionsPassed'] is True and control['artifact']['sha256'] == MANIFEST
            and control['installedWasmSha256'] == WASM and control['artifact']['path'] == str(CANDIDATE),
            'missing unmodified control on frozen release')
    require(data['observations'] == dict(trap=OBSERVED, control=OBSERVED), 'incorrect post-retry observations')
    print(DECISION, flush=True)


def exercise(out, output):
    require(out.is_relative_to(APP / 'target'), 'scratch fixture must be under exchange/target')
    test, clean = probe.verify(out, CANDIDATE)
    runner = os.environ.get('POCKET_IC_BIN') or shutil.which('pocket-ic')
    require(runner, 'set POCKET_IC_BIN to the local PocketIC executable')
    env = {**os.environ, 'POCKET_IC_BIN': runner, 'CARGO_NET_OFFLINE': 'true'}
    if Path('/run/current-system/sw/lib').is_dir():
        env.setdefault('POCKET_IC_LIBRARY_PATH', '/run/current-system/sw/lib')
    run = Path(tempfile.mkdtemp(prefix='price-run.', dir=out))
    scripts = run / 'verification'
    scripts.mkdir()
    helpers = [SCRIPT, CHECKS / 'route-trap.mjs']
    for p in helpers:
        shutil.copyfile(p, scripts / p.name)
    (scripts / 'price-control.mjs').write_bytes(CONTROL)
    (run / 'exchange').mkdir()
    (run / 'exchange/test').symlink_to(APP / 'test')
    (run / 'node_modules').symlink_to(APP / 'test/node_modules')
    print(f'Local price rollback reports in {run}', flush=True)
    data = dict(identity=identity(), runner=sha(Path(runner)), diagnostics=DIAGNOSTICS,
                builds={}, reports={}, observations={})
    for role, manifest in [('baseline', test), ('candidate', clean)]:
        data['builds'][role] = dict(manifest=sha(manifest), wasm=sha(manifest.with_name('exchange.wasm')),
                                    wire=sha(manifest.with_name('exchange.wire.json')))
    commands = [('trap', ['upgrade', 'rehearse', '--baseline', test, '--candidate', clean]),
                ('control', ['test', '--artifact', CANDIDATE])]
    for name, command in commands:
        scenario = scripts / f'price-{name}.mjs'
        log, path = run / f'{name}.log', run / f'{name}.json'
        with log.open('w') as stream:
            result = subprocess.run(['cdk-rsx', *command, '--scenario', scenario, '--output', path],
                                    cwd=APP, env=env, stdout=stream, stderr=subprocess.STDOUT)
        text = log.read_text()
        print(text, flush=True)
        result.check_returncode()
        data['reports'][name] = read(path)
        row, = [json.loads(line) for line in text.splitlines() if line.startswith('{')]
        data['observations'][name] = row
    for p in helpers:
        require(sha(scripts / p.name) == sha(p), f'stale scenario input {p.name}')
    probe.verify(out, CANDIDATE)
    data['receiptSha256'] = fingerprint(data)
    check(data)
    encoded = json.dumps(data, indent=2) + '\n'
    (run / 'verified.json').write_text(encoded)
    output.write_text(encoded)
    print(f'Retained price rollback evidence in {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=RESULT, help='validate retained evidence only')
    mode.add_argument('--reuse', type=Path, help='revalidate and reuse the disposable source builds')
    args = parser.parse_args()
    if args.check:
        check(read(args.check))
    else:
        identity()
        APP.joinpath('target').mkdir(exist_ok=True)
        exercise(args.reuse.resolve() if args.reuse else paired.build(), RESULT)

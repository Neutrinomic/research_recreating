#!/usr/bin/env python3
"""Local PocketIC rollback evidence for op 28 on a full exchange book."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

CHECKS = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('paired_probe', CHECKS / 'route/probe.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
APP = probe.APP
ROOT = APP.parent
CANDIDATE = APP / 'artifacts/paired/exchange.manifest.json'
RESULT = ROOT / 'results/paired-rollback.json'
SCENARIOS = ('route-trap.mjs', 'direct-trap.mjs', 'paired-trap.mjs')
CONTROLS = {
    name: f"export {{args, {name}Control as seed}} from './paired-trap.mjs';\n".encode()
    for name in ('paid', 'killed')
}
DECISION = ('Six named traps rolled back paired swaps on a full book. After KEEP one retry '
            'archived 125 orders, retained nine SOL atoms and committed two fills with 599998 fee atoms. '
            'The 20020000 hold and all five ledger histories stayed unchanged.')
DIAGNOSTICS = ['LOCAL_PAIRED_' + name for name in
               ('COMPACTED', 'SALE', 'PURCHASE', 'RECEIPT', 'COMMITTED', 'KILLED')]
require, sha = probe.require, probe.sha

# These are replacements only in the throwaway copy. Check exact locations
# before either build. A change to a hook site requires a fresh review.
HOOKS = {
    'src/venue/reducer.rs': [
        ('        d.archive.retire(&d.economy, &mut d.replaced_key);',
         '''        d.archive.retire(&d.economy, &mut d.replaced_key);
        if p.partial.as_ref().is_some_and(|(key, _)| key.1 == 41)
            && d.archive.tickets.len() == 125 && d.archive.by_id.len() == 125 {
            cdk_rsx::trap("LOCAL_PAIRED_COMPACTED");
        }'''),
        ('        assert!(d.partial.insert(key, receipt).is_none());',
         '''        assert!(d.partial.insert(key, receipt).is_none());
        if key.1 == 47 && d.archive.tickets.len() == 125
            && d.partial.get(&key).is_some_and(|r| r.last_fill == 2 && r.sold == 1_999_999_991) {
            cdk_rsx::trap("LOCAL_PAIRED_RECEIPT");
        }'''),
    ],
    'src/spot/route/partial.rs': [
        ('        commit_leg(d, i, sale)?;',
         '''        commit_leg(d, i, sale)?;
        if sell.key == 43 && d.books.fills == 1 && d.books.orders[i].fee == 200_199 {
            cdk_rsx::trap("LOCAL_PAIRED_SALE");
        }'''),
        ('        commit_leg(d, i + 1, purchase)?;',
         '''        commit_leg(d, i + 1, purchase)?;
        if sell.key == 45 && d.books.fills == 2 && d.books.orders[i + 1].fee == 199_800 {
            cdk_rsx::trap("LOCAL_PAIRED_PURCHASE");
        }'''),
    ],
    'src/lib.rs': [
        ('    code(runtime::submit(&a))',
         '''    let result = runtime::submit(&a);
    if a.op == 28 && result == 0 {
        let (fills, fees) = runtime::inspect(|d| (d.working_fills(), d.vault[0] + d.treasury[0]));
        if a.key == 49 && (fills, fees) == (2, 599_998) {
            cdk_rsx::trap("LOCAL_PAIRED_COMMITTED");
        }
        if a.key == 51 && (fills, fees) == (0, 0) {
            cdk_rsx::trap("LOCAL_PAIRED_KILLED");
        }
    }
    code(result)'''),
    ],
}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def patches():
    # The route harness takes one exact replacement per file. Compose the
    # individual sites before passing it the old and new complete texts.
    result = {}
    for name, changes in HOOKS.items():
        old = (APP / name).read_bytes().decode()
        require('LOCAL_PAIRED_' not in old, f'hook in application input {name}')
        new = old
        for find, replace in changes:
            require(new.count(find) == 1, f'different hook site in {name}: {find}')
            new = new.replace(find, replace)
        result[name] = (old, new)
    return result


def identity():
    paths = [Path(__file__).resolve(), CHECKS / 'route/probe.py', CHECKS / 'paired/CONTRACT.md',
             ROOT / 'ledger-fixtures/release.json', ROOT / 'ledger-fixtures/pin.mjs',
             *(CHECKS / name for name in SCENARIOS)]
    local = probe.sources(CANDIDATE, APP)
    require(set(HOOKS) | {'build.sh', 'test/ledgers.mjs', 'Cargo.lock'} <= local.keys(),
            'missing release sources')
    wasm = sha(CANDIDATE.with_name('exchange.wasm'))
    require(read(CANDIDATE)['wasmSha256'] == wasm, 'candidate Wasm drift')
    return dict(manifest=sha(CANDIDATE), wasm=wasm, wire=sha(CANDIDATE.with_name('exchange.wire.json')),
                localSources=len(local), inputs={str(p.relative_to(ROOT)): sha(p) for p in paths},
                patched={k: digest(probe.expected(k)) for k in HOOKS},
                wrappers={k: digest(v) for k, v in CONTROLS.items()})


def build():
    out = Path(tempfile.mkdtemp(prefix='paired-rollback.', dir=APP / 'target'))
    print(f'Disposable paired swap fixture in {out}', flush=True)
    fixture = out / 'probe'
    for name in probe.sources(CANDIDATE, APP):
        target = fixture / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(probe.expected(name))
    for kind in ('trap', 'clean'):
        if kind == 'clean':
            for name in HOOKS:
                shutil.copyfile(APP / name, fixture / name)
        subprocess.run(['bash', 'build.sh', 'artifacts/' + kind], cwd=fixture, check=True,
                       env={**os.environ, 'CARGO_NET_OFFLINE': 'true'})
    return out


def observation(paid):
    return dict(key=49 if paid else 51, status=2 if paid else 5, reason=0 if paid else 2,
                retired=125, direct=125, paired=1, commits=1, sold=1_999_999_991 if paid else 0,
                received=200_000_000 if paid else 0, fees=599_998 if paid else 0,
                fills=2 if paid else 0, held=20_020_000, ledgers=5)


def check(data):
    """Recheck the retained input fingerprints and three receipts without scratch files."""
    expected = identity()
    require(data['identity'] == expected and data['diagnostics'] == DIAGNOSTICS,
            'candidate, hooks, scenarios or named diagnostics changed')
    reports = data['reports']
    require(set(reports) == {'trap', *CONTROLS}, 'need KEEP plus both release controls')
    for name, r in reports.items():
        scenario = sha(CHECKS / 'paired-trap.mjs') if name == 'trap' else digest(CONTROLS[name])
        require(r['status'] == 'PASS' and r['scenario']['sha256'] == scenario
                and r['pocketIc']['sha256'] == data['runner'] and r['ticks']['submitted'] > 125,
                f'missing or mismatched {name} result')
    trap = reports['trap']
    stage, = trap['stages']
    flight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and stage['check'] == DECISION and flight['status'] == 'compiler-policy-match'
            and flight['baseline']['compiler'] == flight['candidate']['compiler'],
            'incomplete KEEP checks or compiler mismatch')
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        require(data['builds'][role] == dict(manifest=ref['sha256'], wasm=flight[role]['wasm_sha256'])
                and ref['path'] == flight[role]['manifest'], f'mismatched {role} build')
    require(trap['baseline']['sha256'] != stage['candidate']['sha256']
            and flight['baseline']['wasm_sha256'] not in {expected['wasm'], flight['candidate']['wasm_sha256']},
            'the trap image must differ from both clean images')
    for name in CONTROLS:
        r = reports[name]
        require(r['assertionsPassed'] is True and r['artifact']['sha256'] == expected['manifest']
                and r['installedWasmSha256'] == expected['wasm']
                and data['observations'][name] == observation(name == 'paid')
                and trap['ticks']['submitted'] > r['ticks']['submitted'], f'wrong {name} control')
    print(DECISION, flush=True)


def exercise(out, output):
    instrumented, clean = probe.verify(out, CANDIDATE)
    runner = os.environ.get('POCKET_IC_BIN') or shutil.which('pocket-ic')
    require(runner, 'set POCKET_IC_BIN or install the local PocketIC executable')
    env = {**os.environ, 'POCKET_IC_BIN': runner, 'CARGO_NET_OFFLINE': 'true'}
    if Path('/run/current-system/sw/lib').is_dir():
        env.setdefault('POCKET_IC_LIBRARY_PATH', '/run/current-system/sw/lib')
    run = Path(tempfile.mkdtemp(prefix='run.', dir=out))
    scripts = run / 'verification'
    scripts.mkdir()
    for name in SCENARIOS:
        shutil.copyfile(CHECKS / name, scripts / name)
    for name, wrapper in CONTROLS.items():
        (scripts / f'paired-{name}.mjs').write_bytes(wrapper)
    (run / 'exchange').mkdir()
    (run / 'exchange/test').symlink_to(APP / 'test')
    (run / 'node_modules').symlink_to(APP / 'test/node_modules')
    print(f'Paired rollback reports in {run}', flush=True)
    data = dict(identity=identity(), runner=sha(Path(runner)), diagnostics=DIAGNOSTICS,
                builds={}, reports={}, observations={})
    for role, manifest in [('baseline', instrumented), ('candidate', clean)]:
        data['builds'][role] = dict(manifest=sha(manifest), wasm=sha(manifest.with_name('exchange.wasm')))
    for name in ('trap', *CONTROLS):
        scenario = scripts / f'paired-{name}.mjs'
        path = run / f'{name}.json'
        command = (['upgrade', 'rehearse', '--baseline', instrumented, '--candidate', clean]
                   if name == 'trap' else ['test', '--artifact', CANDIDATE])
        log = run / f'{name}.log'
        with log.open('w') as stream:
            completed = subprocess.run(['cdk-rsx', *command, '--scenario', scenario, '--output', path],
                                       cwd=APP, env=env, stdout=stream, stderr=subprocess.STDOUT)
        text = log.read_text()
        print(text, flush=True)
        completed.check_returncode()
        data['reports'][name] = read(path)
        if name != 'trap':
            result, = [json.loads(line) for line in text.splitlines() if line.startswith('{')]
            data['observations'][name] = result
    for name in SCENARIOS:
        require(sha(scripts / name) == sha(CHECKS / name), f'stale scenario {name}')
    probe.verify(out, CANDIDATE)
    check(data)
    encoded = json.dumps(data, indent=2) + '\n'
    (run / 'verified.json').write_text(encoded)
    output.write_text(encoded)
    print(f'Retained paired rollback evidence in {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=RESULT, help='validate retained evidence only')
    mode.add_argument('--reuse', type=Path, help='revalidate and reuse the disposable source builds')
    parser.add_argument('--output', type=Path, default=RESULT, help='evidence destination after a successful run')
    args = parser.parse_args()
    probe.PATCH = patches()
    if args.check:
        check(read(args.check))
    else:
        identity()
        APP.joinpath('target').mkdir(exist_ok=True)
        exercise(args.reuse.resolve() if args.reuse else build(), args.output)

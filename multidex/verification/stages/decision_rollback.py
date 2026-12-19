#!/usr/bin/env python3
"""Check funded FOK decision rollback on disposable local PocketIC images."""
import argparse
import hashlib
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
CANDIDATE = APP / 'artifacts/stages/exchange.manifest.json'
RESULT = ROOT / 'results/stages-decision-traps.json'
SCRIPT = CHECKS / 'stage-trap.mjs'
CONTROL = b"export {args, control as seed} from './stage-trap.mjs';\n"
DIAGNOSTICS = ['LOCAL_STAGE_' + s for s in ('RELEASE', 'BOOK', 'RECEIPT', 'LISTENER', 'REPLY')]
DECISION = ('Five staged FOK traps preserved both wallets, the hold, both asks, the receipt and '
            'the Rechain tip. After KEEP one decision committed two fills and 30150 fee atoms. '
            'All five ledger histories stayed unchanged.')
OBSERVED = dict(key=317, reserved=20_420_400, orderId=3, gross=20_100_000, takerFee=20_100,
                makerFee=10_050, refunded=300_300, fills=2, decisions=1, ledgers=5)


def caller(seed):
    # Same local test principals as identity(seed) in exchange/test/ledgers.mjs.
    raw = hashlib.sha224(bytes([seed])).digest() + b'\x02'
    return f'cdk_rsx::api::msg_caller() == cdk_rsx::Principal::from_slice(&{list(raw)})'


# All five callers drive exactly the same eligible decision. They select only
# an interruption point, never a customer, book entry, price or action payload.
# The separate test-only read uses an otherwise missing key on one local identity.
# Only the disposable baseline receives it. No change to the Wire descriptor.
RELEASE = '    row.release(&mut base, UNREPRESENTABLE, a.when)?;'
APPLY = '    staging::apply(d, p.changes);'
LISTENER = '        let result = history.dispatch::<VenueLog, _>(&a, &tree, now, |accepted, _| {'
RETURN = '    root::with(|app| app.venue().service_stage(app.history(), api::time()))'
STATUS = '        Ok(status(&d, who, key))'
HOOKS = {
    'src/venue/staging.rs': [
        (RELEASE, RELEASE + '''
    if row.key == 317 && row.reserved == 20_420_400
        && d.economy.user(row.owner).held[0] == row.reserved
        && base.user(row.owner).held[0] == 0 && base.user(row.owner).free[0] == 100_000_000
        && ''' + caller(80) + ''' {
        cdk_rsx::trap("LOCAL_STAGE_RELEASE");
    }'''),
    ],
    'src/venue/reducer.rs': [
        (APPLY, '''    let probe_paid = d.archive.head == 3 && d.economy.working_fills() == 2
        && d.economy.vault[0] + d.economy.treasury[0] == 30_150
        && d.economy.user(1).held[0] == 0 && d.economy.user(1).free[0] == 79_879_900;
    if probe_paid && d.stage_count == 1
        && d.stages.get(&(1,317)).is_some_and(|r| r.status == 1 && r.order_id == 0)
        && ''' + caller(81) + ''' {
        cdk_rsx::trap("LOCAL_STAGE_BOOK");
    }
''' + APPLY + '''
    if probe_paid && d.stage_count == 0 && d.stage_keys.get(&(1,1)) == Some(&317)
        && d.stages.get(&(1,317)).is_some_and(|r| r.status == 2 && r.order_id == 3
            && r.gross == 20_100_000 && r.fee == 20_100)
        && ''' + caller(82) + ''' {
        cdk_rsx::trap("LOCAL_STAGE_RECEIPT");
    }'''),
    ],
    'src/venue/mod.rs': [
        (LISTENER, LISTENER.replace('|accepted, _|', '|accepted, block|') + '''
            if accepted.op == 30 && accepted.key == 317 && ''' + caller(83) + ''' {
                let d = self.memory.read()?;
                let stats = retired::complete(&d.economy, &history)?;
                if stats.next_index == block + 1 && d.stage_count == 0
                    && d.economy.working_fills() == 2 && d.archive.head == 3 {
                    cdk_rsx::trap("LOCAL_STAGE_LISTENER");
                }
            }'''),
    ],
    'src/venue/stage_api.rs': [
        (RETURN, '    let result = ' + RETURN.strip() + ''';
    if result == 0 && ''' + caller(84) + ''' {
        let committed = root::read(|app| {
            let v = app.venue();
            let d = v.memory.read()?;
            let stats = super::retired::complete(&d.economy, &app.history())?;
            Ok(stats.local_records == d.economy.revision && d.stage_count == 0
                && d.economy.working_fills() == 2 && d.archive.head == 3
                && d.stages.get(&(1,317)).is_some_and(|r| r.order_id == 3 && r.status == 2))
        });
        if committed { cdk_rsx::trap("LOCAL_STAGE_REPLY"); }
    }
    result'''),
        (STATUS, '''        if key == u64::MAX && ''' + caller(85) + ''' {
            let stats = super::retired::complete(&d.economy, &app.history())?;
            let tip = stats.phash.expect("nonempty fixture journal");
            return Ok(StageReceipt {
                code: 200, sequence: stats.local_records, ordinal: stats.next_index,
                key: stats.local_bytes, status: d.stage_count,
                gross: u128::from_be_bytes(tip[..16].try_into().unwrap()),
                fee: u128::from_be_bytes(tip[16..].try_into().unwrap()),
                ..Default::default()
            });
        }
''' + STATUS),
    ],
}
paired.CANDIDATE, paired.HOOKS = CANDIDATE, HOOKS


def identity():
    wasm = sha(CANDIDATE.with_name('exchange.wasm'))
    require(read(CANDIDATE)['wasmSha256'] == wasm, 'release Wasm changed')
    sources = probe.sources(CANDIDATE, APP)
    require(set(HOOKS) | {'test/ledgers.mjs', 'Cargo.lock', 'build.sh'} <= sources.keys(),
            'incomplete stages source manifest')
    paths = [HERE, SCRIPT, CHECKS / 'paired/rollback.py', CHECKS / 'route/probe.py',
             CHECKS / 'staging/API.md', CHECKS / 'staging/CONTRACT.md',
             ROOT / 'ledger-fixtures/release.json', ROOT / 'ledger-fixtures/pin.mjs']
    return dict(manifest=sha(CANDIDATE), wasm=wasm, wire=sha(CANDIDATE.with_name('exchange.wire.json')),
                localSources=len(sources), inputs={str(p.relative_to(ROOT)): sha(p) for p in paths},
                patches={name: digest(probe.expected(name)) for name in HOOKS},
                wrapper=digest(CONTROL))


def fingerprint(obj):
    return digest(json.dumps(obj, sort_keys=True, separators=(',', ':')).encode())


def check(data):
    expected = identity()
    require(data['identity'] == expected, 'source, stages hooks or release identity changed')
    require(data['diagnostics'] == DIAGNOSTICS, 'missing named staged decision traps')
    require(data['receiptSha256'] == fingerprint({k: v for k, v in data.items() if k != 'receiptSha256'}),
            'modified receipt')
    require(set(data['reports']) == {'trap', 'control'} and set(data['builds']) == {'baseline', 'candidate'},
            'require one KEEP and one release control')
    trap, control = data['reports']['trap'], data['reports']['control']
    for name, result in data['reports'].items():
        body = SCRIPT.read_bytes() if name == 'trap' else CONTROL
        require(result['status'] == 'PASS' and result['scenario']['sha256'] == digest(body)
                and result['scenario']['bytes'] == len(body)
                and result['pocketIc']['sha256'] == data['runner'] and result['ticks']['submitted'] >= 30,
                f'missing or mismatched {name} result')
    stage, = trap['stages']
    flight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and stage['check'] == DECISION and flight['status'] == 'compiler-policy-match'
            and flight['baseline']['compiler'] == flight['candidate']['compiler'],
            'missing or incompatible KEEP')
    require(trap['ticks']['submitted'] > control['ticks']['submitted'], 'missing trap checks')
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        require(data['builds'][role] == dict(manifest=ref['sha256'], wasm=flight[role]['wasm_sha256'],
                                             wire=expected['wire']) and ref['path'] == flight[role]['manifest'],
                f'mismatched scratch {role}')
    require(trap['baseline']['sha256'] != stage['candidate']['sha256']
            and flight['baseline']['wasm_sha256'] not in {expected['wasm'], flight['candidate']['wasm_sha256']},
            'instrumented Wasm must differ from both clean images')
    require(control['assertionsPassed'] is True and control['artifact']['sha256'] == expected['manifest']
            and control['installedWasmSha256'] == expected['wasm'] and control['artifact']['path'] == str(CANDIDATE),
            'missing unmodified control on stages release')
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
    run = Path(tempfile.mkdtemp(prefix='staged-decision-run.', dir=out))
    scripts = run / 'verification'
    scripts.mkdir()
    helpers = [SCRIPT]
    for p in helpers:
        shutil.copyfile(p, scripts / p.name)
    (scripts / 'stage-control.mjs').write_bytes(CONTROL)
    (run / 'exchange').mkdir()
    (run / 'exchange/test').symlink_to(APP / 'test')
    (run / 'node_modules').symlink_to(APP / 'test/node_modules')
    print(f'Local staged decision rollback reports in {run}', flush=True)
    data = dict(identity=identity(), runner=sha(Path(runner)), diagnostics=DIAGNOSTICS,
                builds={}, reports={}, observations={})
    for role, manifest in [('baseline', test), ('candidate', clean)]:
        data['builds'][role] = dict(manifest=sha(manifest), wasm=sha(manifest.with_name('exchange.wasm')),
                                    wire=sha(manifest.with_name('exchange.wire.json')))
    commands = [('trap', ['upgrade', 'rehearse', '--baseline', test, '--candidate', clean]),
                ('control', ['test', '--artifact', CANDIDATE])]
    for name, command in commands:
        scenario = scripts / f'stage-{name}.mjs'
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
    print(f'Retained staged decision rollback evidence in {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=RESULT, help='validate retained evidence only')
    mode.add_argument('--reuse', type=Path, help='revalidate and reuse the disposable source builds')
    args = parser.parse_args()
    for rel in HOOKS:
        require('LOCAL_STAGE_' not in (APP / rel).read_text(), 'trap in release sources')
    probe.PATCH = paired.patches()
    if args.check:
        check(read(args.check))
    else:
        identity()
        APP.joinpath('target').mkdir(exist_ok=True)
        exercise(args.reuse.resolve() if args.reuse else paired.build(), RESULT)

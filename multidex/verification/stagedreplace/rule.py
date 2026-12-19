#!/usr/bin/env python3
"""Replay R-10 on the staged-replace release with a disposable new tick.

The fixture changes only the immediate replace_order rule. It leaves the
staged successor path alone. The SDK rejects both scratch
images over the release because of compiler path remaps. Test those rejections,
two release KEEP cycles, then the rule change and a second KEEP on matched
scratch images. Never relax the compiler policy or claim release → scratch KEEP.
"""
import argparse
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zlib

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = APP / 'artifacts/staged-replace/exchange.manifest.json'
SCRIPT = CHECKS / 'replace-rule.mjs'
RESULT = ROOT / 'results/staged-replace-rule.json'
SOURCE = 'src/venue/replacement.rs'
spec = importlib.util.spec_from_file_location('rule_probe', CHECKS / 'route/probe.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
require, sha, sources = probe.require, probe.sha, probe.sources


# Admit both *recorded* tags in the decoder and validator, emit 2 for new
# requests, and require a 2 ckUSDC tick only for proposals with tag 2.
def changed():
    data = (APP / SOURCE).read_bytes()
    for before, after in (
        (b'pub(crate) const RULE: u8 = 1;', b'pub(crate) const RULE: u8 = 2;'),
        (b'a.target_price != 1', b'!matches!(a.target_price, 1 | 2)'),
        (b'r.rule != 1', b'!matches!(r.rule, 1 | 2)'),
        (b'    let order = Action {',
         b'    if a.target_price == 2 && a.price % 200_000_000 != 0 { return Err(5); }\n'
         b'    let order = Action {'),
    ):
        require(data.count(before) == 1, f'check changed rule hook {before!r}')
        data = data.replace(before, after)
    return data


def digest(b):
    return hashlib.sha256(b).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def identity():
    files = [HERE, SCRIPT, CHECKS / 'route/probe.py', CHECKS / 'replacement/INTEGRATION.md',
             CHECKS / 'replacementic/Replacement.tla', CHECKS / 'replacementic/summary.json',
             ROOT / 'ledger-fixtures/release.json', ROOT / 'ledger-fixtures/pin.mjs']
    local = sources(BASE, APP)
    require(sha(SCRIPT) == 'c6fb1b776e9d2af32e3415c0fce7de7551b00400d287d3ba16f0612562a301b2'
            and read(BASE)['wasmSha256'] == 'c0cac23f5c4fffd94ddbc406cd402f66f9527b76616b3fec712500217fb43977'
            and local[SOURCE] == '0f7d5f92934f399c72ba90135e6fbd1021fcf39612880fb3f2498da165fef03c',
            'review the R-10 release and test semantics before changing their pins')
    require({SOURCE, 'src/venue/replacement_api.rs', 'src/venue/stage_replace.rs',
             'src/venue/stage_replace_api.rs', 'src/venue/memory/v10.rs', 'src/venue/memory/v11.rs',
             'src/root/memory/v12.rs', 'src/root/memory/v13.rs',
             'src/maker/api.rs', 'Cargo.lock', 'build.sh',
             'test/ledgers.mjs', 'test/chunked.mjs'} <= local.keys(), 'incomplete release inputs')
    return {str(p.relative_to(ROOT)): sha(p) for p in files} | {
        'release': sha(BASE), 'originalRule': local[SOURCE], 'changedRule': digest(changed())}


def build():
    out = Path(tempfile.mkdtemp(prefix='replace-rule.', dir=APP / 'target'))
    print(f'Disposable rule rehearsal in {out}', file=sys.stderr, flush=True)
    fixture = out / 'probe'
    for name in sources(BASE, APP):
        target = fixture / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(APP / name, target)
    for version in ('clean', 'changed'):
        if version == 'changed':
            (fixture / SOURCE).write_bytes(changed())
        with (out / (version + '.log')).open('w') as stream:
            subprocess.run(['bash', 'build.sh', 'artifacts/' + version], cwd=fixture, check=True,
                           stdout=stream, stderr=subprocess.STDOUT,
                           env={**os.environ, 'CARGO_NET_OFFLINE': 'true'})
    return out


def path_for(out, name):
    return BASE if name == 'release' else out / 'probe/artifacts' / name / BASE.name


def file_record(path, data):
    return dict(path=str(path), sha256=digest(data), bytes=len(data))


def receipts(out):
    require(out.parent == APP / 'target' and re.fullmatch(r'replace-rule\.[\w-]{8}', out.name),
            'wrong scratch location')
    result = {}
    for kind in ('release', 'clean', 'changed'):
        manifest = path_for(out, kind)
        for row in read(manifest)['outputs']:
            p = Path(row['path'])
            require(p.parent == manifest.parent and p.resolve() == p
                    and file_record(p, p.read_bytes()) == row, f'wrong {kind} output {p}')
        if kind != 'release':
            # Retain exact SDK manifests and policy inventories, so --check
            # never has to trust a summary or rely on target/ surviving.
            result[kind] = {k: base64.b64encode(zlib.compress(p.read_bytes(), 9)).decode()
                            for k, p in [('manifest', manifest),
                                         ('policy', manifest.with_name('exchange.policies.json'))]}
    return result


def decode(raw):
    dc = zlib.decompressobj()
    try:
        decoded = dc.decompress(base64.b64decode(raw, validate=True), 2_000_000)
    except zlib.error as e:
        raise ValueError('invalid SDK evidence') from e
    require(dc.eof and not dc.unused_data and not dc.unconsumed_tail, 'invalid SDK evidence')
    return decoded


def builds(out, records):
    require(set(records) == {'clean', 'changed'}, 'incomplete compiler control')
    local = sources(BASE, APP)
    release = read(BASE)
    policies = read(BASE.with_name('exchange.policies.json'))
    result = {}
    externals = [s for s in release['sources'] if not Path(s['path']).is_relative_to(APP)]
    for name in ('release', 'clean', 'changed'):
        file = path_for(out, name)
        project = file.parents[2]
        policy = file.with_name('exchange.policies.json')
        if name == 'release':
            raw, inventory = file.read_bytes(), policy.read_bytes()
        else:
            require(set(records[name]) == {'manifest', 'policy'}, 'unknown evidence')
            raw, inventory = [decode(records[name][k]) for k in ('manifest', 'policy')]
        data = json.loads(raw)
        require(all(data[k] == release[k] for k in ('format', 'implementation', 'features',
                                                     'package', 'compiler')), 'wrong SDK build')
        outputs = {Path(row['path']).name: row for row in data['outputs']}
        require(len(outputs) == len(data['outputs']) == len(release['outputs'])
                and outputs[policy.name] == file_record(policy, inventory), 'invalid output inventory')
        for row in release['outputs']:
            key = Path(row['path']).name
            actual = outputs[key]
            require(actual['path'] == str(file.with_name(key)), 'unexpected output directory')
            if name == 'release':
                require(actual == file_record(Path(row['path']), Path(row['path']).read_bytes()),
                        f'release output changed at {key}')
            if key.startswith('exchange.wire') or key.endswith('.memory.json'):
                require(actual['sha256'] == row['sha256'], f'{key} changed')
        require(data['wasmSha256'] == outputs['exchange.wasm']['sha256']
                and data['sourceUnchangedDuringBuild'] is True, 'invalid build')
        observed, external = {}, []
        for src in data['sources']:
            path = Path(src['path'])
            if not path.is_relative_to(project):
                external.append(src)
                continue
            rel = path.relative_to(project)
            require('..' not in rel.parts, 'invalid source path')
            if rel.parts[0] == 'artifacts':
                continue
            key = str(rel)
            require(key in local and key not in observed, f'unexpected source {key}')
            expected = changed() if key == SOURCE and name == 'changed' else (APP / key).read_bytes()
            require(src == file_record(path, expected), f'{name} source mismatch {key}')
            observed[key] = src['sha256']
        require(observed.keys() == local.keys() and external == externals, 'different source closure')
        build, original = data['canonicalBuild'], release['canonicalBuild']
        # The only compiler input difference allowed is the pair of absolute
        # --remap-path-prefix arguments of the scratch workspace.
        for k in ('compatibility', 'target', 'cargo_profile', 'features', 'toolchain', 'runtime',
                  'profile', 'compiler_path', 'library', 'package', 'wasm_tool_sha256'):
            require(build[k] == original[k], f'compiler input differs at {k}')
        require(build['rustflags'] == [flag.replace(str(APP), str(project))
                                      for flag in original['rustflags']], 'different Rust flags')
        compiler, = [e for e in json.loads(inventory)['entries'] if e['scope'].startswith('compiler/')]
        require(json.loads(inventory) == {**policies, 'entries': [compiler, *policies['entries'][1:]]},
                'different SDK or owner policy')
        require(compiler['scope'] == 'compiler/wasm64-unknown-unknown'
                and compiler['identity'] == compiler['raw']
                and compiler['context'] == original['compatibility']['context'], 'different compiler scope')
        result[name] = dict(manifest=file_record(file, raw), wasm=data['wasmSha256'],
                            compiler={k: compiler[k] for k in ('identity', 'raw', 'scope')},
                            remaps=[f for f in build['rustflags'] if f.startswith('--remap-path-prefix=')])
    require(result['clean']['compiler'] == result['changed']['compiler'] != result['release']['compiler']
            and len({b['wasm'] for b in result.values()}) == 3, 'missing distinct images or compiler control')
    return result


def exercise(out):
    # pin.mjs can populate its cache elsewhere. This rehearsal is offline.
    cache = ROOT / 'ledger-fixtures/.cache'
    pins = read(cache.parent / 'release.json')['fileHash']
    for key in ('SHA256SUMS', 'ledger.did', 'ic-icrc1-ledger.wasm.gz', 'source.did', 'reference.wasm.gz'):
        source = {'source.did': 'ledger.did', 'reference.wasm.gz': 'ic-icrc1-ledger.wasm.gz'}.get(key, key)
        require(sha(cache / key) == pins[source], f'need cached pinned ledger input {key}')
    inputs = identity()
    records = receipts(out)
    images = builds(out, records)
    run = Path(tempfile.mkdtemp(prefix='run.', dir=out))
    script = run / 'verification' / SCRIPT.name
    script.parent.mkdir()
    shutil.copyfile(SCRIPT, script)
    (run / 'exchange').mkdir()
    (run / 'exchange/test').symlink_to(APP / 'test')
    (run / 'node_modules').symlink_to(APP / 'test/node_modules')
    print(f'Local KEEP reports in {run}', file=sys.stderr, flush=True)
    env = {**os.environ, 'CARGO_NET_OFFLINE': 'true'}
    env.setdefault('POCKET_IC_BIN', shutil.which('pocket-ic'))
    runner = Path(env['POCKET_IC_BIN']).resolve()
    require(file_record(runner, runner.read_bytes()) == PIC, 'unexpected PocketIC version')
    if Path('/run/current-system/sw/lib').is_dir():
        env.setdefault('POCKET_IC_LIBRARY_PATH', '/run/current-system/sw/lib')
    reports = {}
    for role, (before, after, reject) in CASES.items():
        path = run / (role + '.json')
        candidate = path_for(out, after)
        args = ['--expect-rejection', reject] if reject else ['--candidate', candidate]
        cmd = ['cdk-rsx', 'upgrade', 'rehearse', '--baseline', path_for(out, before),
               '--candidate', candidate, *args, '--scenario', script, '--output', path]
        with path.with_suffix('.log').open('w') as stream:
            subprocess.run(cmd, check=True, cwd=APP, env=env, stdout=stream, stderr=subprocess.STDOUT)
        reports[role] = read(path)
    require(sha(script) == sha(SCRIPT) and inputs == identity() and records == receipts(out),
            'inputs changed during rehearsal')
    report = dict(inputs=inputs, records=records, builds=images, reports=reports,
                  summary=summary(images))
    check(report)
    (run / 'verified.json').write_text(json.dumps(report, indent=2) + '\n')
    return report


CASES = dict(matched=('clean', 'changed', None),
             control=('release', 'release', None),
             pathOnly=('release', 'clean', 'root catalog rejected'),
             cross=('release', 'changed', 'root catalog rejected'))
PIC = dict(bytes=147501120, path='/home/devbox/.local/bin/pocket-ic',
           sha256='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4')
CONTROL = ('Rule 1 retained codes 0 and 6 after funding. The unchanged rule accepted both 5 and 6. '
           'Both clients rejected changed terms.')
CHANGED = ('Rule 1 retained codes 0 and 6 after funding. Rule 2 cancelled and refused 5 with code 5, '
           'then accepted 6. Both clients rejected changed terms.')
REPEAT = ('Repeated KEEP retained four receipts. Both clients replayed exact results. '
          'Alice received 500000 atoms once. Five ledger histories reconciled.')
REJECT = 'Compiler rejection preserved rule 1 success, refusal, payout lock and five ledger histories.'


def summary(images):
    return dict(manifest=images['release']['manifest']['sha256'], wasm=images['release']['wasm'],
                runner=PIC['sha256'], changedWasm=images['changed']['wasm'],
                rule1=[0, 6], rule2=[5, 0], unchanged=[0, 0], payout='500000', ledgers=5)


def flight(before, after):
    def info(image):
        return dict(compiler=image['compiler'], manifest=image['manifest']['path'], wasm_sha256=image['wasm'])

    result = dict(baseline=info(before), candidate=info(after))
    if before['compiler'] == after['compiler']:
        return dict(result, status='compiler-policy-match', next_check=(
            'If the root changed, check that the candidate declares the installed root as a predecessor. '
            'Rehearse KEEP with populated state.'))
    return dict(result, status='compiler-policy-mismatch',
                path_remaps=dict(baseline=before['remaps'], candidate=after['remaps']),
                next_check=('Compare recorded path remaps, Rust flags, pinned toolchains and SDK dependency '
                            'closures. For a path-only change, rebuild the candidate at the original build paths.'))


def observations(detail, changed_rule, rejected, paid):
    """Reconstruct expected receipts independently from the JS decoder."""
    codes = [0, 6] if rejected else [0, 6, 5 if changed_rule else 0, 0]
    decisions = []
    for i, code in enumerate(codes):
        decisions.append(dict(
            code=code, cancelled=True, placed=code == 0, key=str(21+i),
            rule=2 if changed_rule and i >= 2 else 1, old_key=str(11+i), asset=1, side=0,
            amount='100000000', price=str([5, 31, 5, 6][i] * 100_000_000), deadline_ns='0',
            revision=str([14, 15, 17, 18][i]),
            when_ns=str(1_620_328_630_000_000_000 + [47, 53, 157, 163][i])))
    result = dict(detail=detail, decisions=decisions, revision='15' if rejected else '20' if paid else '18',
                  blocks=[4 if rejected else 6 if paid else 5, 2, 2, 2, 2], payout='500000',
                  status=4 if paid else 1, attempts=1 if paid else 0, block='5' if paid else '0')
    return json.dumps(result, separators=(',', ':'))


def check(report):
    """Validate the retained evidence against the current release without scratch files."""
    require(set(report) == {'inputs', 'records', 'builds', 'reports', 'summary'}
            and report['inputs'] == identity() and set(report['reports']) == CASES.keys(),
            'changed inputs or incomplete rule evidence')
    script = Path(report['reports']['control']['scenario']['path'])
    run, out = script.parents[1:3]
    require(out.parent == APP / 'target' and re.fullmatch(r'replace-rule\.[\w-]{8}', out.name)
            and re.fullmatch(r'run\.[\w-]{8}', run.name)
            and script == run / 'verification' / SCRIPT.name, 'wrong scenario location')
    images = builds(out, report['records'])
    require(report['builds'] == images
            and json.dumps(report['summary'], sort_keys=True) == json.dumps(summary(images), sort_keys=True),
            'wrong rule images')
    for role, (before, after, reject) in CASES.items():
        prev, candidate = images[before], images[after]
        first = REJECT if reject else CONTROL if before == after else CHANGED
        stages = []
        for step, text in enumerate([first] if reject else [first, REPEAT], 1):
            stage = dict(step=step, candidate=candidate['manifest'], preflight=flight(prev, candidate),
                         check=observations(text, before != after, reject, step == 2), verified=True)
            if reject:
                reason = report['reports'][role]['stages'][0]['rejection']
                require(reject in reason and digest(reason.encode()) ==
                        '1804a4f4a5db2115b45665d654db119280bf53470fd46f211c843a391b784cc8',
                        'unexpected rejection')
                stage.update(rejection=reason, stableUnchanged=True)
            stages.append(stage)
            prev = candidate
        expected = dict(status='PASS', scenario=file_record(script, SCRIPT.read_bytes()), pocketIc=PIC,
                        baseline=images[before]['manifest'], stages=stages,
                        ticks=dict(submitted=TICKS[role], asynchronous=0, completed=0))
        require(json.dumps(report['reports'][role], sort_keys=True) == json.dumps(expected, sort_keys=True),
                f'wrong {role} KEEP report')
    return summary(images)


TICKS = dict(control=360, matched=378, pathOnly=111, cross=111)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=RESULT, help='validate retained evidence only')
    mode.add_argument('--reuse', type=Path, help='rerun both versions from validated local scratch builds')
    args = parser.parse_args()
    if args.check:
        result = check(read(args.check))
    else:
        identity()
        data = exercise(args.reuse.resolve() if args.reuse else build())
        result = check(data)
        RESULT.write_text(json.dumps(data, indent=2) + '\n')
    print(json.dumps(result, sort_keys=True))

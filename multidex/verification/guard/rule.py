#!/usr/bin/env python3
"""Exercise R-10 on the local guard build and two disposable PocketIC images.

Rule 2 is the real price review. Only the scratch image may issue rule 3,
which requires a two-ckUSDC tick on new immediate replacements before activation.
A rule 1 success and a rule 1 refusal must still replay, including after funding.
The separate guard KEEP scenario exercises the actual activation transition.
"""
import argparse
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = APP / 'artifacts/guard/exchange.manifest.json'
SCRIPT = CHECKS / 'replace-rule.mjs'
RESULT = ROOT / 'results/guard-rule.json'
HARNESS = CHECKS / 'stagedreplace/rule.py'
SOURCE = 'src/venue/replacement.rs'
MAKER = 'src/maker/api.rs'

# Keep the historical wrapper and JS scenario immutable. Use a private copy
# of the verifier module so a baseline verifier in this process stays intact.
if sha256(HARNESS.read_bytes()).hexdigest() != '8a63a3e39f39fd037b930672625d2625a615950395b37bfcdc7d31fe485751f1':
    raise ValueError('review the R-10 harness change')
spec = importlib.util.spec_from_file_location('guard_rule_harness', HARNESS)
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
h.BASE = BASE
require, sha, sources, read = h.require, h.sha, h.sources, h.read
file_record, path_for, decode = h.file_record, h.path_for, h.decode
CASES, TICKS, PIC = h.CASES, h.TICKS, h.PIC
CONTROL, REPEAT, REJECT, flight = h.CONTROL, h.REPEAT, h.REJECT, h.flight
CHANGED = h.CHANGED.replace('Rule 2', 'Rule 3')
original_observations = h.observations

# Restrict the disposable rule to immediate replacements. Keep the staged
# admission and its validation exactly as shipped. Only legacy replay through
# replace_order accepts the additional tag. Guarded methods still require 2.
HOOKS = {
    SOURCE: [
        ('pub(crate) const RULE: u8 = 1;', 'pub(crate) const RULE: u8 = 3;'),
        ('!matches!(a.target_price, 1 | 2)', '!matches!(a.target_price, 1 | 2 | 3)'),
        ('(a.target_price == 1) != (a.target_amount == 0)',
         'matches!(a.target_price, 1 | 3) != (a.target_amount == 0)'),
        ('!valid_decision(d, (owner, key), r.revision, r.rule, r.code)',
         '!valid_decision(d, (owner, key), r.revision, if r.rule == 3 { 1 } else { r.rule }, r.code)'),
        ('    guard::admit(a)?;',
         '    guard::admit(a)?;\n'
         '    if a.target_price == 3 && a.price % 200_000_000 != 0 { return Err(5); }'),
    ],
    MAKER: [('r.rule != 1', '!matches!(r.rule, 1 | 3)')],
}


def changed(source=SOURCE):
    body = (APP / source).read_text()
    for before, after in HOOKS[source]:
        require(body.count(before) == 1, f'review R-10 hook {source} {before!r}')
        body = body.replace(before, after)
    return body.encode()


def scenario():
    require(sha(SCRIPT) == 'c6fb1b776e9d2af32e3415c0fce7de7551b00400d287d3ba16f0612562a301b2',
            'review R-10 scenario')
    script = SCRIPT.read_text()
    for before, after, count in [('disposable rule 2', 'disposable rule 3', 1),
                                 ('changed ? 2 : 1', 'changed ? 3 : 1', 2),
                                 ('Rule 2 cancelled', 'Rule 3 cancelled', 1)]:
        require(script.count(before) == count, f'review R-10 tag {before!r}')
        script = script.replace(before, after)
    return script.encode()


def identity():
    files = [HERE, HARNESS, SCRIPT, CHECKS / 'route/probe.py', CHECKS / 'replacement/INTEGRATION.md',
             CHECKS / 'replacementic/Replacement.tla', CHECKS / 'replacementic/summary.json',
             ROOT / 'ledger-fixtures/release.json', ROOT / 'ledger-fixtures/pin.mjs']
    local = sources(BASE, APP)
    require(set(HOOKS) | {'src/venue/replacement_api.rs', 'src/venue/stage_replace.rs',
                          'src/venue/stage_replace_api.rs', 'src/venue/memory/v12.rs',
                          'src/root/memory/v14.rs', 'src/venue/guard.rs', 'src/venue/guard/math.rs',
                          'Cargo.lock', 'build.sh', 'test/ledgers.mjs', 'test/chunked.mjs'}
            <= local.keys(), 'incomplete v14 release inputs')
    return {str(p.relative_to(ROOT)): sha(p) for p in files} | {
        'release': sha(BASE), 'scenario': h.digest(scenario()),
        'originalRule': local[SOURCE], 'changedRule': h.digest(changed()),
        'originalMaker': local[MAKER], 'changedMaker': h.digest(changed(MAKER))}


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
            for key in HOOKS:
                (fixture / key).write_bytes(changed(key))
        with (out / (version + '.log')).open('w') as stream:
            subprocess.run(['bash', 'build.sh', 'artifacts/' + version], cwd=fixture, check=True,
                           stdout=stream, stderr=subprocess.STDOUT,
                           env={**os.environ, 'CARGO_NET_OFFLINE': 'true'})
    return out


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
            expected = changed(key) if key in HOOKS and name == 'changed' else (APP / key).read_bytes()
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


def observations(detail, changed_rule, rejected, paid):
    # Only the two newly accepted actions in the matched scratch run have tag 3.
    expected = json.loads(original_observations(detail, changed_rule, rejected, paid))
    if changed_rule and not rejected:
        for receipt in expected['decisions'][2:]:
            receipt['rule'] = 3
    return json.dumps(expected, separators=(',', ':'))


def summary(images):
    return dict(manifest=images['release']['manifest']['sha256'], wasm=images['release']['wasm'],
                runner=PIC['sha256'], changedWasm=images['changed']['wasm'],
                rule1=[0, 6], rule3=[5, 0], unchanged=[0, 0], payout='500000', ledgers=5)


# Reuse both compiler controls, the cache and runner pins, and the complete
# expected-report comparison. The scenario copy always lives outside exchange.
h.identity, h.builds, h.CHANGED = identity, builds, CHANGED
h.observations, h.summary = observations, summary


def run(method, arg):
    with tempfile.TemporaryDirectory(prefix='guard-rule.') as work:
        script = Path(work) / SCRIPT.name
        script.write_bytes(scenario())
        h.SCRIPT = script
        try:
            return method(arg)
        finally:
            h.SCRIPT = SCRIPT


def check(report):
    return run(h.check, report)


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
        data = run(h.exercise, args.reuse.resolve() if args.reuse else build())
        result = check(data)
        RESULT.write_text(json.dumps(data, indent=2) + '\n')
    print(json.dumps(result, sort_keys=True))

#!/usr/bin/env python3
"""Replay the paired-swap interruption checks on the local v14 price-guard build."""
import importlib.util
from pathlib import Path
from runpy import run_path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = CHECKS / 'closure/rollback.py'
CANDIDATE = APP / 'artifacts/guard/exchange.manifest.json'
RESTAGE = CHECKS / 'stagedreplace/restage_rollback.py'


def runner_for(kind):
    # Load a private copy. Historical runners, fixture sources, release
    # artifacts and their reports continue to refer to their original builds.
    spec = importlib.util.spec_from_file_location('guard_probe', BASE)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    runner.HERE, runner.CANDIDATE = HERE, CANDIDATE
    runner.PROBES = {k: (src, 'guard-' + name.removeprefix('closure-'))
                     for k, (src, name) in runner.PROBES.items()}
    for name in ('pool', 'replace', 'restage', 'guarded'):
        runner.PROBES[name] = ('stages/decision_rollback.py', f'guard-{name}-traps.json')

    adapters = {**runner.ADAPTERS, 'seal': 'closure/seal_rollback.py',
                'pool': 'pools/pool_rollback.py', 'replace': 'replacements/replace_rollback.py',
                'restage': 'stagedreplace/restage_rollback.py', 'guarded': 'guard/guarded_rollback.py'}
    runner.ADAPTERS = {}
    files = [BASE, HERE.with_name('PLAN.md')]
    for rel in ('pools/rollback.py', 'replacements/rollback.py', 'stagedreplace/rollback.py',
                'priceadmission/model/PriceAdmission.tla', 'priceadmission/model/summary.json'):
        files.append(CHECKS / rel)
    adapt = None
    if kind in adapters:
        file = CHECKS / adapters[kind]
        files.append(file)
        adapt = run_path(str(file))['adapt']
    if kind == 'pool':
        files.extend(CHECKS / name for name in ('poolfunding/PoolFunding.tla',
                                               'poolbounds/check.py', 'poolbounds/summary.json'))
    if kind == 'replace':
        files.extend(CHECKS / name for name in ('replacement/INTEGRATION.md',
                                               'replacementic/Replacement.tla',
                                               'replacementic/summary.json'))
    if kind == 'guarded':
        files.append(RESTAGE)
    if kind in ('restage', 'guarded'):
        files.extend(RESTAGE.parent / name for name in ('REFERENCE.md', 'model/StageReplace.tla',
                                                       'model/summary.json', 'model/slots.py'))

    def apply(harness):
        if adapt:
            adapt(harness)
        if kind in ('restage', 'guarded'):
            # Both test observers see a v12 venue. Keep the v11 observer
            # untouched and require the expected old count exactly once.
            observer, = harness.HOOKS['src/venue/stage_api.rs']
            target, patch = observer
            old = 'let mut counts = [0u32; 13];'
            harness.require(patch.count(old) == 1, 'staged replacement observer changed')
            harness.HOOKS['src/venue/stage_api.rs'] = [
                (target, patch.replace(old, 'let mut counts = [0u32; 27];'))]
        original = harness.identity

        def identity():
            evidence = original()
            local = harness if kind == 'paired' else harness.paired
            sources = local.probe.sources(CANDIDATE, APP)
            required = {
                'src/root/memory/v14.rs', 'src/venue/memory/v12.rs',
                'src/venue/guard.rs', 'src/venue/guard/api.rs', 'src/venue/guard/math.rs',
                'src/venue/guard/orders.rs', 'src/spot/query/guard.rs', 'src/venue/retired.rs',
                'src/root/memory/v13.rs', 'src/venue/memory/v11.rs',
                'src/venue/stage_replace.rs', 'src/venue/staging/replace.rs',
                'src/venue/staging.rs', 'src/venue/release.rs',
                'src/root/memory/v12.rs', 'src/venue/memory/v10.rs',
                'src/root/memory/v11.rs', 'src/venue/memory/v9.rs',
                'src/venue/pool.rs', 'src/venue/pool_api.rs', 'src/venue/reducer.rs',
                'src/venue/mod.rs', 'src/history.rs', 'src/venue/replacement.rs', 'src/maker/api.rs'}
            local.require(required <= sources.keys(),
                          f'missing guard inputs {sorted(required - sources.keys())}')
            for path in files:
                evidence['inputs'][str(path.relative_to(ROOT))] = local.sha(path)
            return evidence

        harness.identity = identity

    return runner, apply


def run(description, kind='paired'):
    runner, apply = runner_for(kind)
    runner.run(description, kind, apply)


if __name__ == '__main__':
    run(__doc__)

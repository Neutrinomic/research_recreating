#!/usr/bin/env python3
"""Replay local paired-swap controls with staged replacement receipts."""
import importlib.util
from pathlib import Path
from runpy import run_path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = CHECKS / 'closure/rollback.py'
CANDIDATE = APP / 'artifacts/staged-replace/exchange.manifest.json'


def run(description, kind='paired', adapt=None):
    # Reuse the reviewed scenarios without changing any prior adapter, build,
    # check, or receipt. Every probe uses two new disposable local images.
    spec = importlib.util.spec_from_file_location('staged_replace_probe', BASE)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    runner.HERE, runner.CANDIDATE = HERE, CANDIDATE
    runner.PROBES = {k: (src, 'staged-replace-' + name.removeprefix('closure-'))
                     for k, (src, name) in runner.PROBES.items()}
    for name in ('pool', 'replace', 'restage'):
        runner.PROBES[name] = ('stages/decision_rollback.py', f'staged-replace-{name}-traps.json')

    adapters = {**runner.ADAPTERS, 'seal': 'closure/seal_rollback.py',
                'pool': 'pools/pool_rollback.py', 'replace': 'replacements/replace_rollback.py'}
    runner.ADAPTERS = {}
    files = [BASE, CHECKS / 'pools/rollback.py', CHECKS / 'replacements/rollback.py']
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
    if kind == 'restage':
        files.extend(HERE.parent / name for name in ('REFERENCE.md', 'model/StageReplace.tla',
                                                    'model/summary.json', 'model/slots.py'))

    def apply(harness):
        if adapt:
            adapt(harness)
        original = harness.identity

        def identity():
            evidence = original()
            local = harness if kind == 'paired' else harness.paired
            sources = local.probe.sources(CANDIDATE, APP)
            local.require({'src/root/memory/v13.rs', 'src/venue/memory/v11.rs',
                           'src/venue/stage_replace.rs', 'src/venue/staging/replace.rs',
                           'src/venue/staging.rs', 'src/venue/release.rs',
                           'src/root/memory/v12.rs', 'src/venue/memory/v10.rs',
                           'src/root/memory/v11.rs', 'src/venue/memory/v9.rs',
                           'src/venue/pool.rs', 'src/venue/pool_api.rs', 'src/venue/reducer.rs',
                           'src/venue/mod.rs', 'src/history.rs', 'src/venue/replacement.rs',
                           'src/maker/api.rs'} <= sources.keys(),
                          'missing staged replacement, immediate replacement or pool funding source inputs')
            for path in files:
                evidence['inputs'][str(path.relative_to(ROOT))] = local.sha(path)
            return evidence

        harness.identity = identity

    runner.run(description, kind, apply)


if __name__ == '__main__':
    run(__doc__)

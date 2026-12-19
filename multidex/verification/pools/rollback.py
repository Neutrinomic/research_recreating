#!/usr/bin/env python3
"""Replay the paired-swap controls with the local pool funding candidate."""
import importlib.util
from pathlib import Path
from runpy import run_path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = CHECKS / 'closure/rollback.py'
CANDIDATE = APP / 'artifacts/pools/exchange.manifest.json'


def run(description, kind='paired', adapt=None):
    # Reuse the prior family's adapter and identity checks in a private module.
    # Its historical files and release paths remain untouched.
    spec = importlib.util.spec_from_file_location('pool_probe', BASE)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    runner.HERE, runner.CANDIDATE = HERE, CANDIDATE
    runner.PROBES = {k: (src, 'pools-' + name.removeprefix('closure-'))
                     for k, (src, name) in runner.PROBES.items()}
    runner.PROBES['pool'] = ('stages/decision_rollback.py', 'pools-pool-traps.json')

    # Compose the earlier adapters before adding this build's input checks.
    adapters = {**runner.ADAPTERS, 'seal': 'closure/seal_rollback.py'}
    runner.ADAPTERS = {}
    files = [BASE]
    if kind in adapters:
        file = CHECKS / adapters[kind]
        files.append(file)
        adapt = run_path(str(file))['adapt']
    if kind == 'pool':
        files.extend(CHECKS / name for name in ('poolfunding/PoolFunding.tla',
                                               'poolbounds/check.py', 'poolbounds/summary.json'))

    def apply(harness):
        if adapt:
            adapt(harness)
        original = harness.identity

        def identity():
            evidence = original()
            local = harness if kind == 'paired' else harness.paired
            sources = local.probe.sources(CANDIDATE, APP)
            local.require({'src/root/memory/v11.rs', 'src/venue/memory/v9.rs',
                           'src/venue/pool.rs', 'src/venue/pool_api.rs', 'src/venue/reducer.rs',
                           'src/venue/mod.rs', 'src/history.rs'} <= sources.keys(),
                          'missing pool funding source inputs')
            for path in files:
                evidence['inputs'][str(path.relative_to(ROOT))] = local.sha(path)
            return evidence

        harness.identity = identity

    runner.run(description, kind, apply)


if __name__ == '__main__':
    run(__doc__)

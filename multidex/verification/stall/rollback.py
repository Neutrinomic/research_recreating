#!/usr/bin/env python3
"""Replay the local paired-swap controls with the stall candidate."""
import importlib.util
from pathlib import Path
from runpy import run_path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = CHECKS / 'handles' / 'rollback.py'
CANDIDATE = APP / 'artifacts/stall/exchange.manifest.json'
PROBES = {
    'paired': ('paired/rollback.py', 'stall-rollback.json'),
    'price': ('marks/price_rollback.py', 'stall-price-traps.json'),
    'stage': ('stages/decision_rollback.py', 'stall-stage-traps.json'),
    'decision': ('stages/decision_rollback.py', 'stall-decision-traps.json'),
    'cancel': ('stages/decision_rollback.py', 'stall-cancel-traps.json'),
    'timeout': ('stages/decision_rollback.py', 'stall-timeout-traps.json'),
}


def run(description, kind='paired', adapt=None):
    # Load a private copy. Keep the historical controls and reports pinned
    # to their own builds. Only the local scratch images receive test hooks.
    spec = importlib.util.spec_from_file_location('stall_probe', BASE)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    runner.HERE, runner.CANDIDATE, runner.PROBES = HERE, CANDIDATE, PROBES
    files = [BASE]
    if kind == 'cancel':
        path = CHECKS / 'handles/cancel_rollback.py'
        files.append(path)
        adapt = run_path(str(path))['adapt']
    if kind == 'decision':
        adapt = run_path(str(CHECKS / 'limits/decision_rollback.py'))['adapt']
    if kind == 'timeout':
        files.append(CHECKS / 'timeoutpolicy/TimeoutPolicy.tla')

    def apply(harness):
        if adapt:
            adapt(harness)
        original = harness.identity

        def identity():
            evidence = original()
            local = harness if kind == 'paired' else harness.paired
            sources = local.probe.sources(CANDIDATE, APP)
            local.require({'src/venue/stall.rs', 'src/venue/release.rs', 'src/venue/timer.rs'}
                          <= sources.keys(), 'missing stall release sources')
            for path in files:
                evidence['inputs'][str(path.relative_to(ROOT))] = local.sha(path)
            return evidence

        harness.identity = identity

    runner.run(description, kind, apply)


if __name__ == '__main__':
    run(__doc__)

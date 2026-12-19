#!/usr/bin/env python3
"""Replay the local paired-swap controls with the order recovery candidate."""
import importlib.util
from pathlib import Path
from runpy import run_path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
BASE = CHECKS / 'handles' / 'rollback.py'
CANDIDATE = APP / 'artifacts/closure/exchange.manifest.json'
PROBES = {
    'paired': ('paired/rollback.py', 'closure-rollback.json'),
    'price': ('marks/price_rollback.py', 'closure-price-traps.json'),
    'stage': ('stages/decision_rollback.py', 'closure-stage-traps.json'),
    'decision': ('stages/decision_rollback.py', 'closure-decision-traps.json'),
    'cancel': ('stages/decision_rollback.py', 'closure-cancel-traps.json'),
    'timeout': ('stages/decision_rollback.py', 'closure-timeout-traps.json'),
    'seal': ('stages/decision_rollback.py', 'closure-seal-traps.json'),
}
ADAPTERS = {
    'cancel': 'handles/cancel_rollback.py',
    'decision': 'limits/decision_rollback.py',
    'timeout': 'stall/timeout_rollback.py',
}


def run(description, kind='paired', adapt=None):
    # Load a private copy. Keep the historical controls and reports pinned
    # to their own builds. Only the local scratch images receive test hooks.
    spec = importlib.util.spec_from_file_location('closure_probe', BASE)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    runner.HERE, runner.CANDIDATE, runner.PROBES = HERE, CANDIDATE, PROBES
    files = [BASE]
    if kind in ADAPTERS:
        path = CHECKS / ADAPTERS[kind]
        files.append(path)
        adapt = run_path(str(path))['adapt']
    if kind == 'timeout':
        files.append(CHECKS / 'timeoutpolicy/TimeoutPolicy.tla')
    if kind == 'seal':
        files.append(CHECKS / 'admission/Admission.tla')

    def apply(harness):
        if adapt:
            adapt(harness)
        original = harness.identity

        def identity():
            evidence = original()
            local = harness if kind == 'paired' else harness.paired
            sources = local.probe.sources(CANDIDATE, APP)
            local.require({'src/root/memory/v10.rs', 'src/venue/memory/v8.rs',
                           'src/venue/seal.rs', 'src/venue/seal_api.rs', 'src/spot/query/recovery.rs',
                           'src/venue/stall.rs', 'src/venue/release.rs', 'src/venue/timer.rs'}
                          <= sources.keys(), 'missing order recovery inputs')
            for path in files:
                evidence['inputs'][str(path.relative_to(ROOT))] = local.sha(path)
            return evidence

        harness.identity = identity

    runner.run(description, kind, apply)


if __name__ == '__main__':
    run(__doc__)

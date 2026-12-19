#!/usr/bin/env python3
"""Rehearse the paired-swap rollback controls on the local single-order cancellation build."""
import argparse
import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
CANDIDATE = APP / 'artifacts/handles/exchange.manifest.json'
PROBES = {
    'paired': ('paired/rollback.py', 'handles-rollback.json'),
    'price': ('marks/price_rollback.py', 'handles-price-traps.json'),
    'stage': ('stages/decision_rollback.py', 'handles-stage-traps.json'),
    'cancel': ('stages/decision_rollback.py', 'handles-cancel-traps.json'),
    'decision': ('stages/decision_rollback.py', 'handles-decision-traps.json'),
}


def load(kind):
    # Keep every change private to this process. Historical checkers and
    # reports must still refer to their own releases and scenarios.
    spec = importlib.util.spec_from_file_location('handles_probe', CHECKS / PROBES[kind][0])
    harness = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(harness)
    return harness


def configure(harness, kind):
    paired = harness if kind == 'paired' else harness.paired
    paired.CANDIDATE = harness.CANDIDATE = CANDIDATE
    paired.probe.PATCH = paired.patches()
    manifest = paired.read(CANDIDATE)
    sources = paired.probe.sources(CANDIDATE, APP)
    paired.require({'src/root/memory/v9.rs', 'src/venue/memory/v7.rs', 'src/venue/stage_api.rs',
                    'src/venue/staging.rs', 'src/venue/handles.rs'} <= sources.keys(), 'missing staged-limit source inputs')
    for path in paired.HOOKS:
        body = (APP / path).read_text()
        paired.require(all(tag not in body for tag in harness.DIAGNOSTICS), f'test hook in {path}')

    def output(name):
        path = CANDIDATE.with_name(name)
        row, = [r for r in manifest['outputs'] if Path(r['path']).name == name]
        paired.require(row['sha256'] == paired.sha(path) and row['bytes'] == path.stat().st_size,
                       f'wrong handles output {name}')
        return row['sha256']

    hashes = dict(manifest=paired.sha(CANDIDATE), wasm=output('exchange.wasm'),
                  wire=output('exchange.wire.json'))
    paired.require(hashes['wasm'] == manifest['wasmSha256'], 'wrong handles Wasm')
    if kind == 'price':
        harness.MANIFEST = hashes['manifest']
        harness.WASM = hashes['wasm']
        harness.WIRE = hashes['wire']

    original = harness.identity
    adapters = [HERE]
    if kind != 'paired':
        adapters.append(HERE.with_name(kind + '_rollback.py'))
    if kind == 'cancel':
        adapters.extend(CHECKS / 'orderhandles' / name for name in ('INTEGRATION.md', 'OrderHandles.tla'))
    if kind == 'decision':
        adapters.append(CHECKS / 'limits/decision_rollback.py')
        adapters.extend(CHECKS / 'stagerest' / name for name in ('INTEGRATION.md', 'StageRest.tla'))

    def identity():
        evidence = original()
        paired.require(all(evidence[k] == v for k, v in hashes.items()), 'handles release changed')
        for path in adapters:
            evidence['inputs'][str(path.relative_to(ROOT))] = paired.sha(path)
        return evidence

    harness.identity = identity
    return paired


def run(description, kind='paired', adapt=None):
    result = ROOT / 'results' / PROBES[kind][1]
    parser = argparse.ArgumentParser(description=description)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=result, help='validate saved evidence only')
    mode.add_argument('--reuse', type=Path, help='verify and reuse disposable source builds')
    args = parser.parse_args()
    harness = load(kind)
    if adapt:
        adapt(harness)
    paired = configure(harness, kind)
    if args.check:
        harness.check(paired.read(args.check))
        return
    harness.identity()
    (APP / 'target').mkdir(exist_ok=True)
    if args.reuse:
        out = args.reuse.resolve()
        paired.require(out.is_relative_to(APP / 'target'), 'reuse only a local scratch build')
    else:
        out = paired.build()
    harness.exercise(out, result)


if __name__ == '__main__':
    run(__doc__)

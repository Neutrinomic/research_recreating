#!/usr/bin/env python3
"""Repeat the six paired-swap traps and two clean controls on local stages."""
import argparse
import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve()
CHECKS = HERE.parents[1]
ROOT = CHECKS.parent
APP = ROOT / 'exchange'
CANDIDATE = APP / 'artifacts/stages/exchange.manifest.json'


def load_harness(path):
    # Configure private module instances. The historical probes and their
    # retained receipts continue to refer to their original releases.
    spec = importlib.util.spec_from_file_location('stages_probe', CHECKS / path)
    harness = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(harness)
    return harness


def configure(harness, *, prices):
    paired = harness.paired if prices else harness
    paired.CANDIDATE = harness.CANDIDATE = CANDIDATE
    paired.probe.PATCH = paired.patches()
    manifest = paired.read(CANDIDATE)
    sources = paired.probe.sources(CANDIDATE, APP)
    paired.require({'src/root/memory/v8.rs', 'src/venue/memory/v6.rs', 'src/venue/stage_api.rs',
                    'src/venue/staging.rs'} <= sources.keys(), 'expected the stages exchange sources')

    def output(name):
        path = CANDIDATE.with_name(name)
        row, = [r for r in manifest['outputs'] if Path(r['path']).name == name]
        paired.require(row['sha256'] == paired.sha(path) and row['bytes'] == path.stat().st_size,
                       f'wrong stages output {name}')
        return row['sha256']

    # Bind the price harness to the reviewed candidate in this process.
    # Its --check compares all three hashes with the retained identity.
    hashes = dict(manifest=paired.sha(CANDIDATE), wasm=output('exchange.wasm'),
                  wire=output('exchange.wire.json'))
    paired.require(hashes['wasm'] == manifest['wasmSha256'], 'wrong stages Wasm')
    if prices:
        harness.MANIFEST = hashes['manifest']
        harness.WASM = hashes['wasm']
        harness.WIRE = hashes['wire']

    original = harness.identity
    adapters = [HERE, HERE.with_name('price_rollback.py')] if prices else [HERE]

    def identity():
        evidence = original()
        paired.require(all(evidence[k] == v for k, v in hashes.items()), 'stages release changed')
        for path in adapters:
            evidence['inputs'][str(path.relative_to(ROOT))] = paired.sha(path)
        return evidence

    harness.identity = identity
    return paired


def run(description, *, prices=False):
    result = ROOT / 'results' / ('stages-price-traps.json' if prices else 'stages-rollback.json')
    parser = argparse.ArgumentParser(description=description)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=result, help='validate saved evidence only')
    mode.add_argument('--reuse', type=Path, help='verify and reuse the disposable source builds')
    args = parser.parse_args()
    harness = load_harness('marks/price_rollback.py' if prices else 'paired/rollback.py')
    paired = configure(harness, prices=prices)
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

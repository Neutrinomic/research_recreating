#!/usr/bin/env python3
"""Replay the reviewed two-leg rollback experiment on the price-enabled exchange."""
import argparse
import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('paired', HERE.parents[1] / 'paired/rollback.py')
paired = importlib.util.module_from_spec(spec)
spec.loader.exec_module(paired)
paired.CANDIDATE = paired.APP / 'artifacts/marks/exchange.manifest.json'
result = paired.ROOT / 'results/marks-rollback.json'
original = paired.identity


def identity():
    evidence = original()
    evidence['inputs'][str(HERE.relative_to(paired.ROOT))] = paired.sha(HERE)
    return evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', type=Path, nargs='?', const=result)
    mode.add_argument('--reuse', type=Path)
    parser.add_argument('--output', type=Path, default=result)
    args = parser.parse_args()
    paired.identity = identity
    paired.probe.PATCH = paired.patches()
    if args.check:
        paired.check(paired.read(args.check))
        return
    identity()
    paired.APP.joinpath('target').mkdir(exist_ok=True)
    paired.exercise(args.reuse.resolve() if args.reuse else paired.build(), args.output)


if __name__ == '__main__':
    main()

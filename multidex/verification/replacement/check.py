"""Verify retained local upgrade evidence against both release manifests."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1] / 'exchange'
VERSIONS = {
    'closure': ('3a2ee6a6726461429682c11aaf0dd2a77ee0f0b93022a050dc1056b2136469db',
                'c9a9537f1dbde954f54758941517c765fe64d6d20deeb6cce1bc781e49fa204a'),
    'pools': ('24637bb1732a87c42b14e75160286cdd7de45ea37fd569e4d2cabb0ebe10257f',
              '4a24289f40e777c57a2ffbc0445816e76585140aab0216ae95bef72885165a9f'),
}
CHECKS = [
    'Changed KEEP retained two cancellations. A 25 ckUSDC credit did not revive either bid. '
    'Unadmitted key 14 became order 129. Failed successor key 22 remained available to a new pool.',
    'Repeated KEEP retained the archived parents, successor gap and live bid. Both clients agreed. '
    'Alice received 0.5 ckUSDC once. Five ledger histories reconciled.',
]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def check(report):
    scenario = HERE / 'keep.mjs'
    require(report['status'] == 'PASS' and report['scenario']['bytes'] == scenario.stat().st_size
            and report['scenario']['sha256'] == digest(scenario), 'scenario mismatch')
    require(report['pocketIc']['sha256'] == '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4',
            'unreviewed simulator')
    for version, (manifest, wasm) in VERSIONS.items():
        folder = APP / 'artifacts' / version
        require(digest(folder / 'exchange.manifest.json') == manifest and digest(folder / 'exchange.wasm') == wasm,
                f'different {version} release')
    require(report['ticks'] == {'submitted': 251, 'asynchronous': 0, 'completed': 0}, 'submission count')
    previous = report['baseline']
    require(previous['sha256'] == VERSIONS['closure'][0], 'baseline mismatch')
    require(len(report['stages']) == 2, 'missing KEEP stage')
    for i, stage in enumerate(report['stages']):
        flight = stage['preflight']
        require(stage['step'] == i + 1 and stage['verified'] is True and stage['check'] == CHECKS[i]
                and flight['status'] == 'compiler-policy-match', f'incomplete stage {i + 1}')
        for role, ref, version in [('baseline', previous, 'closure' if i == 0 else 'pools'),
                                   ('candidate', stage['candidate'], 'pools')]:
            manifest, wasm = VERSIONS[version]
            require(ref['sha256'] == manifest and ref['path'] == flight[role]['manifest']
                    and flight[role]['wasm_sha256'] == wasm, f'unexpected {version} image')
        previous = stage['candidate']


def controls(report):
    for path in [
        ('scenario', 'sha256'),
        ('ticks', 'submitted'),
        ('baseline', 'sha256'),
        ('stages', 0, 'preflight', 'candidate', 'wasm_sha256'),
        ('stages', 1, 'check'),
        ('stages', 1, 'verified'),
    ]:
        changed = deepcopy(report)
        row = changed
        for field in path[:-1]:
            row = row[field]
        row[path[-1]] = False
        try:
            check(changed)
        except ValueError:
            continue
        raise AssertionError(f'accepted changed receipt at {path}')


if __name__ == '__main__':
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / 'keep.json'
    report = json.loads(source.read_text())
    check(report)
    controls(report)
    print('Local R-10 characterization matched. Six altered reports rejected. Typed refusal replay remains missing.')

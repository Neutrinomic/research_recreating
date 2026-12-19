#!/usr/bin/env python3
"""Check the frozen local pools evidence without invoking a compiler or installing a canister."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'verification'))
import receipts

RELEASE = '8b7ad20d500abd454fc7bb58b2b3334872d8addd0d3abd2fb5d4f7179c145bf2'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def checked(name, digest):
    data = (ROOT / name).read_bytes()
    require(sha256(data).hexdigest() == digest, f'Unexpected file digest for {name}')
    return data


def review(current):
    r = json.loads(checked('results/pools-release.json', RELEASE))
    files = r['verificationFiles']
    cases = json.loads(checked('results/pools-cases.json', r['localReview']['sha256']))
    manifest = json.loads(checked(cases['manifest'], r['manifest']))
    checked(Path(cases['manifest']).with_name('exchange.wasm'), r['wasm'])
    checked('results/pools-workload.json', r['profileSummary'])
    checked('results/pools-quota.json', r['poolQuota']['sha256'])
    require(r['localReview']['sameRun'] and r['manifest'] == cases['manifestSha256']
            and r['wasm'] == cases['wasm'] == manifest['wasmSha256'], 'Mixed run identities')
    inventory = dict(receipts.inventory(r))
    receipts.verify(ROOT / 'results/pools-evidence.tar.gz', inventory)
    for name, row in cases['reports'].items():
        require(inventory[f'installed/{name}.json'] == row['receiptSha256']
                and r['installed'][name]['scenarioSha256'] == row['sourceSha256'],
                f'Unmatched reviewed case {name}')
    expected = {}
    base = Path(cases['applicationRoot'])
    for row in manifest['sources']:
        original = Path(row['path'])
        if not original.is_relative_to(base):
            continue
        rel = original.relative_to(base)
        if rel.parts[0] in ('target', 'artifacts'):
            continue
        require('..' not in rel.parts and str(rel) not in expected, f'Invalid source {rel}')
        expected[str(rel)] = row['sha256']
    require(len(expected) == cases['localInputs'] == r['localSources'], 'Incomplete source manifest')
    archive = 'results/pools-sources.tar.gz'
    checked(archive, r['candidateSourceArchive'])
    with tarfile.open(ROOT / archive, 'r:gz') as bundle:
        for member in bundle:
            require(member.isfile() and member.name in expected, f'Unexpected source {member.name}')
            digest = expected.pop(member.name)
            require(sha256(bundle.extractfile(member).read()).hexdigest() == digest, member.name)
            if current:
                checked(Path('exchange') / member.name, digest)
    require(not expected, 'Missing archived sources')
    if current:
        checked('results/local-release.json', RELEASE)
        for group in (files, cases['extraInputs']):
            for path, digest in group.items():
                checked(path, digest)
        for path, digest in r['supplementalModels']['summaries'].items():
            checked(Path('verification') / path, digest)
    print(f"{r['localSources']} archived inputs, {len(inventory)} reports, {len(cases['reports'])} reviewed scenarios")
    if current:
        print(f"{len(files)} verification inputs and the current application match the local record")
    print(f"Settlement {r['settlement']['status']}, public release {r['exitAcceptance']['publicRelease']}")


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--current', action='store_true', help='Also check the live checkout against this exact build')
    review(parser.parse_args().current)

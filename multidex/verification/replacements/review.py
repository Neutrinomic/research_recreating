#!/usr/bin/env python3
"""Verify the frozen local replacement evidence offline. No build, installation or network."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'verification'))
import receipts

# The release is the root of the digest inventory. Keep this reviewer outside it.
RELEASE = '6d3b04e272f223d4247b798b0e978d86eabb05db917987b274855a53c5e80932'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def checked(name, digest):
    path = ROOT / name
    require(path.is_relative_to(ROOT) and path.resolve() == path and path.is_file(), f'Invalid file {name}')
    data = path.read_bytes()
    require(sha256(data).hexdigest() == digest, f'Unexpected file digest for {name}')
    return data


def check_application(r, cases, workload, current):
    path = Path(cases['manifest'])
    manifest = json.loads(checked(path, r['manifest']))
    base = Path(cases['applicationRoot'])
    require(r['localReview']['sameRun'] and r['localReview']['manifest'] == r['manifest'] == cases['manifestSha256']
            and r['wasm'] == cases['wasm'] == manifest['wasmSha256'] == workload['identity']['wasm']
            and manifest['sourceUnchangedDuringBuild'] is True, 'Mixed run identities')
    outputs = {}
    for row in manifest['outputs']:
        name = Path(row['path']).name
        require(name not in outputs and len(checked(path.with_name(name), row['sha256'])) == row['bytes'], name)
        outputs[name] = row['sha256']
    require(outputs['exchange.wasm'] == r['wasm'] and outputs['exchange.wire.json'] == r['wireCompatibility']['candidate'],
            'Wrong installed program or interface')
    outputs[path.name] = r['manifest']
    sums = ''.join(f'{digest}  {name}\n' for name, digest in outputs.items())
    checked(path.with_name('exchange.SHA256SUMS'), sha256(sums.encode()).hexdigest())

    sources = {}
    for row in manifest['sources']:
        original = Path(row['path'])
        if not original.is_relative_to(base):
            continue
        rel = original.relative_to(base)
        if rel.parts[0] in ('target', 'artifacts'):
            continue
        require('..' not in rel.parts and str(rel) not in sources, f'Invalid source {rel}')
        sources[str(rel)] = row['sha256']
        if current:
            checked(Path('exchange') / rel, row['sha256'])
    require(len(sources) == cases['localInputs'] == r['localSources'], 'Incomplete source manifest')
    archive = 'results/replacements-sources.tar.gz'
    checked(archive, r['candidateSourceArchive'])
    receipts.verify(ROOT / archive, sources)
    original_manifest = str(base.parent / path)
    require(workload['inputs'][original_manifest] == r['manifest']
            and all(sources[name] == digest for name, digest in workload['inputs'].items()
                    if name != original_manifest), 'Different workload inputs')


def check_controls(r, runner):
    """Reconcile the reports from the separate local images with the installed build."""
    files = r['verificationFiles']
    costs = r['replacementCost']
    comparison = r['replacementComparison']
    identity = comparison['identity']
    before, after = comparison['before'], comparison['after']
    path = 'verification/replacements/before-wake.json.gz'
    checked(path, files[path])
    require(identity['candidateWasm'] == r['wasm'] and identity['candidateManifest'] == r['manifest']
            and identity['bundle'] == files[path] and identity['wire'] == r['wireCompatibility']['candidate']
            and costs['windows'] == costs['executions'] == comparison['windows'] == 336
            and before['sends'] == before['timerDispatches'] == 256 and after['sends'] == 0
            and after['cycleDelta'] == sum(row['cycleDelta'] for row in costs['operations'].values())
            and before.keys() == after.keys()
            and all(costs[k] == after[k] for k in after.keys() - {'cycleDelta'})
            and comparison['saved'] == {k: before[k] - after[k] for k in before},
            'Different replacement timing comparison')
    path = 'results/replacements-quota.json'
    quota = json.loads(checked(path, files[path]))
    require(quota['status'] == 'PASS' and quota['assertionsPassed'] is True
            and quota['pocketIc']['sha256'] == runner and quota['installedWasmSha256'] == r['wasm']
            and quota['artifact']['sha256'] == r['poolQuota']['manifest'] == r['manifest']
            and quota['scenario']['sha256'] == r['poolQuota']['scenarioSha256']
            and quota['ticks']['submitted'] == r['poolQuota']['submissions']
            and r['poolQuota']['sha256'] == files[path], 'Different pool quota rehearsal')
    for kind in ('rollback', 'price', 'stage', 'decision', 'cancel', 'timeout', 'seal', 'pool', 'replace'):
        suffix = kind if kind == 'rollback' else kind + '-traps'
        path = f'results/replacements-{suffix}.json'
        probe = json.loads(checked(path, files[path]))
        build = probe['identity']
        require(build['manifest'] == r['manifest'] and build['wasm'] == r['wasm']
                and build['wire'] == r['wireCompatibility']['candidate'] and probe['runner'] == runner
                and all(files[name] == value for name, value in build['inputs'].items()),
                f'Mixed rollback evidence for {kind}')
        if kind == 'replace':
            outcome = r['replacementRollback']
            require(outcome['sha256'] == files[path] and outcome['controls'] == probe['observations']
                    and outcome['traps'] == probe['diagnostics'] and len(set(outcome['traps'])) == 7,
                    'Incomplete replacement rollback evidence')
    path = 'results/replacements-rule.json'
    rule = json.loads(checked(path, files[path]))['summary']
    require(r['replacementRule'] == dict(sha256=files[path], **rule)
            and rule['manifest'] == r['manifest'] and rule['wasm'] == r['wasm'] != rule['changedWasm']
            and rule['runner'] == runner and rule['rule1'] == [0, 6] and rule['rule2'] == [5, 0]
            and rule['unchanged'] == [0, 0] and rule['ledgers'] == 5 and rule['payout'] == '500000',
            'Mixed rule-change evidence')


def review(current):
    r = json.loads(checked('results/replacements-release.json', RELEASE))
    cases = json.loads(checked('results/replacements-cases.json', r['localReview']['sha256']))
    workload = json.loads(checked('results/replacements-workload.json', r['profileSummary']))
    check_application(r, cases, workload, current)
    check_controls(r, workload['identity']['profiler'])
    inventory = dict(receipts.inventory(r))
    receipts.verify(ROOT / 'results/replacements-evidence.tar.gz', inventory)
    for name, row in cases['reports'].items():
        installed = r['installed'][name]
        require(inventory[f'installed/{name}.json'] == row['receiptSha256']
                and installed['scenarioSha256'] == row['sourceSha256']
                and installed['submissions'] == row['submissions']
                and row['runner'] == workload['identity']['profiler'], f'Unmatched reviewed case {name}')
    require(set(cases['replacementReceipts']) == {'replace-cost', 'replace-browser', 'replace-trade', 'keep-replacements'},
            'Incomplete replacement exercises')
    for group in ('closureReceipts', 'poolReceipts', 'replacementReceipts'):
        for name, raw in cases[group].items():
            require(sha256(raw.encode()).hexdigest() == cases['reports'][name]['receiptSha256'],
                    f'Different embedded receipt {name}')
    baseline = r['poolsBaseline']
    upgrade = r['installed']['keep-replacements']
    require(upgrade['baseline'] == baseline['wasm'] and upgrade['candidate'] == r['wasm'], 'Wrong KEEP images')
    for path, ref in baseline['files'].items():
        checked(path, ref['sha256'])
    if current:
        checked('results/local-release.json', RELEASE)
        for group in (r['verificationFiles'], cases['extraInputs']):
            for path, digest in group.items():
                checked(path, digest)
        for path, digest in r['supplementalModels']['summaries'].items():
            checked(Path('verification') / path, digest)
    print(f"{r['localSources']} archived inputs, {len(inventory)} reports, {len(cases['reports'])} reviewed scenarios")
    if current:
        print(f"{len(r['verificationFiles'])} verification inputs and the current application match the local record")
    print(f"Settlement {r['settlement']['status']}, public release {r['exitAcceptance']['publicRelease']}")


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--current', action='store_true', help='Also compare the checkout with this exact local build')
    review(parser.parse_args().current)

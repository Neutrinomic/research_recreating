#!/usr/bin/env python3
"""Verify the frozen local staged replacement evidence offline. No build, installation or network."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'verification'))
import receipts
from replacements.cost import replacement_cost
from stagedreplace.baseline import PROBES, replacements_baseline
from stagedreplace.cost import stage_replace_cost

# The release is the root of the digest inventory. Keep this reviewer outside it.
RELEASE = '26e615cbea19bf4ca124b909ea6ac0896df861dc168d37708a27f6f05647a4fa'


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
    require(str(path) == 'exchange/artifacts/staged-replace/exchange.manifest.json', 'Wrong release directory')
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
    archive = 'results/staged-replace-sources.tar.gz'
    checked(archive, r['candidateSourceArchive'])
    receipts.verify(ROOT / archive, sources)
    original_manifest = str(base.parent / path)
    require(workload['inputs'][original_manifest] == r['manifest']
            and all(sources[name] == digest for name, digest in workload['inputs'].items()
                    if name != original_manifest), 'Different workload inputs')
    return sources


def check_upgrade(r, cases, sources):
    baseline, _, _ = replacements_baseline(candidate=sources)
    wire = r['wireCompatibility']
    require(r['replacementsBaseline'] == baseline and wire['baseline'] == baseline['wireCompatibility']['candidate']
            and wire['unchangedMethods'] == 82 and wire['addedQueries'] == ['stage_replacement']
            and wire['addedUpdates'] == ['replace_with_stage'], 'Wrong predecessor or Wire methods')
    name = 'keep-stage-replace'
    upgrade = r['installed'][name]
    report = json.loads(cases['stagedReplacementReceipts'][name])
    require(report['status'] == 'PASS' and upgrade['baseline'] == baseline['wasm'] and upgrade['candidate'] == r['wasm']
            and report['baseline']['sha256'] == baseline['manifest'] and len(report['stages']) == 2
            and [s['check'] for s in report['stages']] == upgrade['check'] == r['journeys'][name],
            'Wrong staged replacement KEEP chain')
    previous = baseline['wasm']
    for step, stage in enumerate(report['stages'], 1):
        flight = stage['preflight']
        require(stage['step'] == step and stage['verified'] is True and 'rejection' not in stage
                and stage['candidate']['sha256'] == r['manifest'] and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['wasm_sha256'] == previous and flight['candidate']['wasm_sha256'] == r['wasm'],
                'Changed staged replacement KEEP image')
        previous = r['wasm']


def check_controls(r, runner):
    """Reconcile the reports from the separate local images with the installed build."""
    files = r['verificationFiles']
    path = 'results/staged-replace-accessibility.json'
    speech = json.loads(checked(path, files[path]))
    require(r['accessibility'] == dict(sha256=files[path], runs=3, markers=3, receiptEvents=2,
                                        routineEvents=0, speech='eSpeak NG', viewport=[320, 568])
            and 'J-10' in r['localReview']['cases'] and speech['manifest'] == r['manifest']
            and speech['wasm'] == r['wasm'] and speech['runner'] == runner
            and len({run['receipt']['scenario']['path'] for run in speech['runs']}) == len(speech['runs']) == 3,
            'Missing or mixed keyboard and speech evidence')
    models = r['supplementalModels']
    for name, folder, states, witnesses, controls in [('StageReplace', 'model', 84, 20, 30),
                                                       ('Phase', 'phase', 108, 21, 33),
                                                       ('Exit', 'exit', 74, 9, 20)]:
        path = f'stagedreplace/{folder}/summary.json'
        require(models['target'] == 'ic' and models['summaries'][path] == files['verification/' + path]
                and models['checks'][name] == dict(states=states, witnesses=witnesses, controls=controls),
                f'Incomplete {name} model evidence')
    require(r['replacementCost'] == replacement_cost(r['journeys']['replace-cost'], require)
            and r['stagedReplacementCost'] == stage_replace_cost(r['journeys']['stage-replace-capacity'], require),
            'Replacement decision, queue, custody or profile mismatch')
    path = 'results/staged-replace-quota.json'
    quota = json.loads(checked(path, files[path]))
    require(quota['status'] == 'PASS' and quota['assertionsPassed'] is True
            and quota['pocketIc']['sha256'] == runner and quota['installedWasmSha256'] == r['wasm']
            and quota['artifact']['sha256'] == r['poolQuota']['manifest'] == r['manifest']
            and quota['scenario']['sha256'] == r['poolQuota']['scenarioSha256']
            and quota['ticks']['submitted'] == r['poolQuota']['submissions']
            and r['poolQuota']['sha256'] == files[path], 'Different pool quota rehearsal')
    for suffix, key, family, count in [*PROBES, ('restage-traps', 'stagedReplacementRollback', 'restage', 7)]:
        path = f'results/staged-replace-{suffix}.json'
        probe = json.loads(checked(path, files[path]))
        build, outcome = probe['identity'], r[key]
        require(build['manifest'] == r['manifest'] and build['wasm'] == r['wasm']
                and build['wire'] == r['wireCompatibility']['candidate'] and probe['runner'] == runner
                and build['localSources'] == r['localSources'] and build['inputs'].items() <= files.items()
                and outcome['sha256'] == files[path] and outcome['controls'] == probe['observations']
                and outcome['fixture'] == probe['builds']['baseline'] and outcome['traps'] == probe['diagnostics']
                and len(set(outcome['traps'])) == len(outcome['traps']) == count,
                f'Mixed rollback evidence for {family}')
        if family == 'restage':
            trap, control = probe['reports']['trap'], probe['reports']['control']
            require(probe['observations']['trap'] == probe['observations']['control']
                    and trap['status'] == control['status'] == 'PASS' and control['assertionsPassed'] is True
                    and trap['pocketIc']['sha256'] == control['pocketIc']['sha256'] == runner
                    and control['artifact']['sha256'] == r['manifest'] and control['installedWasmSha256'] == r['wasm']
                    and trap['ticks']['submitted'] >= control['ticks']['submitted'] + count,
                    'Incomplete staged replacement interruption controls')
    path = 'results/staged-replace-rule.json'
    rule = json.loads(checked(path, files[path]))['summary']
    require(r['replacementRule'] == dict(sha256=files[path], **rule)
            and rule['manifest'] == r['manifest'] and rule['wasm'] == r['wasm'] != rule['changedWasm']
            and rule['runner'] == runner and rule['rule1'] == [0, 6] and rule['rule2'] == [5, 0]
            and rule['unchanged'] == [0, 0] and rule['ledgers'] == 5 and rule['payout'] == '500000',
            'Mixed rule-change evidence')


def review(current):
    r = json.loads(checked('results/staged-replace-release.json', RELEASE))
    cases = json.loads(checked('results/staged-replace-cases.json', r['localReview']['sha256']))
    workload = json.loads(checked('results/staged-replace-workload.json', r['profileSummary']))
    sources = check_application(r, cases, workload, current)
    check_upgrade(r, cases, sources)
    require(cases['journeys'] == r['journeys'] and 'D-06' not in r['localReview']['cases']
            and r['exitAcceptance']['publicRelease'] == 'blocked', 'Changed reviewed outcomes or public release scope')
    check_controls(r, workload['identity']['profiler'])
    inventory = dict(receipts.inventory(r))
    receipts.verify(ROOT / 'results/staged-replace-evidence.tar.gz', inventory)
    for name, row in cases['reports'].items():
        installed = r['installed'][name]
        script = row['scenario']
        source = (sources[script.removeprefix('exchange/')] if script.startswith('exchange/')
                  else r['verificationFiles'][script])
        require(inventory[f'installed/{name}.json'] == row['receiptSha256']
                and installed['scenarioSha256'] == row['sourceSha256'] == source
                and installed['submissions'] == row['submissions']
                and row['runner'] == workload['identity']['profiler'], f'Unmatched reviewed case {name}')
    require(set(cases['replacementReceipts']) == {'replace-cost', 'replace-browser', 'replace-trade', 'keep-replacements'},
            'Incomplete replacement exercises')
    require(set(cases['stagedReplacementReceipts']) == {
            'stage-replace-trade', 'stage-replace-browser', 'stage-replace-capacity', 'keep-stage-replace','stage-replace-exit','stage-replace-sell'},
            'Incomplete staged replacement exercises')
    for group in ('closureReceipts', 'poolReceipts', 'replacementReceipts', 'stagedReplacementReceipts'):
        for name, raw in cases[group].items():
            row, receipt = cases['reports'][name], json.loads(raw)
            require(sha256(raw.encode()).hexdigest() == row['receiptSha256'] and receipt['status'] == 'PASS'
                    and receipt['scenario']['sha256'] == row['sourceSha256']
                    and receipt['pocketIc']['sha256'] == row['runner']
                    and receipt['ticks']['submitted'] == row['submissions'],
                    f'Different embedded receipt {name}')
            if not name.startswith('keep-'):
                require(receipt['assertionsPassed'] is True and receipt['artifact']['sha256'] == r['manifest']
                        and receipt['installedWasmSha256'] == r['wasm'], f'Mixed installed image in {name}')
    if current:
        checked('results/local-release.json', RELEASE)
        from accessibility.check import validate
        path = 'results/staged-replace-accessibility.json'
        speech = json.loads(checked(path, r['accessibility']['sha256']))
        validate(speech, r['manifest'], r['wasm'], workload['identity']['profiler'])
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

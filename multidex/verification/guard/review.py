#!/usr/bin/env python3
"""Verify the archived local price guard release without a checkout build, PocketIC, or network."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'verification'))
import receipts
from guard.baseline import PROBES, STAGED_WIRE, check_staged, same, staged_baseline
from pools.baseline import check_support
from replacements.baseline import interface, members
from replacements.cost import replacement_cost
from stagedreplace.baseline import REPLACEMENTS_WIRE
from stagedreplace.cost import stage_replace_cost
from stagedreplace.review import checked, require

# This reviewer sits outside the inventory it pins.
RELEASE = None
MANIFEST = Path('exchange/artifacts/guard/exchange.manifest.json')
GUARD_CASES = {'guard-orders', 'guard-trade', 'guard-browser', 'keep-guard'}
COPIES = {
    'closureReceipts': {'maker-restart', 'admission-order', 'admission-browser', 'admission-exit',
                        'admission-cost', 'keep-closure'},
    'poolReceipts': {'pool-trade', 'pool-cost', 'pool-browser', 'pool-missing', 'keep-pools'},
    'replacementReceipts': {'replace-cost', 'replace-browser', 'replace-trade', 'keep-replacements'},
    'stagedReplacementReceipts': {'stage-replace-trade', 'stage-replace-browser', 'stage-replace-capacity',
                                  'stage-replace-exit', 'stage-replace-sell', 'keep-stage-replace'},
    'guardReceipts': GUARD_CASES,
}


def check_application(r, cases, workload, current):
    require(cases['manifest'] == str(MANIFEST), 'Wrong release directory')
    build = json.loads(checked(MANIFEST, r['manifest']))
    base = Path(cases['applicationRoot'])
    require(r['localReview']['sameRun'] is True and base.is_absolute()
            and r['localReview']['manifest'] == r['manifest'] == cases['manifestSha256']
            and r['wasm'] == cases['wasm'] == build['wasmSha256'] == workload['identity']['wasm']
            and build['sourceUnchangedDuringBuild'] is True, 'Mixed run identities')
    outputs = {}
    for row in build['outputs']:
        name = Path(row['path']).name
        require(name not in outputs and len(checked(MANIFEST.with_name(name), row['sha256'])) == row['bytes'], name)
        outputs[name] = row['sha256']
    require(outputs['exchange.wasm'] == r['wasm'] and outputs['exchange.wire.json'] == r['wireCompatibility']['candidate'],
            'Wrong installed program or interface')
    outputs[MANIFEST.name] = r['manifest']
    sums = ''.join(f'{digest}  {name}\n' for name, digest in outputs.items())
    checked(MANIFEST.with_name('exchange.SHA256SUMS'), sha256(sums.encode()).hexdigest())

    sources = {}
    for row in build['sources']:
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
    require(len(sources) == cases['localInputs'] == r['localSources']
            and {'src/venue/guard.rs', 'src/venue/guard/api.rs', 'src/venue/guard/math.rs',
                 'src/venue/guard/orders.rs', 'src/spot/query/guard.rs', 'src/venue/tests/guard.rs',
                 'src/root/memory/v14.rs', 'src/venue/memory/v12.rs'} <= sources.keys(),
            'Incomplete guarded release')
    archive = checked('results/guard-sources.tar.gz', r['candidateSourceArchive'])
    require(sum(1 for _ in members(archive, sources)) == len(sources), 'Source count')
    manifest = str(base.parent / MANIFEST)
    require(workload['inputs'][manifest] == r['manifest']
            and all(sources[name] == digest for name, digest in workload['inputs'].items()
                    if name != manifest), 'Different workload inputs')
    return sources


def check_wire(wire, schema):
    old = 'exchange/artifacts/staged-replace/exchange.wire.json'
    before, previous = interface(json.loads(checked(old, STAGED_WIRE)))
    after, methods = interface(schema)
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8, 64, 128))
    fields = dict(code=u8, rule=u8, asset=u8, side=u8, price=u128, epoch=u64, round=u64, mark=u128,
                  touch=u128, observed_ns=u64, applied_ns=u64, source=u8, now_ns=u64, conversion=u8)
    quote = dict(k='record', fields=[dict(name=k, value=v) for k, v in fields.items()])
    expected = dict(previous)
    for name, args in dict(guard_evidence=[u64], price_guard=[u8, u8, u128]).items():
        query = previous['replacement_receipt']
        expected[name] = dict(query, name=name, request=dict(query['request'], items=args),
                              response=dict(query['response'], items=[quote]))
    staged = previous['replace_with_stage']['request']['items']
    for name, base, args in (
        ('enable_test_price_guard', 'order', [u64]),
        ('replace_guarded', 'replace_order', [u64, u64, u8, u8, u128, u128, u64, u64, u64, u128, u128]),
        ('replace_with_stage_guarded', 'replace_with_stage', [*staged, u64, u128, u128]),
    ):
        update = previous[base]
        expected[name] = dict(update, name=name, request=dict(update['request'], items=args))
    require(before == after and methods == expected and wire['baseline'] == STAGED_WIRE
            and wire['replacements'] == REPLACEMENTS_WIRE
            and wire['unchangedMethods'] == len(previous) == 84
            and sorted(wire['addedQueries']) == ['guard_evidence', 'price_guard']
            and sorted(wire['addedUpdates']) == ['enable_test_price_guard', 'replace_guarded', 'replace_with_stage_guarded'],
            'Changed action, legacy interface, policy or guarded methods')


def check_upgrade(r, cases, sources):
    baseline, _, _ = staged_baseline(candidate=sources)
    wire = r['wireCompatibility']
    require(r['stagedBaseline'] == baseline, 'Different v13 predecessor')
    check_wire(wire, json.loads(checked(MANIFEST.with_name('exchange.wire.json'), wire['candidate'])))
    name = 'keep-guard'
    upgrade = r['installed'][name]
    report = json.loads(cases['guardReceipts'][name])
    require(report['status'] == 'PASS' and upgrade['baseline'] == baseline['wasm'] and upgrade['candidate'] == r['wasm']
            and report['baseline']['sha256'] == baseline['manifest'] and len(report['stages']) == 2
            and [s['check'] for s in report['stages']] == upgrade['check'] == r['journeys'][name],
            'Wrong guarded upgrade chain')
    previous = baseline['wasm']
    before = report['baseline']
    for step, stage in enumerate(report['stages'], 1):
        flight = stage['preflight']
        require(stage['step'] == step and stage['verified'] is True and 'rejection' not in stage
                and stage['candidate']['sha256'] == r['manifest'] and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['compiler'] == flight['candidate']['compiler']
                and flight['baseline']['manifest'] == before['path']
                and flight['candidate']['manifest'] == stage['candidate']['path']
                and flight['baseline']['wasm_sha256'] == previous and flight['candidate']['wasm_sha256'] == r['wasm'],
                'Changed guarded upgrade image')
        previous, before = r['wasm'], stage['candidate']


def check_guarded(journeys):
    require(same(journeys['guard-trade'], dict(
        journey='D-06', rule=2, conversion=1, legacy=[23, 23], priceRefusals=[24, 25, 26], funding=6,
        ageSeconds=[180, 181], replayed=6, fees='15000', ledgers=5)), 'Guarded receipt replay')
    require(same(journeys['guard-browser'], dict(
        journey='D-06', rule=2, conversion=1, reviews=3, changedTouch=23, refused=26, stale=22, parked=1,
        lostReplies=2, browserRestarts=1, invalidReads=1, recovered=2, finalFree='19990000',
        filled='100000000', fees='15000', unchangedLedgers=5)), 'Guarded consent or recovery')
    require(same(journeys['guard-orders'], dict(
        rule=2, activationSources=[1, 2], profiles=['enable_test_price_guard', 'order', 'maker_batch', 'stage_fok',
        'stage_limit', 'stage_stall_fok', 'stage_stall_limit', 'direct_swap', 'cross_swap', 'partial_swap'],
        outboundCalls=0, staleAfterNs='180000000001', fills=7, feeAtoms='83998', withdrawalAtoms='1003963000',
        payoutBlocks=1, ledgers=5)), 'Explicit limits, calls or late exit')
    require(journeys['keep-guard'] == [
        'Changed KEEP preserved three legacy decisions. Four fresh marks enabled the guard once. '
        'Two guarded successors and two price refusals retained their evidence.',
        'Repeated KEEP preserved the guard. Publisher rotation refunded one waiting hold. '
        'Both clients replayed decisions. Five ledgers reconciled a fresh-price fill and a payout during stale pricing.'
    ], 'Guarded upgrades or stale-price payout')


def check_models(r, sources):
    results, files = r['priceAdmission'], r['verificationFiles']
    first, second = results['PriceAdmission'], results['GuardActivation']
    for name, folder, count, witnesses, faults in (
        ('PriceAdmission', 'priceadmission/model', 90, 27, 37),
        ('GuardActivation', 'guard/activation', 347, 20, 15),
    ):
        base = f'verification/{folder}/'
        report = results[name]
        model = report.get('model', report)
        require(report['target'] == 'ic' and report['property'] == name + 'Safety'
                and report['jar'] == r['supplementalModels']['jarSha256']
                and model['distinctStates'] == count and len(model['witnesses']) == witnesses
                and len(report['controls']) == faults and model['modules'][name] == files[base + name + '.tla']
                and base + 'summary.json' in files, f'Incomplete {name} evidence')
    shared = {'ICRules', 'ICIngress', 'ICClock', 'Rechain'}
    require(first['model']['outcome'] == 'bounded' and second['status'] == 'design-checked'
            and second['implementation'] == 'unresolved'
            and {'ICInstall', 'ICManagement'} <= second['modules'].keys()
            and all(first['model']['modules'][name] == second['modules'][name] for name in shared),
            'Incompatible IC model evidence')
    bands = results['bands']
    require(bands['rust'] == sources['src/venue/guard/math.rs']
            and bands['replay'] == files['verification/priceadmission/motoko/replay.json']
            and same(bands['grid'], {k: first['arithmetic'][k] for k in ('marks', 'cases', 'verdicts')})
            and bands['grid']['cases'] == 330752 and bands['grid']['marks'] == 216
            and bands['observations']['matched'] == 1514 and bands['observations']['missing'] == 10
            and bands['observations']['output'] == '3e62c52f7bd45f93587af993e754d01ec4bb49edd887f85738c7705cc3f6f639',
            'Rust, TLA+ boundary grid or Motoko fixture mismatch')


def fresh(row, r, runner):
    return (row['status'] == 'PASS' and row['assertionsPassed'] is True and row['pocketIc']['sha256'] == runner
            and row['installedWasmSha256'] == r['wasm'] and row['artifact']['sha256'] == r['manifest'])


def check_evidence(r, cases, runner, sources):
    inventory = dict(receipts.inventory(r))
    reports = cases['reports']
    require(len(r['installed']) == 120 and sum(k.startswith('keep-') for k in r['installed']) == 26
            and len(r['loadTests']) == 15 and len(inventory) == 141 and len(reports) == 98
            and reports.keys() <= r['installed'].keys(), 'Incomplete local release')
    copies = {}
    for key, names in COPIES.items():
        require(cases[key].keys() == names and names <= reports.keys(), f'Incomplete {key}')
        copies.update(cases[key])
    for name, saved in reports.items():
        ref = r['installed'][name]
        script = saved['scenario']
        source = (sources[script.removeprefix('exchange/')] if script.startswith('exchange/')
                  else r['verificationFiles'][script])
        require(saved['sourceSha256'] == ref['scenarioSha256'] == source and saved['runner'] == runner
                and saved['receiptSha256'] == ref['sha256'] and saved['submissions'] == ref['submissions'], name)
    # Check the immutable archive directly. Paths in its JSON refer to old temporary directories.
    archive = ROOT / 'results/guard-evidence.tar.gz'
    require(archive.is_file() and archive.resolve() == archive, 'Missing local receipt archive')
    for member, raw in members(archive.read_bytes(), inventory):
        row = json.loads(raw)
        folder, name = member.split('/')
        if member == 'probe/route-control.json':
            probe = r['rollbackProbe']
            require(fresh(row, r, runner) and row['scenario']['sha256'] == r['verificationFiles']['verification/route-control.mjs']
                    and probe['releaseWasm'] == r['wasm'] and row['ticks']['submitted'] == probe['releaseSubmissions'], member)
        elif folder not in ('installed', 'load') or member == 'load/summary.json':
            check_support(member, row, r, runner)
        else:
            name = name.removesuffix('.json')
            ref = r['installed' if folder == 'installed' else 'loadTests'][name]
            if name in copies:
                require(copies[name].encode() == raw, f'Different embedded receipt {name}')
            require(row['status'] == 'PASS' and row['pocketIc']['sha256'] == runner
                    and row['scenario']['sha256'] == ref['scenarioSha256']
                    and row['ticks']['submitted'] == ref['submissions'], name)
            if not name.startswith('keep-'):
                require(fresh(row, r, runner), name)
    return len(inventory)


def saved(r, suffix):
    path = f'results/guard-{suffix}.json'
    digest = r['verificationFiles'][path]
    return digest, json.loads(checked(path, digest))


def check_probes(r, runner):
    for suffix, key, family, count in [*PROBES, ('guarded-traps', 'guardedReplacementRollback', 'guarded', 7)]:
        digest, probe = saved(r, suffix)
        identity, result, reports = probe['identity'], r[key], probe['reports']
        require(identity['manifest'] == r['manifest'] and identity['wasm'] == r['wasm']
                and identity['wire'] == r['wireCompatibility']['candidate'] and probe['runner'] == runner
                and identity['localSources'] == r['localSources']
                and identity['inputs'].items() <= r['verificationFiles'].items()
                and result['sha256'] == digest and same(result['controls'], probe['observations'])
                and result['fixture'] == probe['builds']['baseline'] and result['traps'] == probe['diagnostics']
                and len(set(result['traps'])) == len(result['traps']) == count, f'Mixed rollback evidence for {family}')
        trap = reports['trap']
        scenario = 'verification/' + ('guard/' if family == 'guarded' else '') + family + '-trap.mjs'
        require(trap['status'] == 'PASS' and trap['pocketIc']['sha256'] == runner
                and trap['scenario']['sha256'] == identity['inputs'][scenario], f'Rollback runner for {family}')
        controls = identity['wrappers'] if family == 'paired' else {'control': identity['wrapper']}
        require(reports.keys() == {'trap', *controls}, f'Missing {family} control')
        for label, script in controls.items():
            row = reports[label]
            require(fresh(row, r, runner) and row['scenario']['sha256'] == script
                    and trap['ticks']['submitted'] - count >= row['ticks']['submitted'] > 0,
                    f'Wrong {family} control or missed interruptions')
        if family != 'paired':
            require(same(result['controls']['trap'], result['controls']['control']), f'Rollback divergence in {family}')
        stage, = trap['stages']
        flight = stage['preflight']
        require(stage['verified'] is True and 'rejection' not in stage and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['compiler'] == flight['candidate']['compiler']
                and flight['baseline']['wasm_sha256'] not in (r['wasm'], flight['candidate']['wasm_sha256']),
                f'Wrong {family} rollback image')
        for role, record in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
            image = probe['builds'][role]
            require(image['manifest'] == record['sha256'] and image['wasm'] == flight[role]['wasm_sha256']
                    and record['path'] == flight[role]['manifest'], f'Wrong {family} {role}')
        if family in ('restage', 'guarded'):
            expected = dict(refused=6, successor=129, waiting=127, receipts=2, held=5005000, locked=501000,
                            pooled=25000000, free=9995000, otherHeld=126126000, commits=2, ledgers=5)
            if family == 'guarded':
                expected.update(refused=24, evidence=2)
                sites = ('PLAN', 'COMPACT', 'PARKED', 'RECORDED', 'REFUSED', 'REJECTED', 'REPLY')
                require(result['traps'] == ['LOCAL_GUARDED_' + site for site in sites], 'Missing guard interruption')
            require(same(result['controls']['trap'], expected), f'Different {family} wallet or queue')


def check_rule(r, runner):
    # Reconstruct the four local R-10 outcomes from immutable receipts.
    # Rule 3 belongs exclusively to the disposable compiler-matched pair.
    from guard import rule
    digest, data = saved(r, 'rule')
    images, scenario = data['builds'], data['reports']['control']['scenario']
    require(r['replacementRule'] == dict(sha256=digest, **data['summary'])
            and same(data['summary'], rule.summary(images)) and data['summary']['runner'] == runner
            and images['release']['manifest']['sha256'] == r['manifest'] and images['release']['wasm'] == r['wasm']
            and images['clean']['compiler'] == images['changed']['compiler'] != images['release']['compiler']
            and len({b['wasm'] for b in images.values()}) == 3 and data['reports'].keys() == rule.CASES.keys()
            and scenario['sha256'] == data['inputs']['scenario'], 'Mixed rule-change evidence')
    for role, (before, after, reject) in rule.CASES.items():
        row = data['reports'][role]
        source, target = images[before], images[after]
        first = rule.REJECT if reject else rule.CONTROL if before == after else rule.CHANGED
        stages = []
        for step, text in enumerate([first] if reject else [first, rule.REPEAT], 1):
            stage = dict(step=step, candidate=target['manifest'], preflight=rule.flight(source, target),
                         check=rule.observations(text, before != after, reject, step == 2), verified=True)
            if reject:
                reason = row['stages'][0]['rejection']
                require(reject in reason, f'Unexpected {role} rejection')
                stage.update(rejection=reason, stableUnchanged=True)
            stages.append(stage)
            source = target
        expected = dict(status='PASS', scenario=scenario, pocketIc=rule.PIC, baseline=images[before]['manifest'],
                        stages=stages, ticks=dict(submitted=rule.TICKS[role], asynchronous=0, completed=0))
        require(same(row, expected), f'Rule rehearsal mismatch in {role}')


def check_controls(r, runner):
    digest, speech = saved(r, 'accessibility')
    require(r['accessibility'] == dict(sha256=digest, runs=3, markers=3, receiptEvents=2,
                                       routineEvents=0, speech='eSpeak NG', viewport=[320, 568])
            and 'J-10' in r['localReview']['cases'] and speech['manifest'] == r['manifest']
            and speech['wasm'] == r['wasm'] and speech['runner'] == runner
            and len({run['receipt']['scenario']['path'] for run in speech['runs']}) == len(speech['runs']) == 3
            and all(fresh(run['receipt'], r, runner) for run in speech['runs']),
            'Missing or mixed keyboard and speech evidence')
    digest, quota = saved(r, 'quota')
    require(fresh(quota, r, runner) and r['poolQuota']['manifest'] == r['manifest']
            and quota['scenario']['sha256'] == r['poolQuota']['scenarioSha256']
            and quota['ticks']['submitted'] == r['poolQuota']['submissions']
            and r['poolQuota']['sha256'] == digest, 'Different pool quota rehearsal')
    models = r['supplementalModels']
    for name, folder, states, witnesses, controls in [('StageReplace', 'model', 84, 20, 30),
                                                       ('Phase', 'phase', 108, 21, 33),
                                                       ('Exit', 'exit', 74, 9, 20)]:
        path = f'stagedreplace/{folder}/summary.json'
        require(models['target'] == 'ic' and models['summaries'][path] == r['verificationFiles']['verification/' + path]
                and models['checks'][name] == dict(states=states, witnesses=witnesses, controls=controls),
                f'Incomplete {name} model evidence')
    require(r['replacementCost'] == replacement_cost(r['journeys']['replace-cost'], require)
            and r['stagedReplacementCost'] == stage_replace_cost(r['journeys']['stage-replace-capacity'], require),
            'Replacement decision, queue, custody or profile mismatch')
    check_staged(r)
    check_guarded(r['journeys'])
    check_probes(r, runner)
    check_rule(r, runner)


def review(current):
    require(RELEASE is not None, 'No reviewed price guard release has been pinned')
    r = json.loads(checked('results/guard-release.json', RELEASE))
    cases = json.loads(checked('results/guard-cases.json', r['localReview']['sha256']))
    workload = json.loads(checked('results/guard-workload.json', r['profileSummary']))
    runner = workload['identity']['profiler']
    sources = check_application(r, cases, workload, current)
    check_upgrade(r, cases, sources)
    check_models(r, sources)
    require(same(cases['journeys'], r['journeys']) and 'D-06' not in r['localReview']['cases']
            and r['exitAcceptance']['publicRelease'] == 'blocked' and r['settlement']['target'] == 'ic'
            and r['settlement']['status'] == 'conditional' and r['settlement']['implementation'] == 'unresolved',
            'Changed reviewed outcomes or public release scope')
    check_controls(r, runner)
    count = check_evidence(r, cases, runner, sources)
    if current:
        checked('results/local-release.json', RELEASE)
        for group in (r['verificationFiles'], cases['extraInputs']):
            for path, digest in group.items():
                checked(path, digest)
        for path, digest in r['supplementalModels']['summaries'].items():
            checked(Path('verification') / path, digest)
        from accessibility.check import validate
        validate(saved(r, 'accessibility')[1], r['manifest'], r['wasm'], runner)
    print(f"{r['localSources']} archived inputs, {count} reports, {len(cases['reports'])} reviewed scenarios")
    if current:
        print(f"{len(r['verificationFiles'])} verification inputs and the current application match the local record")
    print(f"Settlement {r['settlement']['status']}, public release {r['exitAcceptance']['publicRelease']}")


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--current', action='store_true', help='Also compare the checkout with this exact local build')
    review(parser.parse_args().current)

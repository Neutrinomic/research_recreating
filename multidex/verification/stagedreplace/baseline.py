"""Verify the frozen v12 replacement build and local reports without the live app or target/.

The frozen inputs are the retained files below. Recorded absolute paths
identify files inside their original inventories and are never opened.
"""
import argparse
import gzip
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / 'verification') not in sys.path:
    sys.path.insert(0, str(ROOT / 'verification'))

from replacements import baseline as pools, cost, rule
from replacements.baseline import members, interface

MANIFEST = "exchange/artifacts/replacements/exchange.manifest.json"
REPLACEMENTS = ROOT / MANIFEST
REPLACEMENTS_WASM = "69d57c17326a6efe5940ec40dccaa2eb17f1bd5f373e9f7189a316999cee2345"
REPLACEMENTS_WIRE = "3b663d47f1a13dcabd259d55f16c9f026abdc0afcf0aa089c7625705d1841e96"
BEFORE = "verification/replacements/before-wake.json.gz"
RULE = "src/venue/replacement.rs"

# The generated outputs are covered by the pinned manifest and checksum list.
PINNED = {
    MANIFEST: (585250, "c1265584c21080c7359e6533445953a37da613f5ca3aa17b7340d1ad95e1c18d"),
    "exchange/artifacts/replacements/exchange.SHA256SUMS": (1675, "b5904e5dead09fbb709a1c62591c4537ef9fbf3ab6ed9781defa656d47c443c4"),
    "results/replacements-cancel-traps.json": (8182, "3d952cd86cc6212829ec112a8fb69833358e2d763e11815728c32afefc8e89d5"),
    "results/replacements-cases.json": (958172, "2e86be1577b52ec842d40c1aca595794e94d64b5510ff2a568d6290d9db16083"),
    "results/replacements-decision-traps.json": (8336, "41735236c3b8e616ea1252346f7fa998620bf95bca4806c79b9bd7b3c95f441a"),
    "results/replacements-evidence.tar.gz": (70329, "3693f82b97172d829a9e51481eb71c390f2219c5f1de039ea7473cf16ac8f776"),
    "results/replacements-pool-traps.json": (8077, "c25eaa8f4527fbac08da20019bd7adc5053aabe7da52764601bd9c53a09d8b45"),
    "results/replacements-price-traps.json": (7131, "e256b156971a6d26df0f1fd4ce1134ee518e7b0e5e1bfc843faada778233dd43"),
    "results/replacements-quota.json": (857, "ad630be3b5721721f6238fb88e9347c2713135f2d925b1d792ffd1b764ad8d94"),
    "results/replacements-release.json": (1165371, "6d3b04e272f223d4247b798b0e978d86eabb05db917987b274855a53c5e80932"),
    "results/replacements-replace-traps.json": (8075, "a5321b18a23d4681608d9b82932cbbdcdfe919c6c805d0cc28f8930c681d7bc9"),
    "results/replacements-rollback.json": (8270, "37adc2c1bff769ec25cba9128b9e78fdbf8280668a62f04141209cabe0774ac9"),
    "results/replacements-rule.json": (237961, "39d7ce9415128d1dfc00b0b16a30021b70803712ef6e3b7e57163d14ccaef5c3"),
    "results/replacements-seal-traps.json": (7949, "643d96bddc1c007653c5332d831d31a2cc10fb0cbcda6de682dca4ae5efef915"),
    "results/replacements-sources.tar.gz": (582072, "46670da476deeb33f8c3748fc37b480bbb3e4ad155ce8f94b6e55152b1362db2"),
    "results/replacements-stage-traps.json": (7560, "e763d601b08ee86f00ec43a05b59244e979d10f94cd855ea9339561920b4276e"),
    "results/replacements-timeout-traps.json": (8379, "1045e1ad8e23d06d20e8d52bd0b7d9961730e2268367fecae16575ff2c03057e"),
    "results/replacements-workload.json": (25844, "9752a51f6223ed9caca2bcc6be876a582fdc87a4bca92d83eeb4444e01739213"),
    "verification/replacements/before-wake.json.gz": (107650, "cd9aa3c836562106db37bb514a052d7903725fd8f5de84de14a58436c6966f4b"),
}


def require(valid, label):
    if not valid:
        raise ValueError(f"Replacement baseline mismatch in {label}")


def digest(blob):
    return sha256(blob).hexdigest()


def checked(name, size, expected):
    path = ROOT / name
    require(path.is_relative_to(ROOT) and path.is_file() and path.resolve() == path, name)
    blob = path.read_bytes()
    require(len(blob) == size and digest(blob) == expected, name)
    return blob


def wire_identity(release, schema):
    old = "exchange/artifacts/pools/exchange.wire.json"
    old_ref = release['poolsBaseline']['files'][old]
    before, previous = interface(json.loads(checked(old, old_ref['bytes'], old_ref['sha256'])))
    current, methods = interface(schema)
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8, 64, 128))
    flag = dict(k='bool')

    def record(**fields):
        return dict(k='record', fields=[dict(name=k, value=v) for k, v in fields.items()])

    receipt = record(code=u8, cancelled=flag, placed=flag, key=u64, rule=u8, old_key=u64, asset=u8,
                     side=u8, amount=u128, price=u128, deadline_ns=u64, revision=u64, when_ns=u64)
    method = previous['wallet_status']
    expected = dict(method, name='replacement_receipt', request=dict(method['request'], items=[u64]),
                    response=dict(method['response'], items=[receipt]))
    wire = release['wireCompatibility']
    require(current == before and len(previous) == 81 and len(methods) == 82
            and methods == dict(previous, replacement_receipt=expected)
            and wire['baseline'] == old_ref['sha256'] and wire['candidate'] == REPLACEMENTS_WIRE
            and wire['unchangedMethods'] == 81 and wire['addedUpdates'] == []
            and wire['addedQueries'] == ['replacement_receipt'], 'Wire')
    return wire


def fresh(row, runner, manifest):
    return (row['status'] == 'PASS' and row['assertionsPassed'] is True
            and row['pocketIc']['sha256'] == runner and row['artifact']['sha256'] == manifest
            and row['installedWasmSha256'] == REPLACEMENTS_WASM)


def check_quota(release, runner, row):
    """The full closure quota rehearsal was retained separately from the archive."""
    name = 'results/replacements-quota.json'
    files = release['verificationFiles']
    saved = release['poolQuota']
    require(fresh(row, runner, release['manifest'])
            and saved['manifest'] == release['manifest']
            and saved['sha256'] == files[name] == PINNED[name][1]
            and row['ticks'] == dict(submitted=325, asynchronous=0, completed=0)
            and saved['submissions'] == row['ticks']['submitted']
            and saved['scenarioSha256'] == row['scenario']['sha256']
            == files['verification/pools/recovery-quota.mjs'], 'pool quota')


def check_keep(name, row, ref, manifest):
    before = row['baseline']
    prior = ref['baseline']
    checks = ref['check'] if type(ref['check']) is list else [ref['check']]
    require(ref['candidate'] == REPLACEMENTS_WASM and [s['check'] for s in row['stages']] == checks, name)
    for step, stage in enumerate(row['stages'], 1):
        after, flight = stage['candidate'], stage['preflight']
        require(stage['verified'] is True and stage['step'] == step
                and after['sha256'] == manifest and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['compiler'] == flight['candidate']['compiler']
                and flight['baseline']['manifest'] == before['path']
                and flight['baseline']['wasm_sha256'] == prior
                and flight['candidate']['manifest'] == after['path']
                and flight['candidate']['wasm_sha256'] == REPLACEMENTS_WASM, name)
        if name == 'keep-rejected':
            require(stage['stableUnchanged'] is True
                    and 'Takt shutdown requires drained physical and logical work' in stage['rejection'], name)
        else:
            require('rejection' not in stage, name)
        before, prior = after, REPLACEMENTS_WASM


def check_support(member, row, release, runner):
    if member != 'probe/route-control.json':
        return pools.check_support(member, row, release, runner)
    probe = release['rollbackProbe']
    require(row['scenario']['sha256'] == release['verificationFiles']['verification/route-control.mjs']
            and fresh(row, runner, release['manifest']) and probe['releaseWasm'] == REPLACEMENTS_WASM
            and row['ticks']['submitted'] == probe['releaseSubmissions'], member)


def check_evidence(release, cases, runner, sources, archive):
    installed, loads = release['installed'], release['loadTests']
    reports = cases['reports']
    manifest, review = release['manifest'], release['localReview']
    require(len(installed) == 110 and len(loads) == 15 and len(reports) == 88
            and sum(k.startswith('keep-') for k in installed) == 24
            and release['exitAcceptance']['publicRelease'] == 'blocked'
            and len(review['cases']) == 23 and 'R-10' in review['cases'] and len(release['verificationFiles']) == 446
            and release['native'] == 231 and release['decimalTests'] == 178
            and len(release['nativeWitnessReplay']['witnesses']) == 14
            and release['nativeWitnessReplay']['manifest'] == manifest
            and release['nativeWitnessReplay']['wasm'] == REPLACEMENTS_WASM
            and review['sameRun'] is True and review['manifest'] == cases['manifestSha256'] == manifest
            and cases['manifest'] == MANIFEST and cases['wasm'] == REPLACEMENTS_WASM
            and review['sha256'] == PINNED['results/replacements-cases.json'][1]
            and cases['journeys'] == release['journeys']
            and cases['extraInputs'].items() <= release['verificationFiles'].items(), 'same run')
    for name, saved in reports.items():
        ref = installed[name]
        script = saved['scenario']
        source = (sources[script.removeprefix('exchange/')]['sha256'] if script.startswith('exchange/')
                  else release['verificationFiles'][script])
        require(saved['sourceSha256'] == ref['scenarioSha256'] == source
                and saved['receiptSha256'] == ref['sha256'] and saved['runner'] == runner
                and saved['submissions'] == ref['submissions'], name)

    expected = {'probe/route-trap.json': release['rollbackProbe']['receipt'],
                'probe/route-control.json': release['rollbackProbe']['releaseControl'],
                'ic/design.json': release['exchangeDesign']['reportSha256'],
                'ic/settlement.json': release['settlement']['sha256'],
                'ic/summary.json': release['exchangeDesign']['checkedSummarySha256'],
                'load/summary.json': release['profileSummary']}
    tasks = {f'{group}/{name}.json': (name, ref)
             for group, records in [('installed', installed), ('load', loads)]
             for name, ref in records.items()}
    expected.update({k: ref['sha256'] for k, (_, ref) in tasks.items()})
    require(len(expected) == 131, 'receipt count')
    copies = dict(cases['closureReceipts'])
    require(copies.keys() == {'maker-restart', 'admission-order', 'admission-cost', 'admission-browser',
                              'admission-exit', 'keep-closure'}
            and copies.keys() <= reports.keys(), 'order recovery copies')
    cash = cases['poolReceipts']
    require(cash.keys() == {'pool-trade', 'pool-browser', 'pool-missing', 'pool-cost', 'keep-pools'}
            and cash.keys() <= reports.keys(), 'pool copies')
    copies.update(cash)
    replacements = cases['replacementReceipts']
    require(replacements.keys() == {'replace-cost', 'replace-browser', 'replace-trade', 'keep-replacements'}
            and replacements.keys() <= reports.keys(), 'replacement copies')
    copies.update(replacements)
    require(release['closureCost']['closureSends'] == 0
            and release['supplementalModels']['checks']['Admission']
            == dict(states=1596, witnesses=10, controls=18), 'order recovery measurements')
    # Bind the original bridge, each intermediate migration, and same-image
    # rehearsals to their own manifest, including the first stage of a chain.
    prior = {v['wasm']: v['manifest'] for k, v in release.items() if k.endswith('Baseline') and 'wasm' in v}
    prior['c79849ad68e23f2011acf8b873aad4ed839252dbfdb70386a9b7d62807e34784'] = release['reviewedBaseline']['manifest']
    prior[REPLACEMENTS_WASM] = manifest
    for member, data in members(archive, expected):
        row = json.loads(data)
        if member not in tasks:
            check_support(member, row, release, runner)
            continue
        name, ref = tasks[member]
        # The retained paths identify the original sources. Resolve them
        # through the manifest and release, never through temporary directories.
        script = Path(row['scenario']['path'])
        if script.parent.name == 'verification':
            digest = release['verificationFiles']['verification/' + script.name]
        else:
            require(script.parent == Path(cases['applicationRoot']) / 'test', name)
            digest = sources['test/' + script.name]['sha256']
        require(digest == ref['scenarioSha256'], name)
        if name in copies:
            require(data == copies[name].encode(), name)
        require(row['status'] == 'PASS' and row['pocketIc']['sha256'] == runner
                and row['scenario']['sha256'] == ref['scenarioSha256']
                and row['ticks']['submitted'] == ref['submissions'], name)
        if name.startswith('keep-'):
            require(row['baseline']['sha256'] == prior[ref['baseline']], name)
            predecessor = {'keep-replacements': 'poolsBaseline', 'keep-pools': 'closureBaseline',
                           'keep-closure': 'stallBaseline'}.get(name)
            if predecessor:
                require(ref['baseline'] == release[predecessor]['wasm'] and len(row['stages']) == 2, name)
            check_keep(name, row, ref, manifest)
        else:
            require(fresh(row, runner, manifest), name)


PROBES = [*pools.PROBES, ('replace-traps', 'replacementRollback', 'replace', 7)]


def check_probe(release, runner, name, data, key, family, count):
    saved = release[key]
    identity, reports = data['identity'], data['reports']
    inputs = release['verificationFiles']
    require(saved['sha256'] == inputs[name] == PINNED[name][1] and data['runner'] == runner
            and identity['manifest'] == release['manifest'] and identity['wasm'] == REPLACEMENTS_WASM
            and identity['wire'] == REPLACEMENTS_WIRE and identity['localSources'] == 322
            and identity['inputs'].items() <= inputs.items()
            and saved['traps'] == data['diagnostics'] and len(set(saved['traps'])) == len(saved['traps']) == count
            and saved['controls'] == data['observations'] and saved['fixture'] == data['builds']['baseline'],
            name)
    if family == 'paired':
        controls = identity['wrappers']
        require(controls.keys() == {'paid', 'killed'}, name)
    else:
        controls = {'control': identity['wrapper']}
        payload = {k:v for k,v in data.items() if k != 'receiptSha256'}
        digest = sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        require(data['receiptSha256'] == digest
                and saved['controls']['trap'] == saved['controls']['control'], name)
    trap = reports['trap']
    require(reports.keys() == {'trap', *controls} and trap['status'] == 'PASS'
            and trap['scenario']['sha256'] == identity['inputs'][f'verification/{family}-trap.mjs']
            and trap['pocketIc']['sha256'] == runner, name)
    for control, digest in controls.items():
        row = reports[control]
        require(fresh(row, runner, release['manifest']) and row['scenario']['sha256'] == digest
                and trap['ticks']['submitted'] > row['ticks']['submitted'] > 0, name)
    stage, = trap['stages']
    flight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and flight['status'] == 'compiler-policy-match'
            and flight['baseline']['compiler'] == flight['candidate']['compiler']
            and trap['baseline']['sha256'] != stage['candidate']['sha256']
            and flight['baseline']['wasm_sha256'] not in (REPLACEMENTS_WASM, flight['candidate']['wasm_sha256']), name)
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        build = data['builds'][role]
        require(build['manifest'] == ref['sha256'] and build['wasm'] == flight[role]['wasm_sha256']
                and ref['path'] == flight[role]['manifest']
                and (family == 'paired' or build['wire'] == REPLACEMENTS_WIRE), name)
    return stage['check']


def check_replacements(release, sources):
    models, files = release['supplementalModels'], release['verificationFiles']
    wake = release['replacementWake']
    require(models['checks']['Replacement'] == dict(states=268, witnesses=22, controls=29)
            and models['summaries']['replacementic/summary.json'] == files['verification/replacementic/summary.json']
            and wake['controls'] == wake['witnesses'] == len(wake['obligations']) == 9
            and len(wake['inputs']) == 11, 'replacement model and scheduler')
    for path, digest in wake['inputs'].items():
        expected = sources[path.removeprefix('exchange/')]['sha256'] if path.startswith('exchange/') else files[path]
        require(expected == digest, path)
    trade, desk = (release['journeys'][key] for key in ('replace-trade', 'replace-browser'))
    require(trade['schedules'] == ['BSR', 'BRS', 'SBR', 'SRB', 'RBS', 'RSB']
            and trade['placed'] == 4 and trade['refused'] == trade['contending'] == 2
            and trade['business'] == [3, 12, 5, 6] and trade['preflight'] == 7
            and trade['pools'] == trade['restored'] == '30000000' and trade['locks'] == '1002000'
            and desk['replacements'] == desk['lostReplies'] == desk['recovered'] == 2
            and desk['browserRestarts'] == desk['placed'] == desk['invalidReads'] == 1
            and desk['refused'] == 6 and desk['finalFree'] == '4990000' and desk['finalHeld'] == '10010000'
            and desk['otherLocked'] == '501000' and trade['ledgers'] == desk['unchangedLedgers'] == 5,
            'replacement concurrency and browser recovery')


def check_comparison(release, runner, bundle, build):
    """Reconstruct the original relocated manifest and every before/after request."""
    inventory = release['verificationFiles']
    require(digest(bundle) == inventory[BEFORE] == PINNED[BEFORE][1], BEFORE)
    files = json.loads(gzip.decompress(bundle))
    require(files.keys() == {'exchange.manifest.json', 'replace-cost.mjs', 'replace-cost.json', 'replace-cost.log'},
            'comparison file set')
    manifest, script, report, log = (files[name].encode() for name in
                                    ('exchange.manifest.json', 'replace-cost.mjs', 'replace-cost.json', 'replace-cost.log'))
    original, row = json.loads(manifest), json.loads(report)
    initial = Path(original['outputs'][0]['path']).parent
    scratch = Path(row['artifact']['path']).parent
    relocated = manifest.replace(bytes(initial), bytes(scratch))
    lines = log.splitlines()
    require(row['status'] == 'PASS' and row['assertionsPassed'] is True
            and row['pocketIc']['sha256'] == runner and row['installedWasmSha256'] == original['wasmSha256']
            and row['scenario']['sha256'] == digest(script) and row['scenario']['bytes'] == len(script)
            and Path(row['scenario']['path']).parents[1] == scratch.parent
            and row['artifact']['sha256'] == digest(relocated) and row['artifact']['bytes'] == len(relocated)
            and len(lines) == 2 and lines[1].decode() ==
            f'Local fresh-install test passed. Report: {scratch.parent}/replace-cost.json',
            'original replacement cost report')

    def index(image, field):
        result = {Path(r['path']): r['sha256'] for r in image[field]}
        require(len(result) == len(image[field]), f'comparison {field}')
        return result

    old, new = (index(image, 'sources') for image in (original, build))
    prev, now = (index(image, 'outputs') for image in (original, build))
    changed = ['client/desk.js', 'src/venue/mod.rs', 'src/venue/timer.rs']
    require(original['compiler'] == build['compiler'] and original['sourceUnchangedDuringBuild'] is True
            and prev[initial / 'exchange.wire.json'] == now[initial / 'exchange.wire.json'] == REPLACEMENTS_WIRE
            and prev[initial / 'exchange.wasm'] == original['wasmSha256'] != REPLACEMENTS_WASM
            and old.keys() == new.keys() and {k for k in old if old[k] != new[k]}
            == {initial.parents[1] / path for path in changed}, 'comparison source differences')
    identity = dict(bundle=digest(bundle), manifest=digest(manifest), relocatedManifest=digest(relocated),
                    wasm=original['wasmSha256'], scenario=digest(script), runner=runner, receipt=digest(report),
                    log=digest(log), candidateScenario=inventory['verification/replace-cost.mjs'],
                    candidateManifest=release['manifest'], candidateWasm=REPLACEMENTS_WASM,
                    wire=REPLACEMENTS_WIRE, sourceCount=len(old), changedSources=changed)
    prior, current = json.loads(lines[0]), release['journeys']['replace-cost']
    before = cost._validate(prior, require, prior=True)
    after = cost.replacement_cost(current, require)
    for i, (a, b) in enumerate(zip(prior['windows'], current['windows'], strict=True)):
        require((a['owner'], a['label'], a['bytes'], a['row'][:7]) ==
                (b['owner'], b['label'], b['bytes'], b['row'][:7]), f'comparison window {i}')

    def totals(profile):
        keys = ('instructions', 'dispatchInstructions', 'executions', 'sends', 'externalSends',
                'timerSets', 'timerDispatches')
        return {k: profile[k] for k in keys} | {
            'cycleDelta': sum(r['cycleDelta'] for r in profile['operations'].values())}

    first, last = totals(before), totals(after)
    saved = {k: first[k] - last[k] for k in first}
    require(before['timerDispatches'] == before['sends'] == 256 and before['executions'] == 1104
            and after['windows'] == after['executions'] == 336 and after['sends'] == 0
            and saved['instructions'] > 0 and saved['cycleDelta'] > 0 and after == release['replacementCost']
            and release['replacementComparison'] == dict(identity=identity, windows=336, before=first, after=last,
                saved=saved, priorOperations=before['operations'], priorCompactions=before['compactInstructions']),
            'replacement comparison')


def check_rule_builds(report, original, build, sources, policy):
    """Rebuild the compiler-policy identities from the retained SDK records."""
    images, records = report['builds'], report['records']
    require(images.keys() == {'release', 'clean', 'changed'} and records.keys() == {'clean', 'changed'},
            'rule image set')
    root = Path(build['outputs'][0]['path']).parent
    external = [r for r in build['sources'] if not Path(r['path']).is_relative_to(original)]
    base = build['canonicalBuild']
    compiler_keys = ('compatibility', 'target', 'cargo_profile', 'features', 'toolchain', 'runtime',
                     'profile', 'compiler_path', 'library', 'package', 'wasm_tool_sha256')
    for role, image in images.items():
        manifest = Path(image['manifest']['path'])
        project = manifest.parents[2]
        if role == 'release':
            size, sha = PINNED[MANIFEST]
            require(manifest == root / REPLACEMENTS.name and project == original
                    and image['manifest'] == dict(path=str(manifest), bytes=size, sha256=sha),
                    'rule release manifest')
            current, actual = build, policy
        else:
            require(records[role].keys() == {'manifest', 'policy'}
                    and manifest == project / 'artifacts' / role / REPLACEMENTS.name
                    and project.parent.parent == original / 'target', 'scratch rule path')
            raw, inventory = (rule.decode(records[role][key]) for key in ('manifest', 'policy'))
            current, actual = json.loads(raw), json.loads(inventory)
            require(image['manifest'] == rule.file_record(manifest, raw)
                    and all(current[k] == build[k] for k in ('format', 'implementation', 'features',
                                                            'package', 'compiler')), 'scratch SDK')
            outputs = {Path(row['path']).name: row for row in current['outputs']}
            require(len(outputs) == len(current['outputs']) == len(build['outputs'])
                    and outputs['exchange.policies.json'] ==
                    rule.file_record(manifest.with_name('exchange.policies.json'), inventory), 'scratch policy digest')
            for row in build['outputs']:
                key = Path(row['path']).name
                require(outputs[key]['path'] == str(manifest.with_name(key)), 'scratch output path')
                if key.startswith('exchange.wire') or key.endswith('.memory.json'):
                    require(outputs[key]['sha256'] == row['sha256'], key)
            require(outputs['exchange.wasm']['sha256'] == image['wasm'], 'scratch Wasm')
            observed, other = set(), []
            for row in current['sources']:
                path = Path(row['path'])
                if not path.is_relative_to(project):
                    other.append(row)
                    continue
                rel = path.relative_to(project)
                require('..' not in rel.parts, path)
                if rel.parts[0] == 'artifacts':
                    continue
                key = str(rel)
                require(key in sources and key not in observed, key)
                expected = dict(sources[key], path=str(path))
                if role == 'changed' and key == RULE:
                    expected.update(bytes=9481, sha256=report['inputs']['changedRule'])
                require(row == expected, key)
                observed.add(key)
            require(other == external and observed == sources.keys(), 'scratch source closure')
        compiler, = [e for e in actual['entries'] if e['scope'].startswith('compiler/')]
        settings = current['canonicalBuild']
        require(current['sourceUnchangedDuringBuild'] is True and current['wasmSha256'] == image['wasm']
                and all(settings[k] == base[k] for k in compiler_keys)
                and settings['rustflags'] == [f.replace(str(original), str(project)) for f in base['rustflags']]
                and image['remaps'] == [f for f in settings['rustflags'] if f.startswith('--remap-path-prefix=')]
                and actual == dict(policy, entries=[compiler, *policy['entries'][1:]])
                and compiler['scope'] == 'compiler/wasm64-unknown-unknown'
                and compiler['identity'] == compiler['raw']
                and compiler['context'] == base['compatibility']['context']
                and image['compiler'] == {k: compiler[k] for k in ('identity', 'raw', 'scope')},
                'rule compiler and policy')
    require(images['clean']['compiler'] == images['changed']['compiler'] != images['release']['compiler']
            and len({b['wasm'] for b in images.values()}) == 3, 'rule compiler control')


def check_rule(release, runner, report, build, sources, original, policy):
    """Distinguish two successful local KEEP pairs from two required rejections."""
    name = 'results/replacements-rule.json'
    files, images, inputs = release['verificationFiles'], report['builds'], report['inputs']
    require(files[name] == PINNED[name][1] and report['reports'].keys() == rule.CASES.keys()
            and inputs['release'] == release['manifest']
            and inputs['originalRule'] == sources[RULE]['sha256']
            and inputs['changedRule'] == '164ad8c78351b84466bc80ba0ec105879a737585b4e557bbe9cfb1659e5fe597'
            and len(inputs) == 11 and all(files[k] == inputs[k] for k in inputs.keys()
                                         - {'release', 'originalRule', 'changedRule'}), 'rule inputs')
    check_rule_builds(report, original, build, sources, policy)
    require(report['summary'] == rule.summary(images) and report['summary']['runner'] == runner
            and release['replacementRule'] == dict(sha256=files[name], **report['summary']), 'rule summary')
    scenario = report['reports']['control']['scenario']
    require(scenario['sha256'] == inputs['verification/replace-rule.mjs']
            and Path(scenario['path']).name == 'replace-rule.mjs', 'rule scenario')
    for role, (before, after, reject) in rule.CASES.items():
        row = report['reports'][role]
        prior, candidate = images[before], images[after]
        first = rule.REJECT if reject else rule.CONTROL if before == after else rule.CHANGED
        stages = []
        for i, detail in enumerate([first] if reject else [first, rule.REPEAT], 1):
            stage = dict(step=i, candidate=candidate['manifest'], preflight=rule.flight(prior, candidate),
                         check=rule.observations(detail, before != after, reject, i == 2), verified=True)
            if reject:
                reason = row['stages'][0]['rejection']
                require(reject in reason and digest(reason.encode()) ==
                        '1804a4f4a5db2115b45665d654db119280bf53470fd46f211c843a391b784cc8', role)
                stage.update(rejection=reason, stableUnchanged=True)
            stages.append(stage)
            prior = candidate
        expected = dict(status='PASS', scenario=scenario, pocketIc=rule.PIC, baseline=images[before]['manifest'],
                        stages=stages, ticks=dict(submitted=rule.TICKS[role], asynchronous=0, completed=0))
        require(json.dumps(row, sort_keys=True) == json.dumps(expected, sort_keys=True), f'rule {role}')


def replacements_baseline(*, candidate=None, wire_compatibility=None):
    """Match release.baseline_archive's result. The inventory uses original source paths."""
    files = {path: dict(bytes=n, sha256=value) for path, (n, value) in PINNED.items()}
    raw = {path: checked(path, *spec) for path, spec in PINNED.items()}
    build = json.loads(raw[MANIFEST])
    schema = policy = None
    sums = []
    for row in build['outputs']:
        path = REPLACEMENTS.with_name(Path(row['path']).name)
        key = str(path.relative_to(ROOT))
        require(key not in files, key)
        data = checked(key, row['bytes'], row['sha256'])
        files[key] = dict(bytes=row['bytes'], sha256=row['sha256'])
        sums.append(f"{row['sha256']}  {path.name}")
        if path.name == 'exchange.wire.json':
            schema = json.loads(data)
        if path.name == 'exchange.policies.json':
            policy = json.loads(data)
    sums.append(f"{files[MANIFEST]['sha256']}  {REPLACEMENTS.name}")
    require(sums == raw['exchange/artifacts/replacements/exchange.SHA256SUMS'].decode().splitlines()
            and files['exchange/artifacts/replacements/exchange.wasm']['sha256'] == REPLACEMENTS_WASM
            and files['exchange/artifacts/replacements/exchange.wire.json']['sha256'] == REPLACEMENTS_WIRE, 'generated outputs')

    def saved(suffix):
        return json.loads(raw[f'results/replacements-{suffix}.json'])

    release, cases, workload = saved('release'), saved('cases'), saved('workload')
    runner = workload['identity']['profiler']
    require(build['sourceUnchangedDuringBuild'] is True and build['wasmSha256'] == release['wasm']
            == workload['identity']['wasm'] == REPLACEMENTS_WASM and release['manifest'] == files[MANIFEST]['sha256']
            and release['profileSummary'] == files['results/replacements-workload.json']['sha256']
            and release['candidateSourceArchive'] == files['results/replacements-sources.tar.gz']['sha256']
            and release['localSources'] == cases['localInputs'] == 322, 'release identity')
    wire = wire_identity(release, schema)
    if wire_compatibility is not None:
        require(wire_compatibility(REPLACEMENTS) == wire, 'Wire history')

    sources = {}
    original = Path(cases['applicationRoot'])
    for row in build['sources']:
        path = Path(row['path'])
        if not path.is_relative_to(original):
            continue
        name = path.relative_to(original)
        if name.parts[0] in ('target', 'artifacts'):
            continue
        require('..' not in name.parts and str(name) not in sources, name)
        sources[str(name)] = row
    archive = 'results/replacements-sources.tar.gz'
    require(len(sources) == 322, 'source count')
    for name, data in members(raw[archive], {k: v['sha256'] for k, v in sources.items()}):
        require(len(data) == sources[name]['bytes'], name)
    prior, _, _ = pools.pools_baseline()
    require(prior == release['poolsBaseline'], 'original pools release')
    frozen = dict(prior['frozenInputs'])
    for name in ('src/root/memory/v12.rs', 'src/venue/memory/v10.rs'):
        frozen[name] = sources[name]['sha256']
    require(len(frozen) == 31 and all(sources[k]['sha256'] == digest for k, digest in frozen.items()),
            'inherited layouts')
    if candidate is not None:
        for name, digest in frozen.items():
            require(candidate.get(name) == digest, name)
    original_manifest = str(original.parent / MANIFEST)
    require(workload['inputs'][original_manifest] == release['manifest'], 'workload manifest')
    for name, digest in workload['inputs'].items():
        old = release['manifest'] if name == original_manifest else sources[name]['sha256']
        require(old == digest, name)

    check_evidence(release, cases, runner, sources, raw['results/replacements-evidence.tar.gz'])
    check_quota(release, runner, saved('quota'))
    pools.check_pools(release, sources)
    check_replacements(release, sources)
    check_comparison(release, runner, raw[BEFORE], build)
    check_rule(release, runner, saved('rule'), build, sources, original, policy)
    result = dict(localSources=len(sources), archive=release['candidateSourceArchive'],
                  manifest=release['manifest'], wasm=REPLACEMENTS_WASM, wireCompatibility=wire,
                  frozenInputs=frozen, releaseSha256=files['results/replacements-release.json']['sha256'],
                  files=files, receipts=131, poolQuota=release['poolQuota'],
                  replacementRule=release['replacementRule'], replacementComparison=release['replacementComparison'])
    for suffix, key, family, count in PROBES:
        decision = check_probe(release, runner, f'results/replacements-{suffix}.json', saved(suffix), key, family, count)
        ref = release[key]
        if family == 'paired':
            result.update(rollback=decision, traps=ref['traps'], controls=ref['controls'])
        elif family == 'price':
            result.update(priceRollback=decision, priceTraps=ref['traps'], priceControls=ref['controls'])
        else:
            result[key] = ref
    return result, sources, ROOT / archive


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='print just the verified counts')
    args = parser.parse_args()
    summary, sources, _ = replacements_baseline()
    if args.check:
        print(f"Replacement baseline matches {len(summary['files'])} files, {len(sources)} sources, "
              f"{len(summary['frozenInputs'])} frozen inputs and {summary['receipts']} receipts")
    else:
        print(json.dumps(summary, indent=2))

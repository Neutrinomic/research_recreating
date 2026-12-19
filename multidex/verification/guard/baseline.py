"""Verify the frozen v13 staged-replacement build offline, including its v12 predecessor.

The release binds the reviewed checkout. Only retained reports, generated
outputs and archives are read. Original absolute paths identify rows inside
those inventories, even after the working tree or build directory changes.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / 'verification') not in sys.path:
    sys.path.insert(0, str(ROOT / 'verification'))

import receipts
from replacements.baseline import interface, members
from stagedreplace import baseline as prior, review
from stagedreplace.baseline import checked, digest, rule, RULE

MANIFEST = 'exchange/artifacts/staged-replace/exchange.manifest.json'
STAGED = ROOT / MANIFEST
STAGED_WASM = 'c0cac23f5c4fffd94ddbc406cd402f66f9527b76616b3fec712500217fb43977'
STAGED_WIRE = '2acab7468929c65e179737e7d07021b5912b7c798ab017d20c21177c3abdd373'
PROBES = [*prior.PROBES, ('restage-traps', 'stagedReplacementRollback', 'restage', 7)]

# The SDK output checksums and lengths are in the pinned manifest.
PINNED = {
    'exchange/artifacts/staged-replace/exchange.manifest.json': (593174, '03645db9798638c04abc0e27b2c0eaf8d09aed2bc492b46ff1624e637201d558'),
    'exchange/artifacts/staged-replace/exchange.SHA256SUMS': (1675, '77fb6a34f948743631d183224aedb0234651cbbe508e3f395dc22cff1e36a583'),
    'results/staged-replace-accessibility.json': (20886, 'dcfe9de4f984f77e2b73832ee8c68a8bf42ed98e96319d498b84b07d6d46594e'),
    'results/staged-replace-cancel-traps.json': (8301, '1b0a9be158f544ca51a35c7e09688e0054a3c1b7f3c808edafd25b219ffd83b2'),
    'results/staged-replace-cases.json': (1001270, '21a9e89bde89bc124f4b6403914df396a50dd1fe7efa2418a2b604a1d3184e7b'),
    'results/staged-replace-decision-traps.json': (8455, 'c2cff104eb11795fdd16678ae4e871d59a154179007d930c678c87d0ddabf9fd'),
    'results/staged-replace-evidence.tar.gz': (71130, '89be88e3ab21b888a94959a284909ee1c2e48bd9a9c19393fc550af8843c2349'),
    'results/staged-replace-pool-traps.json': (8196, '64617a4fe4d1b3dba740f165129408eac315285c050ddeefea61a750a83197fe'),
    'results/staged-replace-price-traps.json': (7250, '22d8c21dfc6359e6eb67dc0be285b87b4f0d6a0bb49a9de34ffa8b1a43d5ae85'),
    'results/staged-replace-quota.json': (859, 'f6d366fa5bf95138fad6d92c4e3f3a34f5726c21e4c30d999e0ae364f172fc24'),
    'results/staged-replace-release.json': (1234101, '26e615cbea19bf4ca124b909ea6ac0896df861dc168d37708a27f6f05647a4fa'),
    'results/staged-replace-replace-traps.json': (8317, 'a29b830c4b84e6bf54d8e75ded5bef4f3e0af5fcbdb6e30fbf5a39ddd59b2dca'),
    'results/staged-replace-restage-traps.json': (8538, '6301d986b1148be25342fa712ba11cee7d1754636d0583b9cc0d742f62e6aa10'),
    'results/staged-replace-rollback.json': (8390, '91225a59970221ed2809ac23fc3f262f5d96156d01fafa52a57744f5c7167059'),
    'results/staged-replace-rule.json': (240254, '3f67c8a95e0b05fd1f60049fbe44bdb627a3a2ee3b928d5241c3b0e41d846471'),
    'results/staged-replace-seal-traps.json': (8068, 'cda54a80726404389ea99c4c8a5362c55c1854743c170fbe2654f5ee7b39af8c'),
    'results/staged-replace-sources.tar.gz': (624124, '2da6f5cccce09540285cd3dcdb442cfa24e067faa1295e5537b22120b621e51e'),
    'results/staged-replace-stage-traps.json': (7679, '070acfa1d2f477ccc2c9e211534c9bd69c10ecf16da7008e70f02778de1470c3'),
    'results/staged-replace-timeout-traps.json': (8498, '06bef25c98c1bef3f5e9d021a05359f7290d63bac60bf8a07773a33c8e779f84'),
    'results/staged-replace-workload.json': (25843, '24cdb2c552f2d035ed1444252c58e328df3f528731b45c498fb95bb2eba6dacd'),
}


def require(valid, label):
    if not valid:
        raise ValueError(f'Staged replacement baseline mismatch in {label}')


def wire_identity(release, schema):
    old = 'exchange/artifacts/replacements/exchange.wire.json'
    ref = release['replacementsBaseline']['files'][old]
    before, previous = interface(json.loads(checked(old, ref['bytes'], ref['sha256'])))
    current, methods = interface(schema)
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8, 64, 128))
    flag = dict(k='bool')
    fields = dict(code=u8, cancelled=flag, parked=flag, key=u64, rule=u8, old_key=u64, parent_id=u64,
                  waiting=flag, asset=u8, side=u8, amount=u128, price=u128, epoch=u64, deadline_ns=u64,
                  extended=flag, sequence=u64, revision=u64, when_ns=u64)
    receipt = dict(k='record', fields=[dict(name=k, value=v) for k, v in fields.items()])

    def method(base, name, args):
        template = previous[base]
        return dict(template, name=name, request=dict(template['request'], items=args),
                    response=dict(template['response'], items=[receipt]))

    query = method('replacement_receipt', 'stage_replacement', [u64])
    update = method('replace_order', 'replace_with_stage', [u64, u64, flag, u64, u8, u8, u128, u128, u64, u64, flag])
    wire = release['wireCompatibility']
    require(current == before and len(previous) == 82 and len(methods) == 84
            and methods == dict(previous, stage_replacement=query, replace_with_stage=update)
            and wire['baseline'] == ref['sha256'] == prior.REPLACEMENTS_WIRE
            and wire['candidate'] == STAGED_WIRE and wire['unchangedMethods'] == 82
            and wire['addedQueries'] == ['stage_replacement'] and wire['addedUpdates'] == ['replace_with_stage'],
            'Wire')
    return wire


def fresh(row, runner, manifest):
    return (row['status'] == 'PASS' and row['assertionsPassed'] is True
            and row['pocketIc']['sha256'] == runner and row['artifact']['sha256'] == manifest
            and row['installedWasmSha256'] == STAGED_WASM)


def check_quota(release, runner, row):
    """The full closure quota rehearsal was retained separately from the archive."""
    name = 'results/staged-replace-quota.json'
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
    require(ref['candidate'] == STAGED_WASM and [s['check'] for s in row['stages']] == checks, name)
    for step, stage in enumerate(row['stages'], 1):
        after, flight = stage['candidate'], stage['preflight']
        require(stage['verified'] is True and stage['step'] == step
                and after['sha256'] == manifest and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['compiler'] == flight['candidate']['compiler']
                and flight['baseline']['manifest'] == before['path']
                and flight['baseline']['wasm_sha256'] == prior
                and flight['candidate']['manifest'] == after['path']
                and flight['candidate']['wasm_sha256'] == STAGED_WASM, name)
        if name == 'keep-rejected':
            require(stage['stableUnchanged'] is True
                    and 'Takt shutdown requires drained physical and logical work' in stage['rejection'], name)
        else:
            require('rejection' not in stage, name)
        before, prior = after, STAGED_WASM


def check_support(member, row, release, runner):
    if member != 'probe/route-control.json':
        return prior.pools.check_support(member, row, release, runner)
    probe = release['rollbackProbe']
    require(row['scenario']['sha256'] == release['verificationFiles']['verification/route-control.mjs']
            and fresh(row, runner, release['manifest']) and probe['releaseWasm'] == STAGED_WASM
            and row['ticks']['submitted'] == probe['releaseSubmissions'], member)


def check_evidence(release, cases, runner, sources, archive):
    installed, loads = release['installed'], release['loadTests']
    reports = cases['reports']
    manifest, local = release['manifest'], release['localReview']
    require(len(installed) == 116 and len(loads) == 15 and len(reports) == 94
            and sum(k.startswith('keep-') for k in installed) == 25
            and release['exitAcceptance']['publicRelease'] == 'blocked'
            and len(local['cases']) == 24 and {'J-10', 'R-10'} <= set(local['cases'])
            and 'D-06' not in local['cases'] and len(release['verificationFiles']) == 503
            and release['native'] == 250 and release['decimalTests'] == 218
            and len(release['nativeWitnessReplay']['witnesses']) == 14
            and release['nativeWitnessReplay']['manifest'] == manifest
            and release['nativeWitnessReplay']['wasm'] == STAGED_WASM
            and local['sameRun'] is True and local['manifest'] == cases['manifestSha256'] == manifest
            and cases['manifest'] == MANIFEST and cases['wasm'] == STAGED_WASM
            and local['sha256'] == PINNED['results/staged-replace-cases.json'][1]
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

    expected = dict(receipts.inventory(release))
    tasks = {f'{group}/{name}.json': (name, ref)
             for group, records in [('installed', installed), ('load', loads)]
             for name, ref in records.items()}
    require(len(expected) == 137, 'receipt count')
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
    staged = cases['stagedReplacementReceipts']
    require(staged.keys() == {'stage-replace-trade', 'stage-replace-browser', 'stage-replace-capacity',
                              'stage-replace-sell', 'stage-replace-exit', 'keep-stage-replace'}
            and staged.keys() <= reports.keys(), 'staged replacement copies')
    copies.update(staged)
    require(release['closureCost']['closureSends'] == 0
            and release['supplementalModels']['checks']['Admission']
            == dict(states=1596, witnesses=10, controls=18), 'order recovery measurements')
    # Bind the original bridge, each intermediate migration, and same-image
    # rehearsals to their own manifest, including the first stage of a chain.
    predecessors = {v['wasm']: v['manifest'] for k, v in release.items() if k.endswith('Baseline') and 'wasm' in v}
    predecessors['c79849ad68e23f2011acf8b873aad4ed839252dbfdb70386a9b7d62807e34784'] = release['reviewedBaseline']['manifest']
    predecessors[STAGED_WASM] = manifest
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
            require(row['baseline']['sha256'] == predecessors[ref['baseline']], name)
            predecessor = {'keep-stage-replace': 'replacementsBaseline',
                           'keep-replacements': 'poolsBaseline', 'keep-pools': 'closureBaseline',
                           'keep-closure': 'stallBaseline'}.get(name)
            if predecessor:
                require(ref['baseline'] == release[predecessor]['wasm'] and len(row['stages']) == 2, name)
            check_keep(name, row, ref, manifest)
        else:
            require(fresh(row, runner, manifest), name)


def check_probe(release, runner, name, data, key, family, count):
    saved = release[key]
    identity, reports = data['identity'], data['reports']
    inputs = release['verificationFiles']
    require(saved['sha256'] == inputs[name] == PINNED[name][1] and data['runner'] == runner
            and identity['manifest'] == release['manifest'] and identity['wasm'] == STAGED_WASM
            and identity['wire'] == STAGED_WIRE and identity['localSources'] == 338
            and identity['inputs'].items() <= inputs.items()
            and saved['traps'] == data['diagnostics'] and len(set(saved['traps'])) == len(saved['traps']) == count
            and saved['controls'] == data['observations'] and saved['fixture'] == data['builds']['baseline'],
            name)
    observed = saved['controls']
    require(all(row['ledgers'] == 5 for row in observed.values()), name)
    if family == 'paired':
        controls = identity['wrappers']
        require(controls.keys() == observed.keys() == {'paid', 'killed'}
                and observed['paid']['fills'] == 2 and observed['paid']['fees'] == 599998
                and observed['paid']['held'] == observed['killed']['held'] == 20020000
                and all(observed['killed'][item] == 0 for item in ('sold', 'received', 'fees', 'fills')), name)
    else:
        controls = {'control': identity['wrapper']}
        payload = {k: v for k, v in data.items() if k != 'receiptSha256'}
        checksum = sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        require(data['receiptSha256'] == checksum and observed.keys() == {'trap', 'control'}
                and observed['trap'] == observed['control'], name)
    if family == 'restage':
        require(observed['trap'] == dict(refused=6, successor=129, waiting=127, receipts=2, held=5005000,
                                         locked=501000, pooled=25000000, free=9995000, otherHeld=126126000,
                                         commits=2, ledgers=5), 'restage custody after rollback')
    trap = reports['trap']
    require(reports.keys() == {'trap', *controls} and trap['status'] == 'PASS'
            and trap['scenario']['sha256'] == identity['inputs'][f'verification/{family}-trap.mjs']
            and trap['pocketIc']['sha256'] == runner, name)
    for control, checksum in controls.items():
        row = reports[control]
        require(fresh(row, runner, release['manifest']) and row['scenario']['sha256'] == checksum
                and trap['ticks']['submitted'] - count >= row['ticks']['submitted'] > 0, name)
    stage, = trap['stages']
    flight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and isinstance(stage['check'], str) and stage['check'].strip()
            and flight['status'] == 'compiler-policy-match'
            and flight['baseline']['compiler'] == flight['candidate']['compiler']
            and trap['baseline']['sha256'] != stage['candidate']['sha256']
            and flight['baseline']['wasm_sha256'] not in (STAGED_WASM, flight['candidate']['wasm_sha256']), name)
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        build = data['builds'][role]
        require(build['manifest'] == ref['sha256'] and build['wasm'] == flight[role]['wasm_sha256']
                and ref['path'] == flight[role]['manifest']
                and (family == 'paired' or build['wire'] == STAGED_WIRE), name)
    return stage['check']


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
            require(manifest == root / STAGED.name and project == original
                    and image['manifest'] == dict(path=str(manifest), bytes=size, sha256=sha),
                    'rule release manifest')
            current, actual = build, policy
        else:
            require(records[role].keys() == {'manifest', 'policy'}
                    and manifest == project / 'artifacts' / role / STAGED.name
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
                    expected.update(bytes=9625, sha256=report['inputs']['changedRule'])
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
    name = 'results/staged-replace-rule.json'
    files, images, inputs = release['verificationFiles'], report['builds'], report['inputs']
    require(files[name] == PINNED[name][1] and report['reports'].keys() == rule.CASES.keys()
            and inputs['release'] == release['manifest']
            and inputs['originalRule'] == sources[RULE]['sha256']
            and inputs['changedRule'] == 'dbc94f8c4970a3f2fb34993be9dc7993fbd15a622d3cde42b7e754309b00c98c'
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


# Preserve the original speech expectations independently of the current desk and reader scripts.
RUNNER = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
TOOLS = dict(chromium="142.0.7444.59", espeak="1.52.0.1", atspi="2.56.2",
             chromiumLauncher="14ffcb8f89567d689bedf9bd69a21152b0195db5119f0c389f72b164d7df20ce",
             voiceEngine="78fb4834963f95d7cd8095ed0c0dcce5ebc337445c9afcd30f3a3ddfff821e0b",
             atspiLibrary="2b760e62de63b9a377e1dda3ddaae0bb1da3eb24767eb339fd8f6081bf20066b")
OUTCOMES = [
    ("Resting", "Order #1 · Resting · 0 ckBTC filled · 0 ckUSDC in fees.", 200680,
     "2e83f4440363a0c99f3059259f7d5b379a9c93a0aa98f88da3db3812e359f1a9"),
    ("Cancelled", "Order #1 · Cancelled · 0 ckBTC filled · 0.001 ckBTC cancelled · 0 ckUSDC in fees.",
     335040, "9cdde180662943b8bdc63dc14ccd6fc43f2d8d4061e4845513781cac6ac3776d"),
]
MARKERS = ["Begin warning check", "End warning check", "End order check"]


def same(a, b):
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def check_run(item, manifest, script_sha):
    r, rows = item["receipt"], item["events"]
    require(r["status"] == "PASS" and r["assertionsPassed"] is True
            and r["installedWasmSha256"] == STAGED_WASM and r["artifact"]["sha256"] == manifest
            and r["pocketIc"]["sha256"] == RUNNER and r["scenario"]["sha256"] == script_sha
            and r["scenario"]["bytes"] == 9215
            and same(r["ticks"], dict(submitted=56, asynchronous=0, completed=0)),
            "wrong installation or incomplete browser test")
    require(rows and all(
        e.get("kind") == "object:text-changed:insert" and e.get("live") == "polite"
        and e.get("role") == "status" and e["text"].strip()
        and type(e["audio"]["bytes"]) is int and e["audio"]["bytes"] > 10_000
        and re.fullmatch(r"[a-f0-9]{64}", e["audio"]["sha256"]) and "error" not in e
        for e in rows), "missing live event or audio")
    indices = [i for i, e in enumerate(rows) if e["id"] == "probe"]
    require([rows[i]["text"] for i in indices] == MARKERS and indices[1] == indices[0] + 1
            and indices[2] == len(rows) - 1, "unexpected notification during quiet interval or missing marker")
    snapshots = [i for i, e in enumerate(rows)
                 if e["id"] == "priceNotice" and e["text"].startswith("ckBTC snapshot · ")]
    require(len(snapshots) == 1 and snapshots[0] < indices[0], "missing price response before warning test")
    messages = []
    last = indices[1]
    for label, text, size, checksum in OUTCOMES:
        ids = [i for i, e in enumerate(rows) if label in e["text"]]
        require(len(ids) == 1 and last < ids[0] < indices[-1], "repeated, missing or unordered " + label)
        last = ids[0]
        event = rows[last]
        require((event["text"], event["id"]) == (text, "status")
                and same(event["audio"], dict(bytes=size, sha256=checksum)), "different spoken " + label)
        messages.append(dict(outcome=label, count=1, bytes=size))
    require(same(item["summary"], dict(journey="J-10", viewport=[320, 568], warningExpired=True,
            silentEvents=0, chromium=TOOLS["chromium"], forcedColors=True, dismissed=1, pairByTab=True,
            horizontalScroll=False, messages=messages, markers=3, ledgers=5)), "changed journey")
    return r["scenario"]["path"]


def check_speech(release, runner, speech, sources):
    path = 'results/staged-replace-accessibility.json'
    files = release['verificationFiles']
    require(release['accessibility']['sha256'] == PINNED[path][1] == files[path]
            and speech['manifest'] == release['manifest'] and speech['wasm'] == STAGED_WASM
            and speech['runner'] == runner == RUNNER and speech['tools'] == TOOLS,
            'speech installation')
    expected = {'verification/accessibility/' + name: files['verification/accessibility/' + name]
                for name in ('check.py', 'run.sh', 'listen.py', 'events.mjs')}
    expected.update({'exchange/' + name: sources[name]['sha256']
                     for name in ('client/desk.js', 'client/index.html', 'client/desk.css',
                                  'client/marks.mjs', 'test/desk.mjs', 'test/ledgers.mjs')})
    require(speech['inputs'] == expected, 'speech inputs')
    paths = {check_run(run, release['manifest'], expected['verification/accessibility/events.mjs'])
             for run in speech['runs']}
    require(len(paths) == len(speech['runs']) == 3, 'independent speech installations')


def check_staged(release):
    # These are retained partial D-06 checks. They do not constitute full parity.
    trade, desk, exit_run, sell = (release['journeys']['stage-replace-' + suffix]
                                   for suffix in ('trade', 'browser', 'exit', 'sell'))
    require(trade['commitment'] == [14, 0, 14] and trade['busy'] == 7 and trade['staleSelector'] == 13
            and trade['epochMismatch'] == 10 and trade['refusals'] == [3, 6, 12]
            and trade['dispatch'] == ['before', 'equal', 'after'] and trade['sides'] == ['buy', 'sell']
            and trade['queue'] == [2, 3] and trade['partialAtoms'] == '50000000'
            and trade['locks'] == '1002000' and trade['pools'] == '30000000', 'staged priority')
    require(desk['replacements'] == desk['lostReplies'] == desk['recovered'] == desk['changedTerms'] == 2
            and desk['browserRestarts'] == desk['parked'] == desk['invalidReads'] == 1
            and desk['refused'] == 6 and desk['finalFree'] == '4990000' and desk['finalHeld'] == '10010000'
            and desk['otherLocked'] == '501000', 'staged browser recovery')
    require(exit_run['preDispatchLosses'] == exit_run['browserRestarts'] == exit_run['withdrawals']
            == exit_run['lostPayoutReplies'] == 1 and exit_run['emptyReads'] == 3 and exit_run['pending'] is True
            and exit_run['paid'] == '4999000' and exit_run['fee'] == '1000' and exit_run['held'] == '10010000'
            and exit_run['unchangedLedgers'] == 4, 'exit during lost reply')
    require(sell['parentReads'] == 2 and sell['feeMismatchAtoms'] == sell['blockedReviews'] == sell['replacements'] == 1
            and sell['reviewedBase'] == '50000000' and sell['releasedBase'] == '40000000'
            and sell['finalFree'] == '10000000' and sell['finalHeld'] == '30000000'
            and sell['sellerProceeds'] == '5995750'
            and trade['ledgers'] == desk['unchangedLedgers'] == sell['unchangedLedgers'] == 5,
            'staged sell review')


def staged_baseline(*, candidate=None, wire_compatibility=None):
    """Return the retained release summary, original source rows, and frozen source archive path."""
    files = {path: dict(bytes=n, sha256=value) for path, (n, value) in PINNED.items()}
    raw = {path: checked(path, *spec) for path, spec in PINNED.items()}

    def saved(suffix):
        return json.loads(raw[f'results/staged-replace-{suffix}.json'])

    release, cases, workload = saved('release'), saved('cases'), saved('workload')
    runner = workload['identity']['profiler']
    archive = 'results/staged-replace-sources.tar.gz'
    require(files['results/staged-replace-release.json']['sha256'] == review.RELEASE
            and release['manifest'] == files[MANIFEST]['sha256'] and release['wasm'] == STAGED_WASM
            and release['profileSummary'] == files['results/staged-replace-workload.json']['sha256']
            and release['candidateSourceArchive'] == files[archive]['sha256']
            and release['localSources'] == 338, 'release identity')
    digests = review.check_application(release, cases, workload, current=False)
    review.check_upgrade(release, cases, digests)
    review.check_controls(release, runner)

    build = json.loads(raw[MANIFEST])
    for row in build['outputs']:
        key = str(STAGED.with_name(Path(row['path']).name).relative_to(ROOT))
        require(key not in files, key)
        files[key] = dict(bytes=row['bytes'], sha256=row['sha256'])

    def output(name):
        key = str(STAGED.with_name(name).relative_to(ROOT))
        return json.loads(checked(key, files[key]['bytes'], files[key]['sha256']))

    wire = wire_identity(release, output('exchange.wire.json'))
    if wire_compatibility is not None:
        require(wire_compatibility(STAGED) == wire, 'Wire history')

    original = Path(cases['applicationRoot'])
    inventory = {row['path']: row for row in build['sources']}
    sources = {name: inventory[str(original / name)] for name in digests}
    for name, data in members(raw[archive], digests):
        require(len(data) == sources[name]['bytes'], name)
    frozen = dict(release['replacementsBaseline']['frozenInputs'])
    for name in ('src/root/memory/v13.rs', 'src/venue/memory/v11.rs'):
        frozen[name] = digests[name]
    require(len(frozen) == 33 and frozen.items() <= digests.items(), 'inherited layouts')
    if candidate is not None:
        for name, checksum in frozen.items():
            require(candidate.get(name) == checksum, name)

    check_evidence(release, cases, runner, sources, raw['results/staged-replace-evidence.tar.gz'])
    check_quota(release, runner, saved('quota'))
    prior.pools.check_pools(release, sources)
    prior.check_replacements(release, sources)
    check_staged(release)
    check_speech(release, runner, saved('accessibility'), sources)
    check_rule(release, runner, saved('rule'), build, sources, original, output('exchange.policies.json'))
    result = dict(localSources=len(sources), archive=release['candidateSourceArchive'],
                  manifest=release['manifest'], wasm=STAGED_WASM, wireCompatibility=wire,
                  frozenInputs=frozen, releaseSha256=review.RELEASE, files=files, receipts=137,
                  poolQuota=release['poolQuota'], replacementRule=release['replacementRule'],
                  accessibility=release['accessibility'])
    for suffix, key, family, count in PROBES:
        decision = check_probe(release, runner, f'results/staged-replace-{suffix}.json', saved(suffix), key, family, count)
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
    summary, sources, _ = staged_baseline()
    if args.check:
        print(f"Staged replacement baseline matches {len(summary['files'])} files, {len(sources)} sources, "
              f"{len(summary['frozenInputs'])} frozen inputs, {summary['receipts']} receipts, "
              f"{summary['accessibility']['runs']} speech runs and {len(PROBES)} rollback probes")
    else:
        print(json.dumps(summary, indent=2))

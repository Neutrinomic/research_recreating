"""Verify the frozen pre-pool image and receipts using only retained files."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[2]
CLOSURE = ROOT / "exchange/artifacts/closure/exchange.manifest.json"
CLOSURE_WASM = "c9a9537f1dbde954f54758941517c765fe64d6d20deeb6cce1bc781e49fa204a"
CLOSURE_WIRE = "b1327e95a4cc8c4e12653943dd90d5c5b0639f214e976d0533d44b66405eef1f"

# Every generated output is covered by the pinned manifest and checksum list.
PINNED = {
    "exchange/artifacts/closure/exchange.manifest.json": (572759, "3a2ee6a6726461429682c11aaf0dd2a77ee0f0b93022a050dc1056b2136469db"),
    "exchange/artifacts/closure/exchange.SHA256SUMS": (1675, "da4cc7306ebd269d1d873c4ef6b6cbfd25425d5b820cb0dba3d499b445bbd11d"),
    "results/closure-cancel-traps.json": (7949, "cdb401a8f19837003af2ce1c749ec29aaf48738044647bd245a41e0631679296"),
    "results/closure-cases.json": (570426, "cc0aa008e4342e468998549edbc1bc0018dc3c4766908186459e241cc5813b8c"),
    "results/closure-decision-traps.json": (8103, "614fc96d42cd1aab8c5d898d2c020112fc377ebe95e05ab4dfbff4b3f28d0f6d"),
    "results/closure-evidence.tar.gz": (68905, "af681368d09205f51f20739f89e2a0a29d21807d8e4237786282a281ef78401c"),
    "results/closure-price-traps.json": (6897, "dd3fab539cda4397f03b446bd43f35048506b4e6c406d52e6b8fae28b8d40c16"),
    "results/closure-release.json": (724557, "d0dfc9ec43ced3d6305c1724ca3b9a7f96b725fbd5db63cebd8908b03dcaacfd"),
    "results/closure-rollback.json": (8037, "cd01f761878cbe182957080bebb49a66bf055d167c03439f21d6a1221227af0a"),
    "results/closure-seal-traps.json": (7601, "d89d7d19aa840d9e26029b670783a54e2259ca2fabb6f7562f98748abf7de9b6"),
    "results/closure-sources.tar.gz": (529878, "4129fd24b07b759d9587d0577208661a88603c850eec8214e5ef8c8e19b7bdab"),
    "results/closure-stage-traps.json": (7327, "ecaef5b9c99b79c3f3bf5fece8681fc3a2b90e2b236257ecf3dec0046cef261c"),
    "results/closure-timeout-traps.json": (8146, "b590a08b3143bf5d5fc9e810c23d5baea77eab1929dc86d3822db94ab7c111bc"),
    "results/closure-workload.json": (25843, "00925b6e457f3304d2fb13944d5c66b94d1f0f065ad8b3049c6d87ab17180d7f"),
}


def require(valid, label):
    if not valid:
        raise ValueError(f"Closure baseline mismatch in {label}")


def checked(name, size, digest):
    path = ROOT / name
    require(path.is_file() and path.resolve() == path, name)
    data = path.read_bytes()
    require(len(data) == size and sha256(data).hexdigest() == digest, name)
    return data


def members(blob, expected):
    """Check members of the exact pinned bytes. Never extract a recorded path to disk."""
    pending = dict(expected)
    with tarfile.open(fileobj=BytesIO(blob), mode='r:gz') as archive:
        for entry in archive:
            require(entry.isfile() and entry.name in pending, entry.name)
            data = archive.extractfile(entry).read()
            require(sha256(data).hexdigest() == pending.pop(entry.name), entry.name)
            yield entry.name, data
    require(not pending, sorted(pending))


def interface(schema):
    # The recovery tuple changed generated type numbers. Resolve each reference
    # before comparing the existing methods, limits and recorded Action.
    types = schema['types']

    def resolve(value):
        if isinstance(value, list):
            return [resolve(item) for item in value]
        if isinstance(value, dict):
            if value.get("k") == "ref":
                require(value.keys() == {"k", "name"}, "Wire reference")
                return resolve(types[value["name"]])
            return {k: resolve(v) for k, v in value.items()}
        return value

    header = {k: resolve(v) for k, v in schema.items() if k not in ("types", "methods")}
    methods = {m["name"]: resolve(m) for m in schema["methods"]}
    require(len(methods) == len(schema["methods"]), "duplicate Wire method")
    return (header, resolve(types["Action"])), methods


def wire_identity(release, schema):
    old = "exchange/artifacts/stall/exchange.wire.json"
    old_ref = release['stallBaseline']['files'][old]
    before, previous = interface(json.loads(checked(old, old_ref['bytes'], old_ref['sha256'])))
    current, methods = interface(schema)
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8, 64, 128))
    detail, = previous['stage_detail']['response']['items']
    order, = (r['value'] for r in detail['fields'] if r['name'] == 'order')
    fields = dict(code=u8, state=u8, asset=u8, key=u64, side=u8, amount=u128, price=u128,
                  kind=u8, deadline_ns=u64, revision=u64, order=order)
    receipt = dict(k='record', fields=[dict(name=k, value=v) for k, v in fields.items()])
    expected = dict(previous)
    for name, template in [('close_unused_order', 'order'), ('order_recovery', 'wallet_status')]:
        method = previous[template]
        expected[name] = dict(method, name=name, request=previous['order']['request'],
                              response=dict(method['response'], items=[receipt]))
    record = release['wireCompatibility']
    require(current == before and len(previous) == 73 and len(methods) == 75
            and methods == expected and record['baseline'] == old_ref['sha256']
            and record['candidate'] == CLOSURE_WIRE and record['unchangedMethods'] == 73
            and record['addedUpdates'] == ['close_unused_order']
            and record['addedQueries'] == ['order_recovery'], 'Wire')
    return record


def fresh(row, runner, manifest):
    return (row['status'] == 'PASS' and row['assertionsPassed'] is True
            and row['pocketIc']['sha256'] == runner and row['artifact']['sha256'] == manifest
            and row['installedWasmSha256'] == CLOSURE_WASM)


def check_keep(name, row, ref, manifest):
    before = row['baseline']
    prior = ref['baseline']
    checks = ref['check'] if type(ref['check']) is list else [ref['check']]
    require(ref['candidate'] == CLOSURE_WASM and [s['check'] for s in row['stages']] == checks, name)
    for step, stage in enumerate(row['stages'], 1):
        after, flight = stage['candidate'], stage['preflight']
        require(stage['verified'] is True and stage['step'] == step
                and after['sha256'] == manifest and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['manifest'] == before['path']
                and flight['baseline']['wasm_sha256'] == prior
                and flight['candidate']['manifest'] == after['path']
                and flight['candidate']['wasm_sha256'] == CLOSURE_WASM, name)
        if name == 'keep-rejected':
            require(stage['stableUnchanged'] is True
                    and 'Takt shutdown requires drained physical and logical work' in stage['rejection'], name)
        else:
            require('rejection' not in stage, name)
        before, prior = after, CLOSURE_WASM


def check_support(member, row, release, runner):
    """Keep the original design scope and separate instrumented images from published inputs."""
    if member == 'load/summary.json':
        run = row['sustained']
        require(run['completed'] == run['count'] == run['proof']['orders'] == 1152
                and run['fills'] == run['proof']['fills'] == 576
                and run['proof']['reconciledLedgers'] == 5
                and run['timeouts'] == run['refused'] == run['undrained'] == 0, member)
    elif member == 'ic/settlement.json':
        claim, = row['claims']
        proof = release['settlement']
        require(row['implementation'] == proof['implementation'] == 'unresolved'
                and row['unconditional'] is False
                and row['status'] == claim['status'] == proof['status'] == 'conditional'
                and claim['id'] == 'application:SettlementOnce' and claim['modelStatus'] == 'bounded'
                and claim['assumptions'] == proof['assumptionIds']
                and sorted(w['name'] for w in claim['witnesses']) == proof['witnesses'], member)
    elif member in ('ic/design.json', 'ic/summary.json'):
        require(row['status'] == 'design-checked' and row['implementation'] == 'unresolved'
                and row['designOnly'] is True and row['qualified'] is False, member)
    else:
        probe = release['rollbackProbe']
        script = 'verification/' + Path(member).with_suffix('.mjs').name
        require(row['scenario']['sha256'] == release['verificationFiles'][script]
                and row['status'] == 'PASS' and row['pocketIc']['sha256'] == runner, member)
        if member == 'probe/route-control.json':
            require(fresh(row, runner, release['manifest']) and probe['releaseWasm'] == CLOSURE_WASM
                    and row['ticks']['submitted'] == probe['releaseSubmissions'], member)
        else:
            stage, = row['stages']
            flight = stage['preflight']
            require(member == 'probe/route-trap.json' and stage['verified'] is True
                    and flight['status'] == 'compiler-policy-match'
                    and row['baseline']['sha256'] == probe['fixture']
                    and stage['candidate']['sha256'] == probe['cleanRebuild']
                    and flight['baseline']['wasm_sha256'] == probe['fixtureWasm']
                    and flight['candidate']['wasm_sha256'] == probe['cleanWasm']
                    and stage['check'] == probe['check'] and row['ticks']['submitted'] == probe['submissions'],
                    member)


def check_evidence(release, cases, runner, sources, archive):
    installed, loads = release['installed'], release['loadTests']
    reports = cases['reports']
    manifest, review = release['manifest'], release['localReview']
    require(len(installed) == 101 and len(loads) == 15 and len(reports) == 78
            and sum(k.startswith('keep-') for k in installed) == 22
            and review['sameRun'] is True and review['manifest'] == cases['manifestSha256'] == manifest
            and cases['manifest'] == str(CLOSURE.relative_to(ROOT)) and cases['wasm'] == CLOSURE_WASM
            and review['sha256'] == PINNED['results/closure-cases.json'][1]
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
    require(len(expected) == 122, 'receipt count')
    copies = cases['closureReceipts']
    require(copies.keys() == {'maker-restart', 'admission-order', 'admission-cost', 'admission-browser',
                              'admission-exit', 'keep-closure'}
            and copies.keys() <= reports.keys(), 'order recovery copies')
    require(release['closureCost']['closureSends'] == 0
            and release['supplementalModels']['checks']['Admission']
            == dict(states=1596, witnesses=10, controls=18), 'order recovery measurements')
    for member, data in members(archive, expected):
        row = json.loads(data)
        if member not in tasks:
            check_support(member, row, release, runner)
            continue
        name, ref = tasks[member]
        if name in copies:
            require(data == copies[name].encode(), name)
        if name == 'keep-closure':
            require(row['baseline']['sha256'] == release['stallBaseline']['manifest']
                    and ref['baseline'] == release['stallBaseline']['wasm']
                    and len(row['stages']) == 2, name)
        require(row['status'] == 'PASS' and row['pocketIc']['sha256'] == runner
                and row['scenario']['sha256'] == ref['scenarioSha256']
                and row['ticks']['submitted'] == ref['submissions'], name)
        if name.startswith('keep-'):
            check_keep(name, row, ref, manifest)
        else:
            require(fresh(row, runner, manifest), name)


# Suffix of the archived proof, key in its release file, injected hook family,
# and the number of deliberate faults. The paired test retained two controls.
PROBES = [
    ('rollback', 'stagesRollback', 'paired', 6),
    ('price-traps', 'priceRollback', 'price', 3),
    ('stage-traps', 'stageDecisionRollback', 'stage', 5),
    ('decision-traps', 'limitDecisionRollback', 'limit', 6),
    ('cancel-traps', 'handleRollback', 'handle', 6),
    ('timeout-traps', 'timeoutRollback', 'stall', 10),
    ('seal-traps', 'sealRollback', 'closure', 5),
]


def check_probe(release, runner, name, data, key, family, count):
    saved = release[key]
    identity, reports = data['identity'], data['reports']
    inputs = release['verificationFiles']
    require(saved['sha256'] == inputs[name] == PINNED[name][1] and data['runner'] == runner
            and identity['manifest'] == release['manifest'] and identity['wasm'] == CLOSURE_WASM
            and identity['wire'] == CLOSURE_WIRE and identity['localSources'] == 305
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
            and flight['baseline']['wasm_sha256'] not in (CLOSURE_WASM, flight['candidate']['wasm_sha256']), name)
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        build = data['builds'][role]
        require(build['manifest'] == ref['sha256'] and build['wasm'] == flight[role]['wasm_sha256']
                and ref['path'] == flight[role]['manifest']
                and (family == 'paired' or build['wire'] == CLOSURE_WIRE), name)
    return stage['check']


def closure_baseline(*, candidate=None, wire_compatibility=None):
    """Match release.baseline_archive's result. The inventory uses original source paths."""
    files = {path: dict(bytes=n, sha256=value) for path, (n, value) in PINNED.items()}
    raw = {path: checked(path, *spec) for path, spec in PINNED.items()}
    manifest = str(CLOSURE.relative_to(ROOT))
    build = json.loads(raw[manifest])
    schema = None
    sums = []
    for row in build['outputs']:
        path = CLOSURE.with_name(Path(row['path']).name)
        key = str(path.relative_to(ROOT))
        require(key not in files, key)
        data = checked(key, row['bytes'], row['sha256'])
        files[key] = dict(bytes=row['bytes'], sha256=row['sha256'])
        sums.append(f"{row['sha256']}  {path.name}")
        if path.name == 'exchange.wire.json':
            schema = json.loads(data)
    sums.append(f"{files[manifest]['sha256']}  {CLOSURE.name}")
    require(sums == raw['exchange/artifacts/closure/exchange.SHA256SUMS'].decode().splitlines()
            and files['exchange/artifacts/closure/exchange.wasm']['sha256'] == CLOSURE_WASM
            and files['exchange/artifacts/closure/exchange.wire.json']['sha256'] == CLOSURE_WIRE, 'generated outputs')

    def saved(suffix):
        return json.loads(raw[f'results/closure-{suffix}.json'])

    release, cases, workload = saved('release'), saved('cases'), saved('workload')
    runner = workload['identity']['profiler']
    require(build['sourceUnchangedDuringBuild'] is True and build['wasmSha256'] == release['wasm']
            == workload['identity']['wasm'] == CLOSURE_WASM and release['manifest'] == files[manifest]['sha256']
            and release['profileSummary'] == files['results/closure-workload.json']['sha256']
            and release['candidateSourceArchive'] == files['results/closure-sources.tar.gz']['sha256']
            and release['localSources'] == cases['localInputs'] == 305, 'release identity')
    wire = wire_identity(release, schema)
    if wire_compatibility is not None:
        require(wire_compatibility(CLOSURE) == wire, 'Wire history')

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
    archive = 'results/closure-sources.tar.gz'
    require(len(sources) == 305, 'source count')
    for name, data in members(raw[archive], {k: v['sha256'] for k, v in sources.items()}):
        require(len(data) == sources[name]['bytes'], name)
    frozen = dict(release['stallBaseline']['frozenInputs'])
    for name in ('src/root/memory/v10.rs', 'src/venue/memory/v8.rs'):
        frozen[name] = sources[name]['sha256']
    require(len(frozen) == 27 and all(sources[k]['sha256'] == digest for k, digest in frozen.items()),
            'inherited layouts')
    if candidate is not None:
        for name, digest in frozen.items():
            require(candidate.get(name) == digest, name)
    original_manifest = str(original.parent / manifest)
    for name, digest in workload['inputs'].items():
        old = release['manifest'] if name == original_manifest else sources[name]['sha256']
        require(old == digest, name)

    check_evidence(release, cases, runner, sources, raw['results/closure-evidence.tar.gz'])
    result = dict(localSources=len(sources), archive=release['candidateSourceArchive'],
                  manifest=release['manifest'], wasm=CLOSURE_WASM, wireCompatibility=wire,
                  frozenInputs=frozen, releaseSha256=files['results/closure-release.json']['sha256'],
                  files=files, receipts=122)
    for suffix, key, family, count in PROBES:
        decision = check_probe(release, runner, f'results/closure-{suffix}.json', saved(suffix), key, family, count)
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
    summary, sources, _ = closure_baseline()
    if args.check:
        print(f"Closure baseline matches {len(summary['files'])} files, {len(sources)} sources, "
              f"{len(summary['frozenInputs'])} frozen inputs and {summary['receipts']} receipts")
    else:
        print(json.dumps(summary, indent=2))

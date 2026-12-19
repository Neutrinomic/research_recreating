"""Verify the frozen pre-closure build from retained files, without using scratch paths."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[2]
STALL = ROOT / "exchange/artifacts/stall/exchange.manifest.json"
STALL_WASM = "a1d8c7d45f73f12dc46a7c34bdc6d61488f8f2c14f4b62f154a01b32635d668f"
STALL_WIRE = "6a6d729992ba12ac7b85f65c0ab96e342f366c8062384b30f422e099d317cfc7"

# The manifest also pins all the generated clients, codecs and runtimes.
PINNED = {
    "exchange/artifacts/stall/exchange.manifest.json": (566454, "21efff2ea49b40d30359a9546f635f32f01b2507a1cdc3f5ef15c6e3bb9dce26"),
    "exchange/artifacts/stall/exchange.SHA256SUMS": (1675, "b8355f9fffcc1f2149d8f29642731d104e2dbe80265c8e424614b7a33bb51178"),
    "results/stall-admission-exit.json": (853, "b771c3190a542451afe82f7637b8a7b9af951c7334604d610313ffc5ae9c9056"),
    "results/stall-cancel-traps.json": (7943, "0bd109d69efdc83bd63552fedaa19cf874e9ffa9b5940bf3dfff251d74494808"),
    "results/stall-cases.json": (457953, "4b0585f548cdd4571c31c4f6dfef26d4bcf396fc51ae2c59882f16590433015e"),
    "results/stall-decision-traps.json": (8097, "55eb2f0a3e4be32d05644eaa9dd70f7b2e042f17ec77e5a0db9ae9503b14da4f"),
    "results/stall-evidence.tar.gz": (68132, "0bc0a03a0ae39b7865ffb6f5f4000894435e7d5979d3b631a9ea4b6349a97f17"),
    "results/stall-price-traps.json": (6891, "4a4f9689afeb2b7a8107c22f6352a692192373f34242a3c472d638dcd04b5fb9"),
    "results/stall-release.json": (595747, "f4def63e6cf718bbb9e0f54aa6f436810b4da06ffee0ef82b79d943b53d911c0"),
    "results/stall-rollback.json": (8031, "b8db3365edb029ddfb309039167bca7d5b315eb8895c962af0d83f2e135ab3a8"),
    "results/stall-sources.tar.gz": (509629, "d358edc36f6dd4595733a680c5ba3f09b56b37778987b5eced60f9c28779aec3"),
    "results/stall-stage-traps.json": (7321, "bf1ec140dc0aa31624ba04b9d5c5c7a4a99781d7b62585459c7a2e3f1787ca85"),
    "results/stall-timeout-traps.json": (8024, "8a2fe2587bbfadf66f1ff24d8db34bce05b873de4276307922fba7f93f2d1f91"),
    "results/stall-workload.json": (25839, "c95d41b237bda6ec41db8051a0317b6dc4a3fb84306d419730476e065bf184bd"),
}


def require(valid, label):
    if not valid:
        raise ValueError(f"Stall baseline mismatch in {label}")


def checked(name, size, digest):
    path = ROOT / name
    require(not path.is_symlink() and path.is_file(), name)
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


def wire_identity(release, schema):
    old = "exchange/artifacts/handles/exchange.wire.json"
    old_ref = release['handlesBaseline']['files'][old]
    before = json.loads(checked(old, old_ref['bytes'], old_ref['sha256']))
    methods = before.pop('methods')
    previous = {m['name']: m for m in methods}
    updates = ['stage_stall_fok', 'stage_stall_limit']
    current = schema.pop('methods')
    expected = dict(previous)
    for name in updates:
        expected[name] = dict(previous[name.replace('stall_', '')], name=name)
    # This pair of images kept identical generated type numbers and definitions.
    record = release['wireCompatibility']
    require(schema == before and len(previous) == len(methods) == 71
            and len(current) == 73 and {m['name']: m for m in current} == expected
            and record['baseline'] == old_ref['sha256']
            and record['candidate'] == STALL_WIRE and record['unchangedMethods'] == 71
            and record['addedUpdates'] == updates and record['addedQueries'] == [], 'Wire')
    return record


def fresh(row, runner, manifest):
    return (row['status'] == 'PASS' and row['assertionsPassed'] is True
            and row['pocketIc']['sha256'] == runner and row['artifact']['sha256'] == manifest
            and row['installedWasmSha256'] == STALL_WASM)


def check_keep(name, row, ref, manifest):
    before = row['baseline']
    prior = ref['baseline']
    checks = ref['check'] if type(ref['check']) is list else [ref['check']]
    require(ref['candidate'] == STALL_WASM and [s['check'] for s in row['stages']] == checks, name)
    for step, stage in enumerate(row['stages'], 1):
        after, flight = stage['candidate'], stage['preflight']
        require(stage['verified'] is True and stage['step'] == step
                and after['sha256'] == manifest and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['manifest'] == before['path']
                and flight['baseline']['wasm_sha256'] == prior
                and flight['candidate']['manifest'] == after['path']
                and flight['candidate']['wasm_sha256'] == STALL_WASM, name)
        if name == 'keep-rejected':
            require(stage['stableUnchanged'] is True
                    and 'Takt shutdown requires drained physical and logical work' in stage['rejection'], name)
        else:
            require('rejection' not in stage, name)
        before, prior = after, STALL_WASM


def check_evidence(release, cases, runner, sources, archive):
    installed, loads = release['installed'], release['loadTests']
    reports = cases['reports']
    manifest, review = release['manifest'], release['localReview']
    require(len(installed) == 96 and len(loads) == 15 and len(reports) == 73
            and sum(k.startswith('keep-') for k in installed) == 21
            and review['sameRun'] is True and review['manifest'] == cases['manifestSha256'] == manifest
            and cases['manifest'] == str(STALL.relative_to(ROOT)) and cases['wasm'] == STALL_WASM
            and review['sha256'] == PINNED['results/stall-cases.json'][1]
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
    require(len(expected) == 117, 'receipt count')
    for member, data in members(archive, expected):
        if member not in tasks:
            continue
        name, ref = tasks[member]
        row = json.loads(data)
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
]


def check_probe(release, runner, name, data, key, family, count):
    saved = release[key]
    identity, reports = data['identity'], data['reports']
    inputs = release['verificationFiles']
    require(saved['sha256'] == inputs[name] == PINNED[name][1] and data['runner'] == runner
            and identity['manifest'] == release['manifest'] and identity['wasm'] == STALL_WASM
            and identity['wire'] == STALL_WIRE and identity['localSources'] == 296
            and identity['inputs'].items() <= inputs.items()
            and saved['traps'] == data['diagnostics'] and len(set(saved['traps'])) == count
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
            and flight['baseline']['wasm_sha256'] not in (STALL_WASM, flight['candidate']['wasm_sha256']), name)
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        build = data['builds'][role]
        require(build['manifest'] == ref['sha256'] and build['wasm'] == flight[role]['wasm_sha256']
                and ref['path'] == flight[role]['manifest']
                and (family == 'paired' or build['wire'] == STALL_WIRE), name)
    return stage['check']


def stall_baseline(*, candidate=None, wire_compatibility=None):
    """Match release.baseline_archive's result. The inventory uses original source paths."""
    files = {path: dict(bytes=n, sha256=value) for path, (n, value) in PINNED.items()}
    raw = {path: checked(path, *spec) for path, spec in PINNED.items()}
    manifest = str(STALL.relative_to(ROOT))
    build = json.loads(raw[manifest])
    schema = None
    sums = []
    for row in build['outputs']:
        path = STALL.with_name(Path(row['path']).name)
        key = str(path.relative_to(ROOT))
        require(key not in files, key)
        data = checked(key, row['bytes'], row['sha256'])
        files[key] = dict(bytes=row['bytes'], sha256=row['sha256'])
        sums.append(f"{row['sha256']}  {path.name}")
        if path.name == 'exchange.wire.json':
            schema = json.loads(data)
    sums.append(f"{files[manifest]['sha256']}  {STALL.name}")
    require(sums == raw['exchange/artifacts/stall/exchange.SHA256SUMS'].decode().splitlines()
            and files['exchange/artifacts/stall/exchange.wasm']['sha256'] == STALL_WASM
            and files['exchange/artifacts/stall/exchange.wire.json']['sha256'] == STALL_WIRE, 'generated outputs')

    def saved(suffix):
        return json.loads(raw[f'results/stall-{suffix}.json'])

    release, cases, workload = saved('release'), saved('cases'), saved('workload')
    runner = workload['identity']['profiler']
    require(build['sourceUnchangedDuringBuild'] is True and build['wasmSha256'] == release['wasm']
            == workload['identity']['wasm'] == STALL_WASM and release['manifest'] == files[manifest]['sha256']
            and release['profileSummary'] == files['results/stall-workload.json']['sha256']
            and release['candidateSourceArchive'] == files['results/stall-sources.tar.gz']['sha256']
            and release['localSources'] == cases['localInputs'] == 296, 'release identity')
    wire = wire_identity(release, schema)
    if wire_compatibility is not None:
        require(wire_compatibility(STALL) == wire, 'Wire history')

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
    archive = 'results/stall-sources.tar.gz'
    require(len(sources) == 296, 'source count')
    for name, data in members(raw[archive], {k: v['sha256'] for k, v in sources.items()}):
        require(len(data) == sources[name]['bytes'], name)
    frozen = release['handlesBaseline']['frozenInputs']
    require(len(frozen) == 25 and all(sources[k]['sha256'] == digest for k, digest in frozen.items()),
            'inherited layouts')
    if candidate is not None:
        for name, digest in frozen.items():
            require(candidate.get(name) == digest, name)
    original_manifest = str(original.parent / manifest)
    for name, digest in workload['inputs'].items():
        old = release['manifest'] if name == original_manifest else sources[name]['sha256']
        require(old == digest, name)

    check_evidence(release, cases, runner, sources, raw['results/stall-evidence.tar.gz'])
    # This additional exit race was recorded separately, after the release gate.
    extra = saved('admission-exit')
    require(fresh(extra, runner, release['manifest']) and extra['ticks']['submitted'] == 133,
            'supplemental exit')
    result = dict(localSources=len(sources), archive=release['candidateSourceArchive'],
                  manifest=release['manifest'], wasm=STALL_WASM, wireCompatibility=wire,
                  frozenInputs=frozen, releaseSha256=files['results/stall-release.json']['sha256'],
                  files=files, receipts=117, supplementalExit=extra['scenario']['sha256'])
    for suffix, key, family, count in PROBES:
        decision = check_probe(release, runner, f'results/stall-{suffix}.json', saved(suffix), key, family, count)
        ref = release[key]
        if family == 'paired':
            result.update(rollback=decision, traps=ref['traps'], controls=ref['controls'])
        elif family == 'price':
            result.update(priceRollback=decision, priceTraps=ref['traps'], priceControls=ref['controls'])
        else:
            result[key] = ref
    return result, sources, ROOT / archive


if __name__ == '__main__':
    print(json.dumps(stall_baseline()[0], indent=2))

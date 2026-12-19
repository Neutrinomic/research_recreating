"""Verify the frozen pre-replacement image and receipts using only retained files."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[2]
POOLS = ROOT / "exchange/artifacts/pools/exchange.manifest.json"
POOLS_WASM = "4a24289f40e777c57a2ffbc0445816e76585140aab0216ae95bef72885165a9f"
POOLS_WIRE = "a934873497f56708455a47b340a143ada3bbe8671552004e605b62c8e19f7c62"

# Every generated output is covered by the pinned manifest and checksum list.
PINNED = {
    "exchange/artifacts/pools/exchange.manifest.json": (579225, "24637bb1732a87c42b14e75160286cdd7de45ea37fd569e4d2cabb0ebe10257f"),
    "exchange/artifacts/pools/exchange.SHA256SUMS": (1675, "79cdfc667ce4e3e5f76083fafb19576e8eed2193cc0c9063f6ba26e9ea18c79f"),
    "results/pools-cancel-traps.json": (8053, "940978b43007459639bf1f22f88f3b6629a7a2bfd625c6f8b4473a4d9204da21"),
    "results/pools-cases.json": (789099, "e06b46da4c37601cf43a7cfbb418f212ec1aaac62c1222dc245c5c3f9c1aaa12"),
    "results/pools-decision-traps.json": (8207, "a5a5b859b87c06afd895694750670690c3f51c2231d488b71cd32f79e7e25e9d"),
    "results/pools-evidence.tar.gz": (69615, "093bc6c6e89129aa73c6412545b210890df0a0fa80d51db484c5bd5227a312af"),
    "results/pools-pool-traps.json": (7835, "a540aa451aac70aed1a7ce8c381429deb7221ab1a6a891cd5f3dc199877c5a13"),
    "results/pools-price-traps.json": (7001, "7ad52390a553efdbf2c3304f26c4fe1fd7a378318456d0a4ff8ec365ff605d1c"),
    "results/pools-quota.json": (850, "fa047347a3016b82c4b1e9366852b68ddeb39b6195e5e6f34d3060640b6af4cb"),
    "results/pools-release.json": (964977, "8b7ad20d500abd454fc7bb58b2b3334872d8addd0d3abd2fb5d4f7179c145bf2"),
    "results/pools-rollback.json": (8141, "9d7e4234cfb710091ab581146ef8498cfa1c6b5e54a64253f332d80db890226e"),
    "results/pools-seal-traps.json": (7820, "28b80c20d626d87d8824f14269a0d4e244107cd3c0116fc958a4fdece3844393"),
    "results/pools-sources.tar.gz": (563264, "401c9684f2b34878010100af64bc41813d43d147a7c1a663e2a250de3f905cde"),
    "results/pools-stage-traps.json": (7431, "caa688eee5bbfe0b7ceafa0d39eddff08c830cc773cb02397474193f3babdef0"),
    "results/pools-timeout-traps.json": (8250, "540ec60522b24e7843b331ca8c6876c1624ec7433b5b2aaf99efc52225fbfcdb"),
    "results/pools-workload.json": (25841, "1b9ac10c20d6047a118f8c391b0cc2c6fc4a5c0307599043984290bfbe83639f"),
}


def require(valid, label):
    if not valid:
        raise ValueError(f"Pools baseline mismatch in {label}")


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
    # New pool DTOs changed generated type numbers. Resolve each reference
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
    old = "exchange/artifacts/closure/exchange.wire.json"
    old_ref = release['closureBaseline']['files'][old]
    before, previous = interface(json.loads(checked(old, old_ref['bytes'], old_ref['sha256'])))
    current, methods = interface(schema)
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8, 64, 128))
    text, flag = dict(k='text'), dict(k='bool')

    def record(**fields):
        return dict(k='record', fields=[dict(name=k, value=v) for k, v in fields.items()])

    receipt = record(code=u8, op=u8, key=u64, pool_id=u64, name=text, isolated=flag,
                     amount=u128, wallet_after=u128, cash_after=u128, revision=u64, when_ns=u64)
    row = record(pool_id=u64, name=text, isolated=flag, cash=u128, revision=u64)
    account = record(code=u8, revision=u64, free=u128, held=u128, locked=u128, cash=u128,
                     pools=dict(k='list', item=row))
    expected = dict(previous)
    for name, args in dict(pool_account=[], pool_receipt=[u64], create_pool=[u64,text,flag],
                           fund_pool=[u64,u64,u128], return_pool_cash=[u64,u64,u128],
                           close_unused_pool_key=[u64]).items():
        method = previous['wallet_status' if name.startswith('pool_') else 'order']
        result = account if name == 'pool_account' else receipt
        expected[name] = dict(method, name=name, request=dict(method['request'], items=args),
                              response=dict(method['response'], items=[result]))
    wire = release['wireCompatibility']
    require(current == before and len(previous) == 75 and len(methods) == 81
            and methods == expected and wire['baseline'] == old_ref['sha256']
            and wire['candidate'] == POOLS_WIRE and wire['unchangedMethods'] == 75
            and wire['addedUpdates'] == ['close_unused_pool_key', 'create_pool', 'fund_pool', 'return_pool_cash']
            and wire['addedQueries'] == ['pool_account', 'pool_receipt'], 'Wire')
    return wire


def fresh(row, runner, manifest):
    return (row['status'] == 'PASS' and row['assertionsPassed'] is True
            and row['pocketIc']['sha256'] == runner and row['artifact']['sha256'] == manifest
            and row['installedWasmSha256'] == POOLS_WASM)


def check_quota(release, runner, row):
    """The full closure quota rehearsal was retained separately from the archive."""
    name = 'results/pools-quota.json'
    files = release['verificationFiles']
    saved = release['poolQuota']
    require(fresh(row, runner, release['manifest'])
            and saved['manifest'] == release['manifest']
            and saved['sha256'] == files[name] == PINNED[name][1]
            and row['ticks'] == dict(submitted=324, asynchronous=0, completed=0)
            and saved['submissions'] == row['ticks']['submitted']
            and saved['scenarioSha256'] == row['scenario']['sha256']
            == files['verification/pools/recovery-quota.mjs'], 'pool quota')


def check_pools(release, sources):
    """Cross-check the measurements and arithmetic with the pinned release inputs."""
    files = release['verificationFiles']
    bounds = release['poolBounds']
    require(bounds['parameters'] == dict(seats=16, pools=1024, journal=65536, legacy=1024,
                                         depositRows=48, ceiling=str(48 * 10**25), wallet=str(10**28))
            and len(bounds['obligations']) == 9
            and len(bounds['inputs']) == 5, 'cash parameters')
    for path, digest in bounds['inputs'].items():
        expected = sources[path.removeprefix('exchange/')]['sha256'] if path.startswith('exchange/') else files[path]
        require(expected == digest, path)
    supplemental = release['supplementalModels']
    for name, states, controls in [('PoolFunding', 305, 26), ('PoolClosure', 620, 18)]:
        path = name.lower() + '/summary.json'
        require(supplemental['checks'][name] == dict(states=states, witnesses=9, controls=controls)
                and supplemental['summaries'][path] == files['verification/' + path], name)
    results = release['journeys']
    missing, browser, trade = (results[k] for k in ('pool-missing', 'pool-browser', 'pool-trade'))
    require(missing['closed'] == missing['existing'] == missing['lostClosure'] == 1
            and missing['lateCode'] == 10 and missing['unchangedLedgers'] == trade['reconciled'] == 5
            and missing['restored'] == browser['restored'] == '250000000'
            and browser['fundingWrites'] == browser['returnWrites'] == 1
            and browser['openingOrders'] == 0 and browser['pausedReturn'] is True
            and browser['funded'] == trade['cashAfter'] == '50000000'
            and trade['deficit'] == '1', 'cash recovery')

    raw, cost = results['pool-cost'], release['poolCost']
    require(raw['owners'] == raw['quotaRefusals'] == 2 and raw['pools'] == 128
            and raw['retained'] == 386 and raw['unchangedLedgers'] == 5
            and len(raw['windows']) == cost['windows'] == cost['executions'] == 428
            and cost['updates'] == 406 and cost['queries'] == 22
            and cost['sends'] == cost['timerSets'] == cost['timerDispatches'] == 0, 'pool profile')
    totals = {}
    for window in raw['windows']:
        label = window['label']
        row, = window['rows']
        obs = dict(zip(raw['columns'], row, strict=True))
        require(obs['sent'] == obs['timerSet'] == 0 and obs['instructions'] > 0, label)
        totals[label] = totals.get(label, 0) + obs['instructions']
    require(totals == raw['instructions'] and sum(totals.values()) == cost['instructions']
            and all(cost['operations'][k]['count'] == 128 and cost['operations'][k]['instructions'] == totals[k]
                    for k in ('create', 'fund', 'return')), 'pool instruction totals')


def check_keep(name, row, ref, manifest):
    before = row['baseline']
    prior = ref['baseline']
    checks = ref['check'] if type(ref['check']) is list else [ref['check']]
    require(ref['candidate'] == POOLS_WASM and [s['check'] for s in row['stages']] == checks, name)
    for step, stage in enumerate(row['stages'], 1):
        after, flight = stage['candidate'], stage['preflight']
        require(stage['verified'] is True and stage['step'] == step
                and after['sha256'] == manifest and flight['status'] == 'compiler-policy-match'
                and flight['baseline']['manifest'] == before['path']
                and flight['baseline']['wasm_sha256'] == prior
                and flight['candidate']['manifest'] == after['path']
                and flight['candidate']['wasm_sha256'] == POOLS_WASM, name)
        if name == 'keep-rejected':
            require(stage['stableUnchanged'] is True
                    and 'Takt shutdown requires drained physical and logical work' in stage['rejection'], name)
        else:
            require('rejection' not in stage, name)
        before, prior = after, POOLS_WASM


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
            require(fresh(row, runner, release['manifest']) and probe['releaseWasm'] == POOLS_WASM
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
    require(len(installed) == 106 and len(loads) == 15 and len(reports) == 83
            and sum(k.startswith('keep-') for k in installed) == 23
            and release['exitAcceptance']['publicRelease'] == 'blocked'
            and len(review['cases']) == 22 and len(release['verificationFiles']) == 386
            and release['native'] == 215 and release['decimalTests'] == 172
            and len(release['nativeWitnessReplay']['witnesses']) == 14
            and review['sameRun'] is True and review['manifest'] == cases['manifestSha256'] == manifest
            and cases['manifest'] == str(POOLS.relative_to(ROOT)) and cases['wasm'] == POOLS_WASM
            and review['sha256'] == PINNED['results/pools-cases.json'][1]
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
    require(len(expected) == 127, 'receipt count')
    copies = dict(cases['closureReceipts'])
    require(copies.keys() == {'maker-restart', 'admission-order', 'admission-cost', 'admission-browser',
                              'admission-exit', 'keep-closure'}
            and copies.keys() <= reports.keys(), 'order recovery copies')
    pools = cases['poolReceipts']
    require(pools.keys() == {'pool-trade', 'pool-browser', 'pool-missing', 'pool-cost', 'keep-pools'}
            and pools.keys() <= reports.keys(), 'pool copies')
    copies.update(pools)
    require(release['closureCost']['closureSends'] == 0
            and release['supplementalModels']['checks']['Admission']
            == dict(states=1596, witnesses=10, controls=18), 'order recovery measurements')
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
        if name == 'keep-pools':
            require(row['baseline']['sha256'] == release['closureBaseline']['manifest']
                    and ref['baseline'] == release['closureBaseline']['wasm']
                    and len(row['stages']) == 2, name)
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
    ('pool-traps', 'poolRollback', 'pool', 6),
]


def check_probe(release, runner, name, data, key, family, count):
    saved = release[key]
    identity, reports = data['identity'], data['reports']
    inputs = release['verificationFiles']
    require(saved['sha256'] == inputs[name] == PINNED[name][1] and data['runner'] == runner
            and identity['manifest'] == release['manifest'] and identity['wasm'] == POOLS_WASM
            and identity['wire'] == POOLS_WIRE and identity['localSources'] == 315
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
            and flight['baseline']['wasm_sha256'] not in (POOLS_WASM, flight['candidate']['wasm_sha256']), name)
    for role, ref in [('baseline', trap['baseline']), ('candidate', stage['candidate'])]:
        build = data['builds'][role]
        require(build['manifest'] == ref['sha256'] and build['wasm'] == flight[role]['wasm_sha256']
                and ref['path'] == flight[role]['manifest']
                and (family == 'paired' or build['wire'] == POOLS_WIRE), name)
    return stage['check']


def pools_baseline(*, candidate=None, wire_compatibility=None):
    """Match release.baseline_archive's result. The inventory uses original source paths."""
    files = {path: dict(bytes=n, sha256=value) for path, (n, value) in PINNED.items()}
    raw = {path: checked(path, *spec) for path, spec in PINNED.items()}
    manifest = str(POOLS.relative_to(ROOT))
    build = json.loads(raw[manifest])
    schema = None
    sums = []
    for row in build['outputs']:
        path = POOLS.with_name(Path(row['path']).name)
        key = str(path.relative_to(ROOT))
        require(key not in files, key)
        data = checked(key, row['bytes'], row['sha256'])
        files[key] = dict(bytes=row['bytes'], sha256=row['sha256'])
        sums.append(f"{row['sha256']}  {path.name}")
        if path.name == 'exchange.wire.json':
            schema = json.loads(data)
    sums.append(f"{files[manifest]['sha256']}  {POOLS.name}")
    require(sums == raw['exchange/artifacts/pools/exchange.SHA256SUMS'].decode().splitlines()
            and files['exchange/artifacts/pools/exchange.wasm']['sha256'] == POOLS_WASM
            and files['exchange/artifacts/pools/exchange.wire.json']['sha256'] == POOLS_WIRE, 'generated outputs')

    def saved(suffix):
        return json.loads(raw[f'results/pools-{suffix}.json'])

    release, cases, workload = saved('release'), saved('cases'), saved('workload')
    runner = workload['identity']['profiler']
    require(build['sourceUnchangedDuringBuild'] is True and build['wasmSha256'] == release['wasm']
            == workload['identity']['wasm'] == POOLS_WASM and release['manifest'] == files[manifest]['sha256']
            and release['profileSummary'] == files['results/pools-workload.json']['sha256']
            and release['candidateSourceArchive'] == files['results/pools-sources.tar.gz']['sha256']
            and release['localSources'] == cases['localInputs'] == 315, 'release identity')
    wire = wire_identity(release, schema)
    if wire_compatibility is not None:
        require(wire_compatibility(POOLS) == wire, 'Wire history')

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
    archive = 'results/pools-sources.tar.gz'
    require(len(sources) == 315, 'source count')
    for name, data in members(raw[archive], {k: v['sha256'] for k, v in sources.items()}):
        require(len(data) == sources[name]['bytes'], name)
    frozen = dict(release['closureBaseline']['frozenInputs'])
    for name in ('src/root/memory/v11.rs', 'src/venue/memory/v9.rs'):
        frozen[name] = sources[name]['sha256']
    require(len(frozen) == 29 and all(sources[k]['sha256'] == digest for k, digest in frozen.items()),
            'inherited layouts')
    if candidate is not None:
        for name, digest in frozen.items():
            require(candidate.get(name) == digest, name)
    original_manifest = str(original.parent / manifest)
    for name, digest in workload['inputs'].items():
        old = release['manifest'] if name == original_manifest else sources[name]['sha256']
        require(old == digest, name)

    check_evidence(release, cases, runner, sources, raw['results/pools-evidence.tar.gz'])
    check_quota(release, runner, saved('quota'))
    check_pools(release, sources)
    result = dict(localSources=len(sources), archive=release['candidateSourceArchive'],
                  manifest=release['manifest'], wasm=POOLS_WASM, wireCompatibility=wire,
                  frozenInputs=frozen, releaseSha256=files['results/pools-release.json']['sha256'],
                  files=files, receipts=127, poolQuota=release['poolQuota'])
    for suffix, key, family, count in PROBES:
        decision = check_probe(release, runner, f'results/pools-{suffix}.json', saved(suffix), key, family, count)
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
    summary, sources, _ = pools_baseline()
    if args.check:
        print(f"Pools baseline matches {len(summary['files'])} files, {len(sources)} sources, "
              f"{len(summary['frozenInputs'])} frozen inputs and {summary['receipts']} receipts")
    else:
        print(json.dumps(summary, indent=2))

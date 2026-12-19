"""Verify the earlier PocketIC experiment and compare like-for-like R-10 requests.

The retained gzip contains four unmodified UTF-8 files, the initial build
manifest, scenario, PocketIC receipt and stdout. It runs no archived code.
The initial image was copied to scratch after its original directory was
reused. Recreate that path-only manifest relocation and check the exact
manifest consumed by the SDK. No comparison depends on the scratch directory.
"""
import gzip
from hashlib import sha256
import json
from pathlib import Path

if __package__:
    from .cost import _validate, replacement_cost
else:
    from cost import _validate, replacement_cost


HERE = Path(__file__).resolve().parent
OLD = 'be33c233a6549610840465b0f0a32adaf503804c658c603eea69e8fac3c62484'
MANIFEST = '70347da077b8a932f2633ad7b0cccc9ffa1307d593998811fa4048be3f5bd329'
SCENARIO = '71f972a1bcb05092eb9bdb0db8660ca41a279e81fc3e5ac08588642e2083d420'
RUNNER = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
BUNDLE = 'cd9aa3c836562106db37bb514a052d7903725fd8f5de84de14a58436c6966f4b'


def digest(raw):
    return sha256(raw).hexdigest()


def _read(require):
    compressed = (HERE / 'before-wake.json.gz').read_bytes()
    require(digest(compressed) == BUNDLE, 'different prior R-10 evidence')
    files = json.loads(gzip.decompress(compressed))
    require(set(files) == {'exchange.manifest.json', 'replace-cost.mjs', 'replace-cost.json', 'replace-cost.log'},
            'incomplete prior R-10 files')
    original = files['exchange.manifest.json'].encode()
    scenario = files['replace-cost.mjs'].encode()
    current = (HERE.parent / 'replace-cost.mjs').read_bytes()
    require(scenario.partition(b'function counters(')[0] == current.partition(b'function counters(')[0]
            and scenario.partition(b'export async function seed(')[2] == current.partition(b'export async function seed(')[2],
            'different fixture, requests or assertions outside the R-10 profiler')
    ticket = json.loads(files['replace-cost.json'])
    require(digest(original) == MANIFEST and digest(scenario) == SCENARIO
            and ticket['status'] == 'PASS' and ticket['assertionsPassed'] is True
            and ticket['installedWasmSha256'] == OLD and ticket['pocketIc']['sha256'] == RUNNER
            and ticket['scenario']['sha256'] == SCENARIO and ticket['scenario']['bytes'] == len(scenario),
            'wrong prior R-10 scenario, runner or image')
    prior = json.loads(original)
    original_dir = Path(prior['outputs'][0]['path']).parent
    relocated_dir = Path(ticket['artifact']['path']).parent
    relocated = original.replace(bytes(original_dir), bytes(relocated_dir))
    require(ticket['artifact']['sha256'] == digest(relocated)
            and ticket['artifact']['bytes'] == len(relocated)
            and Path(ticket['scenario']['path']).parent.parent == relocated_dir.parent
            and prior['wasmSha256'] == OLD and prior['sourceUnchangedDuringBuild'] is True,
            'prior SDK manifest differs beyond its relocated output paths')
    lines = files['replace-cost.log'].splitlines()
    require(len(lines) == 2 and lines[1] ==
            f'Local fresh-install test passed. Report: {relocated_dir.parent}/replace-cost.json',
            'incomplete prior R-10 log')
    identity = dict(bundle=BUNDLE, manifest=MANIFEST, relocatedManifest=digest(relocated),
                    wasm=OLD, scenario=SCENARIO, candidateScenario=digest(current), runner=RUNNER,
                    receipt=digest(files['replace-cost.json'].encode()),
                    log=digest(files['replace-cost.log'].encode()))
    return prior, json.loads(lines[0]), identity


def _sources(before, require):
    current = (HERE.parents[1] / 'exchange/artifacts/replacements/exchange.manifest.json').read_bytes()
    after = json.loads(current)
    require(before['compiler'] == after['compiler'] and after['sourceUnchangedDuringBuild'] is True
            and after['wasmSha256'] != OLD, 'different compiler or no candidate change')

    def inventory(manifest, section):
        rows = manifest[section]
        items = {r['path']: r['sha256'] for r in rows}
        require(len(items) == len(rows), f'duplicate {section} in R-10 comparison')
        return items

    old, new = (inventory(m, 'sources') for m in (before, after))
    outputs, candidate = (inventory(m, 'outputs') for m in (before, after))
    directory = Path(before['outputs'][0]['path']).parent
    wire = str(directory / 'exchange.wire.json')
    wasm = str(directory / 'exchange.wasm')
    require(outputs[wire] == candidate[wire] and outputs[wasm] == OLD
            and candidate[wasm] == after['wasmSha256'], 'R-10 image or Wire changed unexpectedly')
    changed = ['client/desk.js', 'src/venue/mod.rs', 'src/venue/timer.rs']
    require(old.keys() == new.keys() and {p for p in old if old[p] != new[p]}
            == {str(directory.parents[1] / name) for name in changed},
            'R-10 comparison changed inputs beyond the desk and scheduler')
    return dict(candidateManifest=digest(current), candidateWasm=after['wasmSha256'],
                wire=outputs[wire], sourceCount=len(old), changedSources=changed)


def compare(data, require):
    """Return exact costs for this local workload. No timed or staged orders."""
    after = replacement_cost(data, require)
    manifest, old, identity = _read(require)
    before = _validate(old, require, prior=True)
    identity.update(_sources(manifest, require))
    for i, (a, b) in enumerate(zip(old['windows'], data['windows'], strict=True)):
        require((a['owner'], a['label'], a['bytes'], a['row'][:7]) ==
                (b['owner'], b['label'], b['bytes'], b['row'][:7]),
                f'R-10 comparison changed request, decision or Wire length at {i}')
    require(before['timerDispatches'] == before['sends'] == 256 and after['sends'] == 0
            and before['executions'] == 1104 and after['executions'] == after['windows'] == 336,
            'unexpected number of R-10 self-dispatches')

    def summary(profile):
        return {key: profile[key] for key in ('instructions', 'dispatchInstructions', 'executions',
                                             'sends', 'externalSends', 'timerSets', 'timerDispatches')} | {
            'cycleDelta': sum(r['cycleDelta'] for r in profile['operations'].values())}

    first, last = summary(before), summary(after)
    saved = {k: first[k] - last[k] for k in first}
    require(saved['instructions'] > 0 and saved['cycleDelta'] > 0,
            'no aggregate instruction or cycle saving on the R-10 schedule')
    return dict(identity=identity, windows=after['windows'], before=first, after=last, saved=saved,
                priorOperations=before['operations'], priorCompactions=before['compactInstructions'])


if __name__ == '__main__':
    from argparse import ArgumentParser
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('log', type=Path, help='Current PocketIC replace-cost.log')

    def check(ok, detail):
        if not ok:
            raise ValueError(detail)

    report, = [json.loads(line) for line in parser.parse_args().log.read_text().splitlines()
               if line.startswith('{"journey":"R-10"')]
    print(json.dumps(compare(report, check), indent=2))

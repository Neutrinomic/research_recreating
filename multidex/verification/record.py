#!/usr/bin/env python3
"""Archive installed observations for manual review before changing the case register."""
import argparse
import json
from pathlib import Path
from release import (APP, ROOT, EXTRA_KEEP, OBSERVATIONS, OPERATOR_INPUTS, check_ref, digest,
                     journey_details, keep_stage, local_sources, read, require)


def capture(run, additional):
    run, additional = run.resolve(), additional.resolve()
    pinned = read(run / 'verify.json')
    manifest = Path(pinned['manifest'])
    build = read(manifest)
    wasm = manifest.with_name('exchange.wasm')
    require(digest(wasm) == build['wasmSha256'] == pinned['wasm_sha256'], 'image mismatch')
    sources = local_sources(build)
    for path, ref in sources.items():
        check_ref(ref, APP / path)
    result = {
        'scope': 'Local PocketIC. Test identities and valueless ICRC assets.',
        'manifest': str(manifest.relative_to(ROOT)), 'manifestSha256': digest(manifest),
        'applicationRoot': str(APP), 'localInputs': len(sources),
        'extraInputs':{name:digest(ROOT / name) for name in OPERATOR_INPUTS},
        'wasm': digest(wasm), 'reports': {}, 'closureReceipts': {}, 'poolReceipts': {}, 'replacementReceipts': {},
        'stagedReplacementReceipts': {}, 'guardReceipts': {}, 'journeys': journey_details(run, additional),
    }
    for name in (*OBSERVATIONS, *EXTRA_KEEP, 'desk'):
        folder = run if name == 'desk' else additional
        file = folder / (name + '.json')
        row = read(file)
        source = APP / 'test/desk.mjs' if name == 'desk' else ROOT / 'verification' / (name + '.mjs')
        check_ref(row['scenario'], source if name == 'desk' else folder / 'verification' / (name + '.mjs'))
        require(row['status'] == 'PASS' and row['scenario']['sha256'] == digest(source),
                f'mismatched test {name}')
        if name in EXTRA_KEEP:
            result['journeys'][name] = keep_stage(row, file, manifest, result['wasm'])['check']
        else:
            check_ref(row['artifact'], manifest)
            require(row['assertionsPassed'] is True and row['installedWasmSha256'] == result['wasm'],
                    f'unexpected installed image or failed test {name}')
        if name in {'maker-restart','admission-order','admission-browser','admission-exit','admission-cost','keep-closure'}:
            result['closureReceipts'][name] = file.read_text()
        if name in {'pool-trade','pool-cost','pool-browser','pool-missing','keep-pools'}:
            result['poolReceipts'][name] = file.read_text()
        if name in {'replace-trade','replace-cost','replace-browser','keep-replacements'}:
            result['replacementReceipts'][name] = file.read_text()
        if name in {'stage-replace-trade','stage-replace-capacity','stage-replace-browser','keep-stage-replace','stage-replace-exit','stage-replace-sell'}:
            result['stagedReplacementReceipts'][name] = file.read_text()
        if name in {'guard-orders','guard-trade','guard-browser','keep-guard'}:
            result['guardReceipts'][name] = file.read_text()
        result['reports'][name] = dict(receiptSha256=digest(file), scenario=str(source.relative_to(ROOT)),
                                       sourceSha256=digest(source), runner=row['pocketIc']['sha256'],
                                       submissions=row['ticks']['submitted'])
    require(len({row['runner'] for row in result['reports'].values()}) == 1, 'mixed simulators')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', type=Path)
    parser.add_argument('additional', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    evidence = capture(args.run, args.additional)
    with args.output.open('x') as out:
        print(json.dumps(evidence, indent=2), file=out)

#!/usr/bin/env python3
"""Build a disposable PocketIC fixture from the manifest, with two explicit IC traps."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import subprocess
import os
import shutil

APP = Path(__file__).resolve().parents[2] / 'exchange'
SCENARIO = APP.parent / 'verification/route-trap.mjs'
PATCH = {
    'src/spot/route.rs': ('    commit_leg(d, i, sale)?;', '''    commit_leg(d, i, sale)?;
    if a.key == 43 && d.books.fills == 1 && d.books.orders[i].status == FILLED {
        cdk_rsx::trap("LOCAL_TEST_PROJECTED_SALE");
    }'''),
    'src/lib.rs': ('    code(runtime::submit(&a))', '''    let result = runtime::submit(&a);
    if a.op == 18 && a.key == 45 && result == 0
        && runtime::inspect(|d| d.vault[0] + d.treasury[0] == 600_000) {
        cdk_rsx::trap("LOCAL_TEST_AFTER_RECHAIN");
    }
    code(result)'''),
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sources(manifest, directory, *, patched=False):
    result = {}
    for entry in json.loads(manifest.read_bytes())['sources']:
        src = Path(entry['path'])
        if src.is_relative_to(directory):
            rel = src.relative_to(directory)
            if rel.parts[0] in ('target', 'artifacts'):
                continue
            require('..' not in rel.parts and not src.is_symlink() and str(rel) not in result,
                    f'bad source {rel}')
            value = hashlib.sha256(expected(str(rel))).hexdigest() if patched else sha(src)
            require(entry['sha256'] == value, f'bad input digest at {rel}')
            result[str(rel)] = entry['sha256']
    return result


def expected(relative):
    data = (APP / relative).read_bytes()
    if relative not in PATCH:
        return data
    find, replace = PATCH[relative]
    require(data.count(find.encode()) == 1, f'different test hook site in {relative}')
    return data.replace(find.encode(), replace.encode())


def verify(directory, candidate):
    fixture = directory / 'probe'
    test = fixture / 'artifacts/trap/exchange.manifest.json'
    clean = fixture / 'artifacts/clean/exchange.manifest.json'
    for manifest in (test, clean, candidate):
        require(json.loads(manifest.read_bytes())['wasmSha256'] == sha(manifest.with_name('exchange.wasm')),
                f'wrong Wasm in {manifest}')
    old = sources(candidate, APP)
    require(sources(clean, fixture) == old, 'clean fixture differs from the release source set')
    new = sources(test, fixture, patched=True)
    require(new.keys() == old.keys() and set(PATCH) == {k for k in old if old[k] != new[k]},
            'fixture must contain exactly the two instrumented source changes')
    require(sha(test.with_name('exchange.wire.json')) == sha(clean.with_name('exchange.wire.json'))
            == sha(candidate.with_name('exchange.wire.json')), 'instrumentation changed the wire schema')
    require(sha(test.with_name('exchange.wasm')) != sha(candidate.with_name('exchange.wasm')),
            'probe must be a separate image')
    require(sha(clean.with_name('exchange.wasm')) != sha(test.with_name('exchange.wasm')),
            'instrumentation is present on both sides of KEEP')
    return test, clean


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', type=Path)
    args = parser.parse_args()
    candidate = args.candidate.resolve()
    out = Path(tempfile.mkdtemp(prefix='trap.', dir=APP / 'target'))
    print(f'Local rollback fixture in {out}', flush=True)
    fixture = out / 'probe'
    for name in sources(candidate, APP):
        target = fixture / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(expected(name))
    subprocess.run(['bash','build.sh','artifacts/trap'],cwd=fixture,
                   env={**os.environ,'CARGO_NET_OFFLINE':'true'},check=True)
    finish(out, candidate)


def finish(out, candidate):
    # The compiler policy includes path remaps. Use the same build root
    # throughout the rehearsal and restore the exact original sources there.
    fixture = out / 'probe'
    for name in PATCH:
        shutil.copyfile(APP / name, fixture / name)
    subprocess.run(['bash','build.sh','artifacts/clean'], cwd=fixture,
                   env={**os.environ,'CARGO_NET_OFFLINE':'true'},check=True)
    test, clean = verify(out, candidate)
    rehearse(out, candidate, test, clean)


def rehearse(out, candidate, test, clean):
    scenario = out / 'verification' / SCENARIO.name
    scenario.parent.mkdir(exist_ok=True)
    shutil.copyfile(SCENARIO, scenario)
    control = scenario.with_name('route-control.mjs')
    shutil.copyfile(SCENARIO.with_name(control.name), control)
    if not (out / 'exchange').exists():
        (out / 'exchange').mkdir()
        (out / 'exchange/test').symlink_to(APP / 'test')
        (out / 'node_modules').symlink_to(APP / 'test/node_modules')
    subprocess.run(['cdk-rsx','upgrade','rehearse','--baseline',test,'--candidate',clean,
                    '--scenario',scenario,'--output',out/'route-trap.json'], cwd=APP, check=True)
    subprocess.run(['cdk-rsx','test','--artifact',candidate,'--scenario',control,
                    '--output',out/'route-control.json'], cwd=APP, check=True)


if __name__ == '__main__':
    main()

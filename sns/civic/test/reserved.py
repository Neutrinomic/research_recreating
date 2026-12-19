"""Reproduce the Funds watermark on a separately identified local test image."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

FILES = tuple(map(Path, ('Cargo.lock', 'Cargo.toml', 'build.rs', 'rust-toolchain.toml')))
CASES = ('trial', 'checkpoint', 'mixed', 'many', 'long')
LIMIT = b'pub(crate) const FUNDS_EXIT_SLOTS: u64 = 4 * crate::types::MAX_NEURONS;'
REDUCED = b'pub(crate) const FUNDS_EXIT_SLOTS: u64 = MAX_RECORDS - 6;'


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


EXIT_LIMIT = {Path('src/audit/mod.rs'): (LIMIT, REDUCED)}

def sources(limits=EXIT_LIMIT):
    for path in (*FILES, *sorted(p for p in Path('src').rglob('*') if p.is_file())):
        data = path.read_bytes()
        if path in limits:
            initial, reduced = limits[path]
            require(data.count(initial) == 1, 'unexpected ordinary allowance in '+str(path))
            data = data.replace(initial, reduced)
        yield path, data


def run(cli, out, cases=CASES, limits=EXIT_LIMIT):
    out.mkdir()
    folder = out / 'source'
    for path, data in sources(limits):
        (folder / path).parent.mkdir(parents=True, exist_ok=True)
        (folder / path).write_bytes(data)
    build = out / 'build'
    manifest = build / 'civic.manifest.json'
    env = dict(os.environ, CARGO_NET_OFFLINE='true',
               CARGO_TARGET_DIR=str(Path('target/journey-wake-cache').resolve()))
    with (out / 'build.log').open('wb') as log:
        subprocess.run([cli, 'build', '--offline', '--locked', '--out-dir', str(build)],
                       cwd=folder, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
        subprocess.run([cli, 'verify', str(manifest)], cwd=folder, env=env,
                       stdout=log, stderr=subprocess.STDOUT, check=True)
    for name in cases:
        case = out / name
        case.mkdir()
        with (case / 'session.log').open('wb') as log:
            subprocess.run([cli, 'test', '--artifact', str(manifest),
                            '--scenario', 'test/reserved/'+name+'.mjs',
                            '--output', str(case/'receipt.json')],
                           env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
        print('Passed on reduced capacity copy', name, flush=True)


def audit(out, ordinary, server, cases=CASES, limits=EXIT_LIMIT):
    manifest = out / 'build/civic.manifest.json'
    data = json.loads(manifest.read_bytes())
    wasm = digest(out / 'build/civic.wasm')
    require(data['sourceUnchangedDuringBuild'] and not data['features']
            and wasm == data['wasmSha256'] and wasm != ordinary, 'wrong capacity test image')
    recorded = {Path(item['path']): item['sha256'] for item in data['sources']}
    root, = [path.parent for path in recorded if path.parts[-2:] == ('source', 'Cargo.toml')]
    inputs = {path.relative_to(root): sha for path, sha in recorded.items()
              if path.is_relative_to(root)}
    require(inputs == {path: hashlib.sha256(body).hexdigest() for path, body in sources(limits)},
            'capacity test must change only the protected threshold')
    for path, sha in inputs.items():
        require(sha == digest(out / 'source' / path), 'changed disposable source')
    for name in cases:
        receipt = json.loads((out / name / 'receipt.json').read_bytes())
        require(receipt['status'] == 'PASS' and receipt['assertionsPassed'] is True
                and receipt['installedWasmSha256'] == wasm
                and receipt['artifact']['sha256'] == digest(manifest)
                and receipt['pocketIc']['sha256'] == server
                and receipt['scenario']['sha256'] == digest(Path('test/reserved', name+'.mjs')),
                'unlinked quota rehearsal '+name)
    return len(cases)


if __name__ == '__main__':
    cli, manifest, directory = sys.argv[1:]
    out = Path(directory).resolve()
    run(shutil.which(cli) or cli, out)
    ordinary = json.loads(Path(manifest).read_bytes())['wasmSha256']
    count = audit(out, ordinary, digest(Path(os.environ['POCKET_IC_BIN'])))
    print('Verified', count, 'installed scenarios separately from the ordinary build.')

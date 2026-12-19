#!/usr/bin/env python3
"""Preview disposable Cargo build directories. Use --apply when probes are idle,
or --run verification/guard/rollback.py ... to clean only that script's new
fixtures after success. All source copies, binaries and evidence stay in place.
"""
import argparse
from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import sys
import time

TARGET = Path(__file__).resolve().parents[1] / 'exchange/target'
FIXTURE = re.compile(r'(?:paired-rollback|direct-rollback|replace-rule|trap)\.[a-z0-9_]{8}')
WIRE = 'cdk-rsx-wire-descriptor'
RELEASES = ('release', 'wasm64-unknown-unknown/release',
            f'{WIRE}/release', f'{WIRE}/x86_64-unknown-linux-gnu/release')


def checked(path):
    if path.resolve(strict=True) != path or path.is_mount():
        raise ValueError(f'unsafe path {path}')
    return path


def digest(path):
    with checked(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def verify(directory):
    manifest = checked(directory / 'exchange.manifest.json')
    data = json.loads(manifest.read_bytes())
    sums = {name: sha for sha, name in (line.split() for line in
            checked(directory / 'exchange.SHA256SUMS').read_text().splitlines())}
    if data['package'] != 'exchange' or sums[manifest.name] != digest(manifest):
        raise ValueError(f'invalid manifest {manifest}')
    outputs = {}
    for entry in data['outputs']:
        path = Path(entry['path'])
        if path.parent != directory or digest(path) != entry['sha256'] or sums[path.name] != entry['sha256']:
            raise ValueError(f'invalid output {path}')
        outputs[path.name] = entry['sha256']
    if outputs['exchange.wasm'] != data['wasmSha256'] or 'exchange.wire.json' not in outputs:
        raise ValueError(f'incomplete outputs {manifest}')
    return outputs['exchange.raw.wasm']


def clean(out, apply, fresh=False):
    probe = checked(out / 'probe')
    cache = checked(probe / 'target')
    releases = [checked(cache / name) for name in RELEASES]
    builds = [checked(r / 'build') for r in releases if (r / 'build').exists()]
    if not builds:
        return False
    kinds = ('clean', 'changed') if out.name.startswith('replace-rule.') else ('trap', 'clean')
    artifacts = [checked(probe / 'artifacts' / kind) for kind in kinds]
    if not fresh and any(time.time() - p.stat().st_mtime < 3600 for p in [out, *artifacts, *builds]):
        raise ValueError('fixture modified within the last hour')

    # Hold the SDK and Cargo locks while checking the retained copies and pruning.
    with ExitStack() as stack:
        locks = [r / name for r in releases for name in
                 ('.cargo-lock', '.cargo-build-lock', '.cargo-artifact-lock')]
        for root in [cache, *artifacts]:
            sdk = list(checked(root / '.cdk-rsx-build-locks').glob('*.lock'))
            if not sdk:
                raise ValueError(f'missing SDK locks in {root}')
            locks.extend(sdk)
        for lock in locks:
            stream = stack.enter_context(checked(lock).open('rb'))
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        first, last = map(verify, artifacts)
        if first == last or last != digest(releases[1] / 'exchange.wasm'):
            raise ValueError('raw Wasm mismatch')
        for build in builds:
            if not build.is_dir():
                raise ValueError(f'unsafe build tree {build}')
            for root, dirs, files in os.walk(build):
                if os.path.ismount(root) or any(os.path.islink(os.path.join(root, n)) for n in dirs + files):
                    raise ValueError(f'unsafe build tree {build}')
        print('Cleaning' if apply else 'Would clean', out.name, len(builds), 'build directories',
              file=sys.stderr, flush=True)
        if apply:
            for build in builds:
                fd = os.open(checked(build.parent), os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    shutil.rmtree('build', dir_fd=fd)
                finally:
                    os.close(fd)
    return True


def run(argv):
    # Track only temporary directories created by this harness, even if other
    # verifiers run concurrently. A failed harness keeps its diagnostic files.
    created = set()
    def track(event, args):
        if event == 'tempfile.mkdtemp':
            path = Path(args[0])
            if path.parent == TARGET and FIXTURE.fullmatch(path.name) and not path.exists():
                created.add(path)
    sys.addaudithook(track)
    sys.argv = argv
    sys.path[0] = str(Path(argv[0]).resolve().parent)
    runpy.run_path(argv[0], run_name='__main__')
    return created


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--apply', action='store_true', help='prune idle probe caches at least an hour old')
    mode.add_argument('--run', nargs=argparse.REMAINDER, metavar='SCRIPT',
                      help='run a Python verification script and prune its new caches on success')
    args = parser.parse_args()
    if args.run == []:
        parser.error('--run needs a script path')
    if not shutil.rmtree.avoids_symlink_attacks:
        parser.error('descriptor-based rmtree required')
    if args.run:
        roots = run(args.run)
    else:
        roots = checked(TARGET).iterdir() if TARGET.exists() else ()
    count = 0
    for out in sorted(roots):
        if FIXTURE.fullmatch(out.name):
            try:
                count += clean(out, args.apply or bool(args.run), fresh=bool(args.run))
            except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
                print('Skipped', out.name, error, file=sys.stderr)
    print(count, 'eligible probe caches', file=sys.stderr)


if __name__ == '__main__':
    main()

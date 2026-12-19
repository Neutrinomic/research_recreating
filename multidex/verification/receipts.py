#!/usr/bin/env python3
"""Retain and recheck exact local test receipts without needing the build directory."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import re
import tarfile


def inventory(report):
    for group, directory in [('installed','installed'), ('loadTests','load')]:
        for name, row in report[group].items():
            if not re.fullmatch('[a-z0-9-]+', name):
                raise ValueError(f'Invalid receipt name {name}')
            yield f'{directory}/{name}.json', row['sha256']
    yield 'probe/route-trap.json', report['rollbackProbe']['receipt']
    yield 'probe/route-control.json', report['rollbackProbe']['releaseControl']
    yield 'ic/design.json', report['exchangeDesign']['reportSha256']
    yield 'ic/settlement.json', report['settlement']['sha256']
    yield 'ic/summary.json', report['exchangeDesign']['checkedSummarySha256']
    yield 'load/summary.json', report['profileSummary']


def collect(paths, name):
    main, additional, load, probe = paths
    group, file = name.split('/')
    if group == 'installed':
        entry, = [folder / file for folder in (main,additional) if (folder / file).is_file()]
        return entry
    if group == 'probe':
        return probe / file
    if group == 'load':
        return load / file if file == 'summary.json' else load / Path(file).stem / 'test.json'
    if file == 'design.json':
        return main / 'design/report.json'
    if file == 'summary.json':
        return main / 'design/summary/ic-models.json'
    proof = re.search(r'writing evidence under (.*)',(main/'settlement.log').read_text())
    return Path(proof[1]) / 'proof/report.json'


def verify(bundle, expected):
    missing = expected.copy()
    # Read regular members only. No path in the archive is ever extracted.
    with tarfile.open(bundle, 'r:gz') as archive:
        for member in archive:
            if not member.isfile() or member.name not in missing:
                raise ValueError(f'Unexpected or repeated receipt {member.name}')
            if sha256(archive.extractfile(member).read()).hexdigest() != missing.pop(member.name):
                raise ValueError(f'Receipt changed at {member.name}')
    if missing:
        raise ValueError(f'Missing receipts {sorted(missing)}')


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('report',type=Path)
    parser.add_argument('bundle',type=Path)
    parser.add_argument('--collect',nargs=4,type=Path,metavar=('REHEARSAL','ADDITIONAL','LOAD','PROBE'))
    args = parser.parse_args()
    expected = dict(inventory(json.loads(args.report.read_bytes())))
    if args.collect:
        files = {name:collect(args.collect,name) for name in expected}
        for name, src in files.items():
            if not src.is_file() or src.is_symlink() or sha256(src.read_bytes()).hexdigest()!=expected[name]:
                raise ValueError(f'Wrong source for {name}')
        with tarfile.open(args.bundle, 'x:gz') as archive:
            for name, src in files.items():
                archive.add(src, arcname=name, recursive=False)
    verify(args.bundle, expected)
    print(f'{len(expected)} receipt and report digests match {args.report}')


if __name__ == '__main__':
    main()

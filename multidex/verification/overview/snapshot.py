"""Refresh the embedded v14 evidence from the workspace. No server or network.

Run coverage/check.py first. This report is an edition, not a live dashboard.
Reconcile the written conclusions and totals by hand before publishing a new edition.
"""
import argparse
import csv
from collections import Counter
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile

ROOT = Path(__file__).resolve().parents[2]
PAGE = ROOT / 'info/index.html'
BASE = ROOT / 'exchange/target/rehearsal.A7ldQK3c'
PATHS = ROOT / 'exchange/target/paths.F3d43ZyW'
BUNDLE = ROOT / 'results/v14/overview.tar.gz'
BUNDLE_SHA = '2741795ee1395b5e2d4a4bdc5946d931d4a6f1c49ab3e101ed018e5db1b0bc7f'
PROOF = 'exchange/target/settlement.PeCwngw6/proof/report.json'
# Protected by the published snapshot's per-receipt and manifest digests.
# Archive mode reads regular files into memory. No member is ever extracted.
archived = None
WASM = '99c7e34ba4502a371b78e5cc40a6b80bae8ef02ffba8c07bab512bdf52b9df93'

# Descriptive navigation labels only. The verbatim findings come from the register.
TITLES = {
    'J': 'Guest market navigation|Deposit consent and duplicate claims|Account switching|Swap after a depth change|Refused entry after funding|Rank outside the top 50|Reconnecting after submission|Keyboard order confirmation|Cancellation versus a fill|Small screens and keyboard use|Cancel identity binding|Interrupted consent|Five-second deadline|Selecting the intended pool|Terms across desk, assistant and API',
    'F': 'Identity binding and eligibility|Competing admissions|Recovering a missing credit|Available balance and exit|Closing and resetting a season|Simulator debit disclosure',
    'T': 'Staged partial fill|Limit, post-only and fill-or-kill|Timeout and maker eligibility|Thin or stale destination|Stable receipts through compaction|Cancellation threshold|Queue saturation|Paired settlement after fees|Minimum output across both legs',
    'P': 'Quorum and publication|Price jump confirmation|Dispatch after acceptance|Fallback clock and freshness|Rebuilding depth and charts|Paging same-time fills',
    'M': 'Isolated collateral|Borrow only on execution|Stale sibling collateral|Position cost and realized returns|Liquidation threshold and dust|Recovering a funded position|Protected close under load|Explicit pool selection',
    'E': 'Multi-asset price validity|Vault pricing and zero value|Liquidity redemption|Accrued insurance arrears|Market-making limits|Competing insurance exits',
    'C': 'Fee allocation and dust|Level qualification and aging|Exit capacity across levels|Leaderboard accounting|Operator fuel simulation',
    'G': 'Equal bids and priority|Operator volume and ranking|Eligible depth per owner|Reproducible cutoff|Operator corrections',
    'H': 'Wallet and trade export|Archive acknowledgment|Sealed ledger ranges|Explorer visibility|Assistant context and consent|Public attribution and redaction',
    'R': 'Asset conservation|Reservations and release|Atomic fills and fees|Execution freshness|Scoped authority|Replay and checkpoints|Durable acknowledgments|Recovery after an empty lookup|Restoring one side of a transfer|Preserving prior decisions',
    'S': 'Account switch during approval|Upgrade during an uncertain payment|Safe close at saturation|Shared liquidity losses|Competition replay|Failed close or intervention',
    'D': 'Navigation and browser history|Help and discovery|Profile continuity|Wallet statements|Ledger onboarding|Market maker controls|Order admission and slippage|Historical markets|Financed pool lifecycle|Vault shares|Automated market maker|Arbitrage and inventory|Level protections|Historical rankings|Assistant identity|Operational response|Operator permissions|Archive gaps|Season resets|Deployment and restoration|Direct swaps|Insurance underwriting|Public risk information|Identity lifecycle',
}


def content(path):
    path = ROOT / path
    if archived is not None and path.relative_to(ROOT).parts[:2] in (
            ('exchange', 'target'), ('exchange', 'artifacts')):
        return archived[path]
    return path.read_bytes()


def read(path):
    return json.loads(content(path))


def sha(path):
    return hashlib.sha256(content(path)).hexdigest()


def receipts(folder):
    paths = folder.glob('*.json') if archived is None else (
        p for p in archived if p.parent == folder and p.suffix == '.json')
    return sorted(p for p in paths if p.stem not in ('pin', 'verify'))


def archive_files():
    files = {ROOT / PROOF, BASE / 'native.log', BASE / 'amounts.log',
             ROOT / read('results/guard-cases.json')['manifest']}
    for folder in (BASE, PATHS):
        for path in receipts(folder):
            files.add(path)
            row = read(path)
            if 'stages' in row:
                files.add(ROOT / 'exchange/artifacts' / Path(row['baseline']['path']).parent.name
                          / 'exchange.manifest.json')
    return files


def pack():
    # Keep the byte-identical receipts and build records, never executable outputs.
    with BUNDLE.open('xb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode='w') as bundle:
            for path in sorted(archive_files()):
                assert path.resolve() == path and path.is_file()
                data = path.read_bytes()
                entry = tarfile.TarInfo(path.relative_to(ROOT).as_posix())
                entry.size = len(data)
                bundle.addfile(entry, io.BytesIO(data))
    print('Archived', BUNDLE.relative_to(ROOT), sha(BUNDLE))


def load_archive():
    if sha(BUNDLE) != BUNDLE_SHA:
        raise ValueError('The archived v14 evidence changed')
    files = {}
    with tarfile.open(BUNDLE, 'r:gz') as bundle:
        for member in bundle:
            path = ROOT / member.name
            if (not member.isfile() or path in files or member.size > 2_000_000 or len(files) >= 160
                    or not path.is_relative_to(ROOT / 'exchange') or '..' in path.parts
                    or member.name != str(path.relative_to(ROOT))):
                raise ValueError(f'Unexpected archived entry {member.name}')
            files[path] = bundle.extractfile(member).read()
    return files


def cases():
    reviewed = read('coverage/local.json')
    assert sha(reviewed['evidence']) == reviewed['sha256']
    with (ROOT / 'coverage/cases.tsv').open() as f:
        rows = list(csv.DictReader(f, delimiter='\t'))
    data = []
    for row in rows:
        key = row['id']
        group, number = key.split('-')
        status = row['status']
        if status == 'partial':
            status = 'exchange' if any(t.startswith(('exchange/', 'verification/'))
                                       for t in row['test'].split(',')) else 'play'
        note = reviewed['cases'][key]['decision'] if status == 'verified' else row['remaining']
        data.append(dict(id=key, title=TITLES[group].split('|')[int(number)-1],
                         status=status, note=note, tests=row['test'], upstream=row['reference']))
    assert Counter(c['status'] for c in data) == dict(verified=24, exchange=36, play=29, open=17)
    assert len({c['id'] for c in data}) == 106
    return data


def reports():
    inventory = read('results/guard-cases.json')
    assert sha(inventory['manifest']) == inventory['manifestSha256']
    build = read(inventory['manifest'])
    assert build['wasmSha256'] == inventory['wasm'] == WASM
    assert [row['sha256'] for row in build['outputs'] if Path(row['path']).name == 'exchange.wasm'] == [WASM]
    if archived is None:
        assert sha(Path(inventory['manifest']).with_name('exchange.wasm')) == WASM
    else:
        assert set(archived) == archive_files(), 'Unexpected or missing evidence'
    original = Path(inventory['applicationRoot'])
    inputs = 0
    for row in build['sources']:
        path = Path(row['path'])
        if path.is_relative_to(original):
            rel = path.relative_to(original)
            if rel.parts[0] in ('target', 'artifacts'):
                continue
            assert '..' not in rel.parts and sha(ROOT / 'exchange' / rel) == row['sha256'], rel
            inputs += 1
    assert inputs == inventory['localInputs'] == 349
    checks = {}
    for folder in (BASE, PATHS):
        for path in receipts(folder):
            name = path.stem
            receipt = read(path)
            assert receipt['status'] == 'PASS' and name not in checks
            if name in inventory['reports']:
                assert inventory['reports'][name]['receiptSha256'] == sha(path)
            entry = {'name': name, 'digest': sha(path)}
            if 'stages' in receipt:
                stages = receipt['stages']
                assert stages and all(s['verified'] and s['candidate']['sha256'] == inventory['manifestSha256']
                                      and s['preflight']['candidate']['wasm_sha256'] == WASM for s in stages)
                baseline = receipt['baseline']
                manifest = ROOT / 'exchange/artifacts' / Path(baseline['path']).parent.name / 'exchange.manifest.json'
                assert sha(manifest) == baseline['sha256']
                sources = {int(m[1]): src['sha256'] for src in read(manifest)['sources']
                           if (m := re.search(r'/exchange/src/root/memory/v(\d+)\.rs$', src['path']))}
                version = max(sources)
                assert sources[version] == sha(f'exchange/src/root/memory/v{version}.rs')
                entry.update(root=version, stages=len(stages),
                             rejected=any(s.get('rejection') for s in stages))
            else:
                assert receipt['assertionsPassed'] and receipt['installedWasmSha256'] == WASM
                assert receipt['artifact']['sha256'] == inventory['manifestSha256']
            checks[name] = entry
    assert set(inventory['reports']) <= set(checks)
    assert len(checks) == 120 and sum('stages' in d for d in checks.values()) == 26
    assert sum(d.get('stages', 0) for d in checks.values()) == 43
    assert {d['root'] for d in checks.values() if 'root' in d} == set(range(1, 15))
    assert sum(d.get('rejected', False) for d in checks.values()) == 1
    assert '267 passed; 0 failed' in content(BASE / 'native.log').decode()
    assert 'pass 242' in content(BASE / 'amounts.log').decode()
    return sorted(checks.values(), key=lambda c: (c.get('root', 0), c['name']))


def snapshot():
    paths = ['coverage/cases.tsv', 'coverage/local.json', 'results/guard-cases.json',
             'exchange/artifacts/guard/exchange.manifest.json', 'exchange/verification/ic-models.json',
             'results/local-release.json', 'results/VERIFICATION-OVERVIEW.md',
             'MULTIDEX.md', 'SAFETY_AND_FAIRNESS.md', 'results/GUARD.md',
             'exchange/DESIGN.md', PROOF]
    claims = read('exchange/verification/ic-models.json')['claims']
    assert read('results/local-release.json')['wasm'].startswith('c0cac23f')
    return dict(cases=cases(), reports=reports(), wasm=WASM, hashes={p: sha(p) for p in paths},
                models=[dict(id=c['id'], property=c['property'], assumptions=c['assumptions']) for c in claims])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--archived', action='store_true', help='check the preserved records without local build outputs')
    mode.add_argument('--pack', action='store_true', help='archive local records after validating the published snapshot')
    args = parser.parse_args()
    if not __debug__:
        parser.error('Assertions must be enabled')
    if (args.pack or args.archived) and not args.check:
        parser.error('--archived and --pack require --check')
    if args.archived:
        archived = load_archive()
    page = PAGE.read_text()
    start, end = '<script id="snapshot" type="application/json">', '</script>'
    head, rest = page.split(start)
    _, tail = rest.split(end, 1)
    data = json.dumps(snapshot(), ensure_ascii=False, indent=1).replace('<', r'\u003c')
    updated = head + start + '\n' + data + '\n' + end + tail
    if args.check and page != updated:
        raise SystemExit('Embedded evidence differs from the v14 snapshot')
    if not args.check:
        PAGE.write_text(updated)
    if args.pack:
        pack()
    basis = 'archived receipts and sources' if args.archived else 'local image, receipts and sources'
    print(f'v14 snapshot checked · 106 requirements · 120 installed reports · {basis}')

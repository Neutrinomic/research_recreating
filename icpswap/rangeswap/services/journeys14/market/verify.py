"""Read-only, offline verification of two exact-image local market runs."""
from hashlib import sha256
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
SUITE = APP / 'services/fees-v4/test'
RECORDS = HERE / 'records'
ARTIFACTS = {
    # Relative manifest, manifest hash, Wasm hash.
    'pool': ('target/candidate14/rangeswap.manifest.json',
             '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a',
             'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369'),
    'registry': ('target/reg14-strict/final/build/registry.manifest.json',
                 '4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1',
                 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf'),
    'fees': ('services/fees-v4/target/exact/build/fees.manifest.json',
             'be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d',
             'dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89'),
    'catalog': ('target/index/catalog-growth-v2/build/catalog.manifest.json',
                '86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a',
                '4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161'),
}
IMAGES = {key:row[2] for key,row in ARTIFACTS.items()}
FEES = APP / ARTIFACTS['fees'][0]
LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b'
PIC = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
CAPTURE = {
    'first.json':'dfb44df32bfb6f0d53d99603288968bb91bb3dfe24084d7236b3b41293a1b961',
    'repeat.json':'dfb44df32bfb6f0d53d99603288968bb91bb3dfe24084d7236b3b41293a1b961',
    'first.log':'4675c3d81f657acc93bd9ab63f648a44bcdd04545b166577e68bb4ce8c97d457',
    'repeat.log':'14bd99c379917e87731b3950c98399a51e32200f7a682ab3b21be73c81ee600e',
}


def need(condition, why):
    if not condition:
        raise ValueError(why)


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def pin(path):
    return dict(path=str(path),bytes=path.stat().st_size,sha256=digest(path))


def inputs():
    for key,(relative,checksum,wasm) in ARTIFACTS.items():
        path = APP / relative
        need(digest(path) == checksum, key)
        doc = read(path)
        need(doc['sourceUnchangedDuringBuild'] is True and not doc['features'] and doc['wasmSha256'] == wasm, key)
        for record in doc['outputs']:
            output = Path(record['path'])
            need(output.parent == path.parent and pin(output) == record, output)
        need(digest(path.parent / (doc['package'] + '.wasm')) == wasm, key)
    pool = read((APP/ARTIFACTS['pool'][0]).with_name('rangeswap.wire.json'))
    need('configure' not in {m['name'] for m in pool['methods']}, 'seeded pool')
    need(digest(APP/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm') == LEDGER, 'ledger')
    sources = {f['path']:f for f in read(FEES)['sources']}
    # The retained V4 suite is stored under fees-v4. Its source manifest records the build-time path.
    for directory,names in [('services/fees/test','market.mjs registry.mjs rehearse.mjs protocol.mjs'),
                            ('services/registry/test','wallet.mjs rehearse.mjs'),
                            ('test','chunked.mjs'),('peers/ledger','idl.mjs')]:
        if directory != 'peers/ledger':
            names += ' package-lock.json package.json'
        for name in names.split():
            original = APP / directory / name
            actual = SUITE / name if directory == 'services/fees/test' else original
            need(pin(actual) == dict(sources[str(original)],path=str(actual)), actual)


def verify(directory):
    hashes = {name:digest(directory/name) for name in CAPTURE}
    if directory == RECORDS:
        need(hashes == CAPTURE, 'captured market records')
    for case in ('first','repeat'):
        report = directory/(case+'.json')
        row = read(report)
        need(row['status'] == 'PASS' and row['assertionsPassed'] is True and row['ticks']['submitted'] > 0, case)
        need(row['scenario'] == pin(SUITE/'market.mjs') and row['artifact'] == pin(FEES), case)
        need(row['pocketIc']['sha256'] == PIC and row['installedWasmSha256'] == IMAGES['fees'], case)
        wallet,peers,catalog,split,market,end = (directory/(case+'.log')).read_text().splitlines()
        need(wallet == 'Wallet, approvals, independent receipts, staging and original-price return verified. '+LEDGER, case)
        need(peers.startswith('FEE_RECEIVER_PEERS ') and json.loads(peers.split(' ',1)[1]) ==
             dict(pool=IMAGES['pool'],registry=IMAGES['registry'],ledger=LEDGER,localFixtures=False), case)
        need(catalog == 'Verified catalog image '+IMAGES['catalog'], case)
        need(split == 'Protocol principal, LP fee split and timed withdrawal verified 11n 9n', case)
        need(market == 'Registry-created empty pool, LP-funded market and timed receiver audit verified. '+IMAGES['registry'], case)
        need(end == 'Local fresh-install test passed. Report: '+str(report), case)
    return dict(status='PASS',scope='Local PocketIC market, two fresh runs with catalog V2',
                images=IMAGES,manifests={k:dict(file=p,sha256=h) for k,(p,h,_) in ARTIFACTS.items()},
                fixtureLedger=LEDGER,pocketIc=PIC,scenario=pin(SUITE/'market.mjs'),records=hashes,
                runs=2,protocolGross=11,receiverNet=9)


if __name__ == '__main__':
    inputs()
    if sys.argv[1:] == ['--inputs']:
        print('Pinned local market inputs verified.')
    elif len(sys.argv) == 1 or (len(sys.argv) == 3 and sys.argv[1] == '--run'):
        target = RECORDS if len(sys.argv) == 1 else Path(sys.argv[2]).resolve()
        print(json.dumps(verify(target),indent=2,sort_keys=True))
    else:
        sys.exit('usage: verify.py [--inputs | --run directory]')

"""Match a successful local run to the immutable build inputs. No archive execution."""
from pathlib import Path
import json
import os
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from check import HERE, POOL, OLD, MID, NEW, EXPECTED, digest, require

directory = Path(os.environ["RANGESWAP_INDEXED_EVIDENCE"]).resolve(strict=True)
keep = json.loads((directory / 'keep.json').read_text())
run = json.loads((directory / 'replay.json').read_text())
first, second = keep['stages']
require(run['status'] == keep['status'] == 'PASS' and run['exchangeRemoved'] is True,
        'incomplete replay report')
require(digest(directory / 'keep.json') == run['keep'], 'different installed report')
require([digest(OLD),digest(MID),digest(NEW)] ==
        [run['oldManifest'],run['middleManifest'],run['newManifest']] ==
        [keep['baseline']['sha256'],first['candidate']['sha256'],second['candidate']['sha256']]
        == EXPECTED,'unexpected manifests')
wasms = ['b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b',
         'c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588',
         '020c8a347d0551c04c840f77039cd00b4f2064a0798f37c6f9f84aaf300f5ba5']
for i,stage in enumerate(keep['stages']):
    require(stage['step']==i+1 and stage['verified'] is True,'incomplete KEEP')
    pre=json.loads((directory / f'preflight-{i}.json').read_text())
    require(pre==stage['preflight'] and pre['status']=='compiler-policy-match','different preflight')
    require([pre[s]['wasm_sha256'] for s in ('baseline','candidate')]==wasms[i:i+2],
            'different image')
require(keep['scenario']['sha256'] == digest(HERE / 'scenario.mjs'), 'changed scenario')
require('certified middle tip' in first['check'] and
        '32,858 source records' in second['check'] and '4,108 complete history pages' in second['check']
        and 'Indexed migration admitted position 65.' in second['check']
        and run['native'] == 'Replayed 32858 records, 32815 settled requests, 32 owners, 65 positions, '
            '34 ranges, 68 ticks, 13 receipts, 12 Continued and 35 Expanded height refusals, 34 downgrade refusals',
        'unexpected scope')
source = NEW.with_name('rangeswap.source-before.json')
recorded = json.loads(NEW.read_text())['outputs']
require(any(item['path']==str(source) and item['sha256']==digest(source) for item in recorded),
        'different source receipt')
files = json.loads(source.read_text())
base = next(Path(item['path']).parents[1] for item in files if item['path'].endswith('/src/audit.rs'))
expected = {str(Path(item['path']).relative_to(base)):item['sha256'] for item in files
            if Path(item['path']).is_relative_to(base)}
paths = {name for name in expected if name.startswith(('src/','design/'))}
paths.update(['Cargo.lock','Cargo.toml','rust-toolchain.toml','build.rs','test/continued.mjs',
              'test/chunked.mjs','test/rehearse.mjs','peers/ledger/idl.mjs',
              'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'])
require(all(run['inputs'].get(name)==expected[name] for name in paths),'different native or fixture source')
helpers = {
    'test/continued-indexed.mjs': '332de0282a0c7ba7c95b5339b1519b873e1f9a6f8c5c8c97eb46e0399acac0b2',
    'services/continued-audit/scenario.mjs': '8ce80b9cf4522f63e17db7268a4126a92b04123164502a685e579fd9115d8716',
    'services/backup/verify.mjs': '3f843be2a79736813bc438b47d99d34219540ad6c61b08349554aa2ae819779e',
    'services/upgrades/pocket.mjs': '1c769a979ce35e6714ba0ee52fbfbd0595cec8da1672eebc9a42f96187b8eba0',
}
require(all(run['inputs'].get(name)==digest(POOL/name)==value for name,value in helpers.items()),
        'different supplemental helper')
require(all(run['inputs'].get(str(file.relative_to(POOL)))==digest(file) for file in
            [HERE/'replay.rs',HERE/'check.py',HERE/'scenario.mjs']), 'different supplemental source')
print('Matched',len(paths),'recorded native, workflow and fixture inputs and all three manifests.')

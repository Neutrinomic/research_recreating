"""Match a successful local run to the immutable build inputs. No archive execution."""
from pathlib import Path
import json
import os
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from check import HERE, POOL, OLD, NEW, EXPECTED, digest, require

directory = Path(os.environ["RANGESWAP_CONTINUED_EVIDENCE"]).resolve(strict=True)
keep = json.loads((directory / 'keep.json').read_text())
run = json.loads((directory / 'replay.json').read_text())
stage = keep['stages'][-1]
require(run['status'] == keep['status'] == 'PASS' and run['exchangeRemoved'] and stage['verified'],
        'incomplete replay report')
require(digest(directory / 'keep.json') == run['keep'], 'different installed report')
require([digest(OLD),digest(NEW)] == [run['oldManifest'],run['newManifest']] ==
        [keep['baseline']['sha256'],stage['candidate']['sha256']] == EXPECTED,'unexpected manifests')
require(keep['scenario']['sha256'] == digest(HERE / 'scenario.mjs'), 'changed scenario')
require('32,818 source records' in stage['check'] and '4,103 complete history pages' in stage['check']
        and '12 rejected height substitutions' in run['native'], 'unexpected scope')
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
require(all(run['inputs'].get(str(file.relative_to(POOL)))==digest(file) for file in
            [HERE/'replay.rs',HERE/'check.py',HERE/'scenario.mjs',POOL/'services/backup/verify.mjs',
             POOL/'services/upgrades/pocket.mjs']), 'different supplemental source')
print('Matched',len(paths),'recorded native, workflow and fixture inputs and both manifests.')

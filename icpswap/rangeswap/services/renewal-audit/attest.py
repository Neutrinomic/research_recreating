"""Recheck local report scope, source inventory and image identities."""
from pathlib import Path
import json
import os
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from check import FROZEN, NATIVE, NEW, OLD, PINS, check_installed, digest, inputs, require


def verify_bundle(manifest, frozen=None):
    outputs = json.loads(manifest.read_text())['outputs']
    for item in outputs:
        file = Path(item['path'])
        require(file.parent == manifest.parent and digest(file) == item['sha256'],
                'different build output '+file.name)
    receipt = manifest.with_name('rangeswap.source-before.json')
    require(any(item['path'] == str(receipt) for item in outputs), 'missing build inventory')
    files = json.loads(receipt.read_text())
    base = next(Path(o['path']).parents[1] for o in files if o['path'].endswith('/src/audit.rs'))
    inventory = {str(Path(o['path']).relative_to(base)): o['sha256'] for o in files
                 if Path(o['path']).is_relative_to(base)}
    for name,value in inventory.items():
        require(digest((frozen or base)/name) == value, 'different frozen project file '+name)
    if frozen:
        for name,value in PINS['helpers'].items():
            if not name.startswith('services/'):
                require(inventory.get(name) == value, 'fixture outside build receipt '+name)
    print('Verified', len(outputs), 'outputs and', len(inventory), 'project files for', manifest.parent.name)

directory = Path(os.environ['RANGESWAP_RENEWAL_EVIDENCE']).resolve(strict=True)
keep = json.loads((directory/'keep.json').read_text())
run = json.loads((directory/'replay.json').read_text())
preflight = json.loads((directory/'preflight.json').read_text())
pages, records = check_installed(keep, preflight)
require(run['status'] == 'PASS' and run['exchangeRemoved'] is True, 'incomplete replay report')
require(digest(directory/'keep.json') == run['keep'], 'different installed report')
require(run['pages'] == pages and run['records'] == records and run['encryptedObjects'] == pages+3,
        'different archive inventory')
require(run['native'] == NATIVE.format(records), 'different native projection')
require(run['inputs'] == inputs(), 'different native or fixture source')
verify_bundle(OLD)
verify_bundle(NEW,FROZEN)
print('Matched', len(run['inputs']), 'inputs, both releases,', records, 'records and', pages, 'pages.')

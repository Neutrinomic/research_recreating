"""Verify redacted local receipts against the exact release and host inputs."""
import json
import os
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from check import FAULTS, check_installed, digest, inputs, inventory, require

directory = Path(os.environ['RANGESWAP_TRANSACTION_EVIDENCE']).resolve(strict=True)
files = ('fresh.json','keep.json','preflight.json')
require(set(p.name for p in directory.iterdir()) == set(files)|{'replay.json'}, 'unexpected output')
check_installed(*(json.loads((directory/f).read_text()) for f in files))
run = json.loads((directory/'replay.json').read_text())
require(run['status']=='PASS' and run['exchangeRemoved'] is True,'incomplete replay report')
require(run['reports']=={f:digest(directory/f) for f in files},'changed report receipt')
require(run['cases']=={k:inventory(k) for k in ('fresh','keep')},'different replay coverage')
require(run['refused']==list(FAULTS),'missing native control')
require(run['inputs']==inputs(),'different native or fixture source')
print('Matched all three builds and',len(run['inputs']),'inputs. Fresh and retained replay verified.')

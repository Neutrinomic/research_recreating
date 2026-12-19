from pathlib import Path
import json
import shutil
import sys
import tempfile
root = Path(__file__).resolve().parent
sys.path.insert(0,str(root))
import models
base = root/'target/design-confirmed'
models.check(base)
def check(path, change):
    with tempfile.TemporaryDirectory() as work:
        scratch = Path(work)/'copy'
        shutil.copytree(base, scratch)
        file = scratch/path
        if file.suffix == '.json':
            old = json.loads(file.read_bytes())
            change(old)
            file.write_text(json.dumps(old))
        else:
            old = file.read_text()
            bad = change(old)
            assert old != bad
            file.write_text(bad)
        try:
            models.check(scratch)
        except ValueError as exc:
            print("Rejected",path,exc)
            return
        raise AssertionError(path)
check("report.json",lambda r:r.update(qualified=True))
check("report.json",lambda r:r.update(skipped=['creator-Lane']))
check("report.json",lambda r:r['inputs'].update({'proof/CreatorRecovery.tla':'0'*64}))
check("report.json",lambda r:r['checks'][0].update(distinctStates=1080))
check("report.json",lambda r:r['checks'][0]['witnesses'].pop())
check("report.json",lambda r:r['checks'][1].update(status='bounded'))
check("report.json",lambda r:r['checks'][3]['command'].append('--offline'))
check("report.json",lambda r:r['claims'][0].update(implementation='proved'))
check("creator/summary.json",lambda r:r['results'][0].update(distinctStates=600))
check("creator/Safety.log",lambda r:r.replace('1078 distinct states found','1077 distinct states found'))
check("creator/NeverLegacy.log",lambda r:r.replace('delivered |-> TRUE','delivered |-> FALSE'))
check("creator-Lane/Safety.log",lambda r:r.replace('Invariant CreatorSafe','Invariant Unrelated'))
check("creator-LegacyTip/Safety.cfg",lambda r:r.replace('LegacyTip','OK'))
print("Rejected 13 altered copies of creator proof evidence")

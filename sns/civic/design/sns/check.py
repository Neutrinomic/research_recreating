"""Cross-check the bounded model summaries and exact model files."""
from pathlib import Path
from hashlib import sha256
import json
import sys
import subprocess
import tomllib

base=Path(__file__).resolve().parent
proof=base/'proof'
if len(sys.argv)==5 and sys.argv[1]=="--run":
    folder=Path(sys.argv[4]).resolve()
    subprocess.run([sys.argv[2],"proof","check","--offline","--design-only","--tlc-jar",
                    str(Path(sys.argv[3]).resolve()),"--out-dir",str(folder)],check=True,cwd=base)
elif len(sys.argv)<=2:
    folder=Path(sys.argv[1]) if len(sys.argv)==2 else base.parents[1]/'target/civic-custody/snsmodels'
else:
    raise SystemExit('Pass an optional proof output directory.')
def digest(file):
    return sha256(file.read_bytes()).hexdigest()
def require(b, label):
    if not b:
        raise ValueError(label)
def read(file):
    return json.loads(file.read_bytes())
records={}
report=read(folder/'report.json')
require(report['status']=='design-checked' and not report['skipped'] and report['designOnly'],folder)
for rel,h in report['inputs'].items():
    require(digest(base/rel)==h,rel)
for check in report['checks']:
    require(check['name'] not in records,check['name'])
    records[check['name']]=(folder,check,report['inputs'])
plan=tomllib.loads((proof/'verification.toml').read_text())
require(len(records)==len(plan['check']), 'count')
rows={}
for check in plan['check']:
    key=check['name']
    folder,observed,pins=records.pop(key)
    cmd=check['command']
    for rel in (i for i in cmd if i.startswith('proof/')):
        require(digest(base/rel)==pins[rel],rel)
    summary=folder/key/'summary.json'
    require(digest(summary)==observed['sha256'],key)
    d=read(summary)
    require(d['target']=='ic' and 'ICRules' in d['loadedModules'],key)
    require(observed['claims']==check['claims'] and observed['kind']==check['kind'],key)
    label=d['module']
    row=rows.setdefault(label,[0,0,0])
    if check['kind']=='model':
        require(d['status']==observed['status']=='bounded',key)
        safety,*paths=d['results']
        require(safety['queuedAtExit']==0 and safety['distinctStates']>0 and safety['outcome']=='bounded',key)
        require([i['case'] for i in paths]==[cmd[j+1] for j,val in enumerate(cmd) if val=='--witness'],key)
        require(paths and all(i['outcome']=='witness' and i['actions'] for i in paths),key)
        row[:2]=[safety['distinctStates'],len(paths)]
    else:
        require(d['status']=='refuted' and observed['status']=='fault-detected',key)
        c=d['counterexample']
        require(c['invariant']==check['violation'] and not c['initial'] and c['actions'],key)
        row[2]+=1
print('Module / distinct states / reachable witnesses / detected faults')
for name,v in rows.items():
    print(name,*v)
require(not records and all(min(v)>0 for v in rows.values()),'missing or unused results')
print(len(rows),'models',*map(sum,zip(*rows.values())))

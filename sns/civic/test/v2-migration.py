"""Rehearse the populated V2 through V12 releases without relocating their SDK manifests."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

def require(ok, label):
    if not ok:
        raise ValueError(label)

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def read(path):
    return json.loads(path.read_bytes())

candidate, out = map(Path, sys.argv[1:3])
require(sys.argv[3:] in ([],["--v3"],["--v4"],["--v5"],["--v6"],["--v7"],["--v8"],["--profile"],["--v9"],["--tickets"],["--permissions"],["--v10"],["--v11"],["--index"]), "unknown version")
baseline = Path('target/sns/keep2/build/civic.manifest.json')
require(digest(baseline) == '2682e190a57f1db1699e3063bdc84e8e4c07b3e70d6a283d650dc11b4461f339',
        'wrong original V2 receipt')
out.mkdir()
protected = Path('target/civic-release/build/civic.manifest.json')
require(digest(protected) == '0aa41d5e5a3689827491b91ff0a1e9f6921c04f62fa5ed3155ad7a23d1da0337',
        'wrong protected V2 receipt')
cases = ('guard-keep', 'sale-keep', 'pending-keep', 'issuer-keep')
if sys.argv[3:] == ["--v11"]:
    baseline = Path('target/civic-v11-checks/build/civic.manifest.json')
    require(digest(baseline) == 'b0d6c784a0741ec3dfc96ffcafeb1a7dabf93ae21d471da41424186aca1fabbd',
            'wrong original V11 receipt')
    cases = ('index-keep',)
elif sys.argv[3:] == ["--index"]:
    baseline = candidate
    cases = ('index-keep',)
elif sys.argv[3:] == ["--v10"]:
    baseline = Path('target/civic-v10-checks/build/civic.manifest.json')
    require(digest(baseline) == '46597b550d846296f4745fac06dfe92827774f1cfac7fe6b9e2e0bba48855882',
            'wrong original V10 receipt')
    cases = ('permission-keep',)
elif sys.argv[3:] == ["--permissions"]:
    baseline = candidate
    cases = ('permission-keep',)
elif sys.argv[3:] == ["--v9"]:
    baseline = Path('target/civic-v9-checks/build/civic.manifest.json')
    require(digest(baseline) == '2eb075c608a123838cd3f928e8d46a3f3b704a319919055e9bf7350def734162',
            'wrong original V9 receipt')
    cases = ('ticket-keep',)
elif sys.argv[3:] == ["--tickets"]:
    baseline = candidate
    cases = ('ticket-keep',)
elif sys.argv[3:] == ["--v8"]:
    baseline = Path('target/civic-v8-checks/build/civic.manifest.json')
    require(digest(baseline) == 'daacf0b49ef6e6093624ee7fa7b21c8007818e363ae2cc87c140fcda2ea6a79f',
            'wrong original V8 receipt')
    cases = ('v8-keep',)
elif sys.argv[3:] == ["--profile"]:
    baseline = candidate
    cases = ('v8-keep',)
elif sys.argv[3:] == ["--v7"]:
    baseline = Path('target/civic-reserved/build/civic.manifest.json')
    require(digest(baseline) == '14a5c3d7c1b2c5242a9f1239c9b98d84bffbb08d8f1520aff46085399e6ea3fd',
            'wrong original V7 receipt')
    cases = ('v7-keep', 'remainder-keep')
elif sys.argv[3:] == ["--v6"]:
    baseline = Path('target/civic-exit/build/civic.manifest.json')
    require(digest(baseline) == '7c2c5628165369164206f9917463f29c3714d7541a146c396c6729d88743cf83',
            'wrong original V6 receipt')
    cases = ('v6-keep',)
elif sys.argv[3:] == ["--v5"]:
    baseline = Path('target/civic-merge/build/civic.manifest.json')
    require(digest(baseline) == '28ddcb97258d9b6dbdf84683dccb308b72078ddb3fbe0b377ff008fe1de859eb',
            'wrong original V5 receipt')
    cases = ('v5-keep',)
elif sys.argv[3:] == ["--v4"]:
    baseline = Path('target/civic-recovery/build/civic.manifest.json')
    require(digest(baseline) == '01ff6e8b0914f855ff2394ef6a464d3bb6b0e3d405abc8da370222d098a9bb90',
            'wrong original V4 receipt')
    cases = ('v4-keep',)
elif sys.argv[3:]:
    baseline = Path('target/civic-custody/build/civic.manifest.json')
    require(digest(baseline) == 'd3c0c48a0dbdfcdf57498a76daf88f7b50544f9f50eb8118d7fe8edb23039c6b',
            'wrong original V3 receipt')
    cases = ('v3-keep',)
for name in cases:
    if name == 'issuer-keep':
        baseline = protected
    scenario = Path('test', name+'.mjs')
    report = out/(name+'.json')
    with (out/(name+'.log')).open('wb') as log:
        subprocess.run(['cdk-rsx','upgrade','rehearse','--baseline',str(baseline),
                        '--candidate',str(candidate),'--scenario',str(scenario),'--output',str(report)],
                       stdout=log,stderr=subprocess.STDOUT,check=True)
    data = read(report)
    stage, = data['stages']
    require(data['status']=='PASS' and stage['verified'] and 'rejection' not in stage, name)
    require(data['scenario']['sha256']==digest(scenario),'wrong scenario')
    require(data['pocketIc']['sha256']==digest(Path(os.environ['POCKET_IC_BIN'])),'wrong server')
    require(data['baseline']['sha256']==digest(baseline) and
            stage['candidate']['sha256']==digest(candidate),'wrong manifest')
    require(stage['preflight']['status']=='compiler-policy-match','compiler policy changed')
    for key, path in [('baseline',baseline),('candidate',candidate)]:
        require(stage['preflight'][key]['wasm_sha256']==read(path)['wasmSha256']==digest(path.parent/'civic.wasm'),
                'wrong image '+key)
    print('PASS', name, stage['check'])

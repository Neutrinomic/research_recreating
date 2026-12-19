"""Check the upstream inventory and connect observed paths to their Civic build.

A related method and an installed receipt are prerequisites for evidence.
Neither establishes semantic equivalence, security or production readiness.
"""
from collections import Counter
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
REV = '49a94778d9aff90139cadc4f9c14b98b2aae42a4'
FILES = {
    'governance': 'rs/sns/governance/canister/governance.did',
    'root': 'rs/sns/root/canister/root.did',
    'swap': 'rs/sns/swap/canister/swap.did',
    'ledger': 'rs/ledger_suite/icrc1/ledger/ledger.did',
    'archive': 'rs/ledger_suite/icrc1/archive/archive.did',
    'index': 'rs/ledger_suite/icrc1/index-ng/index-ng.did',
    'deployer': 'rs/nns/sns-wasm/canister/sns-wasm.did',
    'treasury_manager': 'rs/sns/treasury_manager/treasury_manager.did',
    'permission': 'rs/sns/governance/proto/ic_sns_governance/pb/v1/governance.proto',
}
EXPECTED = {'governance':24, 'root':13, 'swap':20, 'ledger':28, 'archive':9,
            'index':7, 'deployer':15, 'treasury_manager':4, 'command':13,
            'configure':5, 'proposal':19, 'permission':10}

def require(condition, reason):
    if not condition:
        raise ValueError(reason)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def load(path):
    return json.loads(path.read_bytes())

def snapshot(ic, destination):
    files = {}
    for key, file in FILES.items():
        data = subprocess.check_output(['git', '-C', str(ic), 'show', REV+':'+file])
        require((ic/file).read_bytes() == data, 'modified upstream source '+file)
        text = data.decode()
        files[key] = {'file': file, 'sha256':hashlib.sha256(data).hexdigest(),
                      'text':text}
    output={'commit':REV, 'files':{k:{'file':v['file'],'sha256':v['sha256']} for k,v in files.items()}, 'groups':{}}
    def extract(key, source, start, end, pattern, ignored=()):
        text = files[source]['text']
        head = re.search(start, text, re.M)
        require(head is not None, 'section missing '+key)
        rest = text[head.end():]
        tail = re.search(end,rest,re.M)
        require(tail is not None, 'unterminated section '+key)
        entries={}
        for match in re.finditer(pattern,rest[:tail.start()],re.M):
            name = match[1]
            if name in ignored: continue
            require(name not in entries, 'duplicate tag '+name)
            entries[name] = {'file': files[source]['file'],'line': text.count('\n',0,head.end()+match.start())+1}
        require(len(entries)==EXPECTED[key], f'review {key} parser, found {len(entries)}')
        output['groups'][key]=entries
    for name in FILES:
        if name != 'permission':
            extract(name,name,r'^service\s*:[^\n]*\{\s*$',r'^\}',r'^[ \t]*([A-Za-z0-9_]+)\s*:\s*\(')
    for name,tag in [('command','Command'),('configure','Operation'),('proposal','Action')]:
        extract(name,'governance',r'^type '+tag+r' = variant \{',r'^\};',
                r'^[ \t]*([A-Za-z0-9_]+)\s*:',{'Unspecified'})
    extract('permission','permission',r'^enum NeuronPermissionType \{',r'^\}',
            r'^  NEURON_PERMISSION_TYPE_([A-Z_]+)\s*=',{'UNSPECIFIED'})
    destination.write_text(json.dumps(output,indent=2)+'\n')

def classification(inventory, path):
    groups=inventory['groups']
    require(inventory['commit']==REV and {k:len(v) for k,v in groups.items()}==EXPECTED,'review upstream scope')
    found={}
    for i,line in enumerate(path.read_text().splitlines(),1):
        if line.startswith('#') or not line: continue
        category,names,state,methods,scenario,note=line.split('|')
        require(state in ('local','partial','missing','dependency') and note.strip(),f'invalid mapping line {i}')
        if state in ('local','partial'):
            require(methods and scenario, f'missing evidence requirement on line {i}')
        else:
            require(not methods and not scenario, f'unimplemented operation has evidence on line {i}')
        if names=='*':
            require(state in ('missing','dependency'),f'wildcard used for coverage on line {i}')
        for name in (groups[category] if names=='*' else names.split()):
            key=category+'.'+name
            require(name in groups[category] and key not in found,'unrecognized or duplicate '+key)
            found[key]={'status':state,'methods':methods.split(),'scenario':scenario,'limit':note,
                        'reference':groups[category][name]}
    expected={f'{g}.{n}' for g,items in groups.items() for n in items}
    require(expected==set(found),'unmapped rows '+str(expected-set(found)))
    return found

def check_receipt(data, manifest, digest, script):
    require(data['status']=='PASS' and data['assertionsPassed'] is True,'failed scenario '+str(script))
    require(data['artifact']['sha256']==digest and data['installedWasmSha256']==manifest['wasmSha256'],
            'unrelated installation '+str(script))
    require(data['scenario']['sha256']==sha(script),'scenario changed '+str(script))
    return data['pocketIc']['sha256']

def verify(app, run, output, strict):
    rows=classification(load(HERE/'upstream.json'),HERE/'coverage.txt')
    build=run/'build'
    manifest=build/'civic.manifest.json'
    m=load(manifest)
    require(not m['features'] and m['sourceUnchangedDuringBuild'],'unexpected build')
    require(sha(build/'civic.wasm')==m['wasmSha256'],'wasm digest mismatch')
    for f in m['outputs']:
        require(sha(build/Path(f['path']).name)==f['sha256'],'missing or incorrect build output '+f['path'])
    wire=load(build/'civic.wire.json')
    methods={v['name'] for v in wire['methods']}
    for row in rows.values():
        require(set(row['methods'])<=methods,'missing related method '+str(row['methods']))
    inventory=load(HERE/'upstream.json')
    if any(v['status']=='local' for k,v in rows.items() if k.startswith('index.')):
        declared=app/'test/fixture/index-ng.did'
        require(sha(declared)==inventory['files']['index']['sha256'],'wrong index interface')
        require(sha(app/'test/fixture/ic-icrc1-index-ng.wasm.gz')==
            'ae8c1887d0bfdb3d0e162c163941bc8dda0bd5c5223da1a726b7795c1c0b35a2','wrong index Wasm')
        client=(app/'examples/index.mjs').read_text()
        for name in inventory['groups']['index']:
            require("'"+name+"'" in client,'missing external index query '+name)
            rows['index.'+name]['external']='ICRC index Candid'
    audit=False
    if (run/'report.json').exists():
        audit_file=run/'evidenceaudit/summary.json'
        subprocess.run(['python3','test/audit-evidence.py',str(run.resolve())],cwd=app,check=True)
        audit=True
        require(load(audit_file)['manifestSha256']==sha(manifest),'wrong qualification run')
    require(audit or not strict,'missing audited qualification')
    receipts={}
    for path in sorted([*run.glob('*.json'),*run.glob('*/installed-test.json')]):
        # The CLI creates the report path before starting the local replica.
        # An empty file is acceptable only in an explicitly partial inventory.
        if not strict and not audit and path.stat().st_size==0:
            continue
        r=load(path)
        if not isinstance(r,dict) or 'scenario' not in r or 'installedWasmSha256' not in r: continue
        relative=Path(r['scenario']['path'])
        script=app/relative.parent.name/relative.name
        if relative.parent.name not in ('test','examples') or not script.is_file():
            raise ValueError('unrecognized scenario '+str(relative))
        pocket=check_receipt(r,m,sha(manifest),script)
        if audit:
            require(load(audit_file)['pocketIcSha256']==pocket,'unexpected PocketIC')
        if script.stem in receipts:
            require(sha(script)==r['scenario']['sha256'],'inconsistent repeated scenario')
        receipts[script.stem]=str(path.relative_to(run))
    for row in rows.values():
        if row['scenario']:
            require((app/'test'/(row['scenario']+'.mjs')).exists(),'missing scenario '+row['scenario'])
            row['receipt']=receipts.get(row['scenario'])
            require(not strict or row['receipt'] is not None,'missing installed test '+row['scenario'])
    output.mkdir(parents=True,exist_ok=True)
    stats={g:dict(Counter(r['status'] for k,r in rows.items() if k.startswith(g+'.'))) for g in EXPECTED}
    results={'scope':'Static upstream surfaces and related installed Civic examples. No equivalence or production claim.',
             'upstream':REV,'wasm':m['wasmSha256'],'manifest':sha(manifest),'qualifiedEvidenceAudited':audit,
             'counts':stats,'openItems':[k for k,r in rows.items() if r['status']!='local' or not r.get('receipt')],'rows':rows}
    (output/'coverage.json').write_text(json.dumps(results,indent=2)+'\n')
    doc=['# SNS coverage in Civic','',f'Pinned reference [{REV[:10]}](https://github.com/dfinity/ic/tree/{REV}/rs/sns). Civic image `{m["wasmSha256"]}`.','',
         'Each row maps an upstream interface item to a related local path. Several rows can share a scenario. The counts measure interface items, not independent journeys. Local means a corresponding operation exists. Partial marks a known difference. A receipt records an installed example and does not prove equivalence. Dependencies require their own qualification.','',
         '| Scope | Local | Partial | Missing | Dependency |','|---|---:|---:|---:|---:|']
    for group,counts in stats.items():
        doc.append('| '+group+' | '+' | '.join(str(counts.get(k,0)) for k in ('local','partial','missing','dependency'))+' |')
    for group in EXPECTED:
        doc+=['','## '+group.replace('_',' ').capitalize(),'','| Upstream | State | Related Civic methods | Installed example | Limit |','|---|---|---|---|---|']
        for k,r in sorted(rows.items()):
            if k.split('.')[0]!=group: continue
            ref=r['reference']
            url=f'https://github.com/dfinity/ic/blob/{REV}/{ref["file"]}#L{ref["line"]}'
            receipt=r.get('receipt')
            label=(f'`{receipt}`' if receipt else ('Unverified' if r['scenario'] else '—'))
            doc.append(f'| [{k.split(".")[1]}]({url}) | {r["status"]} | '+', '.join('`'+m+'`' for m in r['methods'])+f' | {label} | {r["limit"]} |')
    (output/'coverage.md').write_text('\n'.join(doc)+'\n')
    print(len(rows),'upstream items,',len(receipts),'distinct installed scenarios,',len(results['openItems']),'items without a matching verified local example or with a known difference.')
    return results

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--snapshot',type=Path)
    p.add_argument('--app',type=Path,default=HERE.parent/'civic')
    p.add_argument('--run',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--strict',action='store_true',help='Require qualified evidence and receipts for every mapped scenario')
    p.add_argument('--require-parity',action='store_true',help='Additionally fail on any remaining gap')
    a=p.parse_args()
    if a.snapshot: snapshot(a.snapshot,HERE/'upstream.json')
    r=verify(a.app.resolve(),a.run.resolve(),a.out,a.strict or a.require_parity)
    if a.require_parity and r['openItems']: raise SystemExit('SNS parity is incomplete')

"""Reconcile local Civic V12 observations. Read-only with respect to the app. No qualification claim."""
from pathlib import Path
from collections import Counter
import json, sys, tomllib, re
HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
from check import sha, load, classification, check_receipt, require
APP = HERE.parents[1]/'civic'
T = APP/'target'
X = T/'index12'
F = X/'first-qualification'
Q = F/'civic-v12-checks'
P = T/'civic-v12-checks'
D = P/'projections/design'
R = T/'verified12/release'
O = T/'overview12'
def rel(f): return str(f.relative_to(APP))
def plan(name): return tomllib.loads((APP/'proof'/(name+'.toml')).read_text())['check']
checks = plan('verification')
release = load(R/'civic.manifest.json')
wasm = sha(R/'civic.wasm')
require(wasm == release['wasmSha256'] == load(O/'verify.json')['wasm_sha256'] and not release['features'], 'artifact')
out = dict(wasm=wasm, scope='Individual observations only. No aggregate V12 qualification.', planned=len(checks))
native = (O/'native.log').read_text()
cases = [l.split()[1] for l in native.splitlines() if l.startswith('test ') and l.endswith('... ok')]
require(f'test result: ok. {len(cases)} passed; 0 failed; 0 ignored' in native,'native tests')
out['native'] = dict(Counter(x.split('::')[0] for x in cases))
inventory = load(HERE.parent/'upstream.json')
require(inventory==load(T/'verified12/sns.json'),'SNS inventory')
rows = classification(inventory,HERE.parent/'coverage.txt')
out['sns'] = {g:dict(Counter(v['status'] for k,v in rows.items() if k.startswith(g+'.'))) for g in inventory['groups']}
manifests = {}
for b in (X/'pilot/build', X/'early/build', Q/'build', R, T/'verified12', F/'verified12/release', X/'build', P/'build'):
    f=b/'civic.manifest.json'
    if f.exists() and load(f)['wasmSha256']==wasm and sha(b/'civic.wasm')==wasm and not load(f)['features']:
        manifests[sha(f)]=f
out['manifests']={k:rel(f) for k,f in manifests.items()}
candidates = [f for base in (O, X/'pilot/councilgraph',Q,X,X/'early') for f in base.glob('*.json')]
receipts={}
for f in candidates:
    r=load(f)
    if not isinstance(r,dict) or r.get('status')!='PASS' or r.get('installedWasmSha256')!=wasm: continue
    receipts.setdefault(r['scenario']['sha256'],[]).append((f,r))
paths={}
for c in checks:
    if c['kind']!='installed': continue
    cmd=c['command']
    script=APP/cmd[cmd.index('--scenario' if '--scenario' in cmd else '--installed-scenario')+1]
    matches=receipts.get(sha(script),[])
    for f,r in matches:
        digest=r['artifact']['sha256']
        if digest not in manifests: continue
        pic=check_receipt(r,load(manifests[digest]),digest,script)
        paths[c['name']]=dict(script=rel(script),receipt=rel(f),manifest=digest,pocketIc=pic)
        break
    if c['name'] not in paths:print('Missing',c['name'],script.name,[rel(f) for f,_ in matches])
out['installed']=paths
print('installed',len(paths), 'pocketIc hashes',len({x['pocketIc'] for x in paths.values()}))
print(out['native'],out['sns'])
require(len(paths)==sum(c['kind']=='installed' for c in checks),'missing installed receipts')
require(len({v['pocketIc'] for v in paths.values()})==1,'PocketIC version')
def option(cmd, key):
    return cmd[cmd.index(key)+1]
def collect(base, entries=None):
    root = {'snsmodels':APP/'design/sns', 'solemodels':APP/'design/sole-root'}.get(base.name,APP)
    if entries is None:
        report=load(base/'report.json')
        require(report['status']=='design-checked' and not report['skipped'],rel(base))
        entries=report['checks']
    models=[]; controls=Counter()
    for c in entries:
        if c['kind'] not in ('model','control'): continue
        name=c['name']
        f=base/name/'summary.json'
        j=load(f)
        if 'sha256' in c: require(sha(f)==c['sha256'],name)
        source=root/option(c['command'],'--model')
        require(sha(source)==j['sourceSha256'][source.name],name)
        if '--config' in c['command']:
            require(sha(root/option(c['command'],'--config'))==j['configSha256'],name)
        if c['kind']=='control':
            require(j['status']=='refuted' and (c.get('violation') or c.get('operator')) in ([j['counterexample'].get('invariant')] + j['counterexample'].get('properties', [])),name)
            controls[j['module']]+=1
            continue
        runs=j['results']
        require(j['status']=='bounded' and runs[0]['outcome']=='bounded' and all(v['outcome']=='witness' for v in runs[1:]),name)
        require([v['case'] for v in runs[1:]]==[c['command'][i+1] for i,k in enumerate(c['command']) if k=='--witness'],name)
        models.append(dict(name=name,module=j['module'],states=runs[0]['distinctStates'],witnesses=len(runs)-1))
    return dict(models=len(models),states=sum(v['states'] for v in models),witnesses=sum(v['witnesses'] for v in models),
                controls=sum(controls.values()),directory=rel(base),details=models,controlsByModule=dict(controls))
out['models']={'main':collect(P,checks),'projections':collect(D),'sns':collect(Q/'snsmodels'),'sole':collect(Q/'solemodels')}
print({k:list(v.values())[:4] for k,v in out['models'].items()})
flows={}
for c in checks:
    if c['kind']!='workflow': continue
    name=c['name']
    base=(O if name=='exitpath' else Q)/name
    rep=load(base/'report.json')
    r=load(base/'installed-test.json')
    digest=r['artifact']['sha256']
    pic=check_receipt(r,load(manifests[digest]),digest,APP/option(c['command'],'--trace-scenario'))
    trace=rep['workflowTrace']
    require(rep['status']=='conditional' and trace['status']=='matched' and pic==paths['journeys']['pocketIc'],name)
    require(len(trace['observations']['checkpoints'])==len(trace['matches']),name)
    flows[name]=dict(id=rep['workflow']['id'],checkpoints=len(trace['matches']),report=rel(base/'report.json'))
out['workflows']=flows
print('paths',len(flows),'checkpoints',sum(x['checkpoints'] for x in flows.values()))
pilot=X/'pilot'
graph=load(pilot/'councilgraph/report.json')
ind=load(pilot/'councilinduction/result.json')
steps=load(pilot/'councilsteps/result.json')
require(graph['native']['status']=='matched' and graph['status']=='bounded' and graph['final'],'graph')
require(ind['status']=='inductive' and all(v['passed'] for v in ind['results']),'induction')
require(steps['status']=='bounded' and steps['graphSha256']==graph['graphSha256'] and steps['inductionSha256']==sha(pilot/'councilinduction/result.json'),'steps')
out['council']=dict(states=graph['states'],native=graph['transitions'],installed=graph['installed']['distinctTransitions'],solverChecks=len(ind['results']))
print(out['council'])
# Count each planned scenario once, even when it touches several services.
areas = {
    'Launch and refunds':'launch refundqueue activation settlementqueue launchvote timerlaunch largeabort autosale saleticket bidrefresh settlementhelp expiredsettlement',
    'Neurons and exits':'exitqueue stakeread topup journeyexit journeystake snsneurons exitrecovery exitagain dissolvetarget remaindervote relativedelay',
    'Voting and permissions':'councilgraph rolldeadline policywindow motionkey journeypolls journeymany neuronrights delegatedfunds profilevote fairness',
    'Rewards and maturity':'snsrewards snsmerge mergerecovery relockmaturity',
    'Treasury and transfers':'recoveryorder journeyexecute recipientguard payoutguard queuelimit grantorder',
    'App control and upgrades':'handoff upgradegate journeyupgrade appcustody',
    'History and wallet':'archive certified journalreplay stablehistory walletindex profilepages',
    'Cross-service journeys':'journeys civickeep journeydemo journeygrowth snskeep'
}
out['areas'] = {k:v.split() for k,v in areas.items()}
require(sorted(sum(out['areas'].values(),[]))==sorted(paths),'scenario grouping')
V=F/'verified12'
out['scale']={}
for size in [1000,10000]:
    base=V/f'buyers-{size}'
    r=load(base/'receipt.json')
    digest=r['artifact']['sha256']
    check_receipt(r,load(manifests[digest]),digest,HERE.parent/'qualified12/members.mjs')
    log=(base/'session.log').read_text().splitlines()
    def event(key):
        return json.loads(next(l[len(key):] for l in log if l.startswith(key)))
    m=event('Member journey ')
    i=event('Wallet index reconciliation ')
    g=event('Delegated workload ')
    require(m['wasm']==i['wasm']==wasm and m['settled']==g['grants']==g['cleared']==size and
            m['exit'] and m['feeExecuted'] and i['checked']==size+1,'member workload')
    s=load(T/(V/'scale-dir').read_text().strip()/f'{size}-summary.json')
    require(s['mode']=='load-test' and s['count']==size and s['wasm']!=wasm,'scale image')
    out['scale'][str(size)]=dict(members=m,index=i,delegated=g,profileOnly=dict(simultaneous=s['simultaneous'],votes=s['voteRun']['completed'],payouts=s['completedPayouts']))
def withdrawal_cases(f):
    return {l.split()[0].split('=')[1]:l for l in f.read_text().splitlines() if l.startswith('case=')}
sns=withdrawal_cases(HERE.parent/'withdrawal/reference.log')
civic=withdrawal_cases(V/'exit-compare/session.log')
require(sns.keys()==civic.keys(),'withdrawal cases')
out['withdrawals']={k:civic[k]==sns[k] for k in civic}
out['upgradeRehearsals']={}
for version in range(2,12):
    folder=X/'early'/f'v{version}migration' if version<10 else X/('v10' if version==10 else 'v112')
    found={}
    for f in sorted(folder.glob('*.json')):
        r=load(f)
        step=r['stages'][-1]
        require(r['status']=='PASS' and step['verified'] and step['candidate']['sha256'] in manifests and step['preflight']['candidate']['wasm_sha256']==wasm,str(f))
        found[rel(f)]=step['check']
    require(found, str(folder))
    out['upgradeRehearsals'][str(version)]=found
out['blocked']={}
for f in sorted((V/'blocked').glob('v*.json')):
    r=load(f)
    s=r['stages'][0]
    require(r['status']=='PASS' and s['verified'] and s['stableUnchanged'] and s['candidate']['sha256'] in manifests, str(f))
    out['blocked'][f.stem]=s['check']
print('upgrade rehearsals',sum(map(len,out['upgradeRehearsals'].values())),'held',len(out['blocked']),'withdrawals matched',sum(out['withdrawals'].values()))
print('totals', [sum(d[k] for d in out['models'].values()) for k in ('models','states','witnesses','controls')])
require(out == load(HERE/'observations.json'), 'archived V12 inventory differs from the retained evidence')
print('V12 observations match the retained evidence.')

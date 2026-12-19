"""Read a local RSX batch and check the receiver, escrow and replay evidence.

No path or command from a receipt is executed. Use recheck.sh for the saved
hashes in addition to the semantic checks here.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import tomllib

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import models
import run
from run import require,sha

C14='ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369'
C15='6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069'
V5='c82cf9022495bfb5d4c91c1ed8046f11a5442331020695ae845e65a2f970db5f'
V7='041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c'
HEIGHTS=dict(credit=[33,35,43],booking=[37,39,43],bare=[4,6,6],transfer=[34,36,51],
             dust=[23,25,43],unknown=[36,37,39,43],drift=[33])
DESIGN='425d68e6e49e3a597356982187dba5c8867b3ab61451a2043716363e6482f75b'
STAGES='Admitted Admitted Fencing Pausing Stopping TakingSnapshot Ready Installing Starting Verifying Confirming Opening Unpausing Restoring Cleanup Removing Done'.split()
VIEW=[(14,0,0,0,False)]*3+[(14,0,0,2,True),(14,1,0,2,True),(15,1,0,2,True)]+[
    (14,1,1,2,True),(15,1,1,2,True)]*2+[(15,1,1,2,False)]+[(15,1,1,0,False)]*3


def unique(pairs):
    require(len(dict(pairs))==len(pairs),'duplicate JSON field')
    return dict(pairs)


def parse(data):
    return json.loads(data,object_pairs_hook=unique)


def read(path):
    return parse(path.read_bytes())


def same(a,b,label):
    require(json.dumps(a,sort_keys=True)==json.dumps(b,sort_keys=True),label)


def node_hash(obj):
    return hashlib.sha256(json.dumps(obj,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()


def fields(row,expected,label):
    same({k:row[k] for k in expected},expected,label)


def history(folder,r,replays):
    name=r['mode']
    amounts={'bare':[],'dust':[(2,0),(11,10)]}.get(name,[(11,10),(11,0)])
    last=0
    for i,(row,(a,b)) in enumerate(zip(r['claims'],amounts,strict=True),1):
        stamp=int(row['timestamp_ns'])
        require(0<stamp<2**64 and (not last or stamp-last>=604800000000000),'collection deadline')
        same(row,dict(sequence=i,timestamp_ns=str(stamp),amount0=str(a),amount1=str(b)),'credited amounts')
        last=stamp
    for label,revision,cut in zip(run.CASES[name],HEIGHTS[name],r['cuts'],strict=True):
        f=folder/label
        claims=r['claims'][:1] if name=='dust' and label!='paid' else r['claims']
        anchor=read(f/'anchor.json')
        fields(anchor,dict(revision=revision,source=r['pool'],pages=(revision+7)//8,
            claims=len(claims),wasm=C14 if label in ('uncertain','before') else C15,
            sha256=sha(f/'history.bin')),'certified capture')
        same(cut,dict(anchor,name=label),'observed anchor')
        expected=dict(anchor,entries=claims,native=f"Verified {revision} canonical records, {len(claims)} protocol claims")
        if name=='credit' and label=='before':
            expected.update(refused=['collection hash','realized fees'])
        same(next(replays),expected,'native replay')


def maintenance(folder,r):
    n=r['mode']
    drift=n=='drift'
    before=HEIGHTS[n][int(n=='unknown')]
    booked=n in ('booking','unknown')
    users={'bare':1,'transfer':4}.get(n,3)
    holders=0 if n=='bare' else 2+int(booked)
    admissions={'bare':0,'dust':7,'transfer':11}.get(n,10+int(booked))
    gross={'bare':[0,0],'dust':[2,0]}.get(n,[0 if booked else 22,10])
    shapes=VIEW[:4] if drift else VIEW
    for i,(shape,v) in enumerate(zip(shapes,r['views'],strict=True)):
        version,installed,registered,mode,paused=shape
        same(v,dict(version=version,installed=installed,registered=registered,mode=mode,paused=paused,
             records=str(before+int(i>=3)+int(i>=11)),users=users,holders=holders,admissions=admissions,
             receiver=dict(high=str(int(booked)),available0=str(gross[0]),available1=str(gross[1]),
                           reserved0='0',reserved1='0')),'maintenance observation')
    journal=read(folder/'journal/batches.json')
    batches=journal['batches']
    require(journal['schema']==1 and journal['checksum']==node_hash(batches) and len(batches)==2-int(drift),'journal checksum')
    for i,batch in enumerate(batches):
        plan=batch['plan']
        require(batch['commitment']==node_hash(plan),'journal commitment')
        target,=plan['targets']
        task,=batch['tasks']
        fields(plan['package'],dict(path='direct',registryImage=V7),'approved registry')
        for key,digest,version in [('source',C14,14),('destination',C15,15)]:
            fields(plan['package'][key],dict(digest=digest,version=version),'approved release')
        fields(target,dict(digest=C15 if i else C14,pool=r['pool'],creation=str(r['creation']),version=14+i),
               'approved target')
        expected=['Admitted','Admitted','Skipped'] if i else STAGES[:7]+['Ready'] if drift else STAGES
        same([e['stage'] for e in task['events']],expected,'stage order')
        fields(task,dict(stage=expected[-1],id=target['id'],attempts=1,failed=drift),'task')
        require(plan['revision']==13+i,'registry revision')
        require(task.get('sentAt')==(None if i or drift else plan['revision']),'registration attempt')
        require(task.get('confirmed')==(None if i or drift else r['upgrade']['revision']),
                'confirmation revision')
        require(task['events'][-1].get('error')==r['upgrade']['error'] and
                all('error' not in e for e in task['events'][:-1]),'registered outcome')
        require(all(e['number']==j+1 and e['attempt']==int(j>0)
                    for j,e in enumerate(task['events'])),'journal sequence')
        if not i:
            require(task['stage']==r['upgrade']['stage'],'registered stage')
        if not i:
            require(int(task['backup']['size'])>0,'checkpoint')
            initial=target['initial']
            for key in ('business','custody'):
                require(task['frozen'][key]==initial[key] and
                        (drift or task['opened'][key]==initial[key]),key)
            require(initial['tip']==next(c['tip'] for c in r['cuts'] if c['name']=='before'),'approved tip')
            if not drift:
                require(task['opened']['tip']==next(c['tip'] for c in r['cuts'] if c['name']=='after'),'opened tip')
                require(task['opened']['access']==initial['access'],'restored permissions')
    if drift:
        same(r['upgrade'],dict(installed=0,registered=0,revision=13,stage='Ready',confirmed=0,
            error='ledger or receiver changed while stopped',state='stopped',digest=C14,snapshots=1),'stop on drift')
        require('end' not in r and r['commands']==[] and r['wakes']==[] and len(r['checkpoints'])==1,
                'no progress past changed receipt')
    else:
        same(r['upgrade'],dict(installed=1,registered=1,revision=14,stage='Done',confirmed=1,
            error=None,state='running',digest=C15,snapshots=0,repeat='Skipped'),'registered once')
        fields(r['end'],dict(users=users,admissions=0 if n=='bare' else 12+2*int(n=='transfer'),
            pending_operations=0,balances=dict(high='0' if n=='bare' else '2',available0='0',
                available1='0',reserved0='0',reserved1='0')),'final owner balances')
    if n=='transfer':
        exit=r['exit']
        fields(exit,dict(refused=6,request='1'),'new owner authority')
        checkpoint=r['checkpoints'][-1]
        for side,(gross,leg,start,end) in enumerate(zip([221928,178079],exit['legs'],exit['start'],exit['end'],strict=True)):
            vault,receiver,tip=checkpoint['custody'][side]
            fields(start,dict(vault=vault,receiver=receiver,tip=tip,holder='0'),'pre-exit balances')
            fee=2+side
            same(leg,dict(gross=str(gross),fee=str(fee),net=str(gross-fee),block=tip),'LP receipt')
            same(end,dict(start,vault=str(int(vault)-gross),holder=str(gross-fee),tip=str(int(tip)+1)),
                 'single LP debit and repayment')
    else:
        require('exit' not in r,'unexpected LP exit')
    if n=='unknown':
        same(r['recovery'],dict(amount='22',fee='2',pool_id='1',block='13',
             receipts=[False,False,False,True,False]),'evidence-only resolution')
    else:
        require('recovery' not in r,'unexpected proof')
    return dict(users=users,holders=holders,admissions=admissions,observations=len(shapes))


def payout(r):
    n=r['mode']
    checkpoints=r['checkpoints']
    initial=checkpoints[0]
    start={'bare':([0,0],[0,0],[7,0]),'dust':([2,0],[399991,400000],[12,4])}
    due,vault,tips=start.get(n,([22,10],[399904,399957],[13,5]))
    expected=[list(map(str,[vault[i],0,tips[i]])) for i in [0,1]]
    fields(initial,dict(label='credit',high='0',available=list(map(str,due)),custody=expected,
                         active='0',completed='0'),'initial balances')
    if n=='drift':
        return []
    combined=False
    sent=0
    inventory=initial['inventory']
    for point in checkpoints:
        label=point['label']
        if label=='combined':
            require(n=='dust' and not combined and sent==0,'pool dust boundary')
            due,vault,tips=[13,10],[399943,399957],[13,5]
            inventory=point['inventory']
            combined=True
        if label.endswith('-sent'):
            require(sent in (0,1) and label.endswith(f'-{sent}-sent') and (n!='dust' or combined),
                    'payout order')
            sent+=1
        custody=[]
        available=[]
        for i in (0,1):
            gross=due[i] if i<sent else 0
            net=gross-(2+i) if gross else 0
            custody.append(list(map(str,[vault[i]-gross,net,tips[i]+int(i<sent)])))
            available.append(str(due[i]-gross))
        fields(point,dict(high=str(sent),available=available,custody=custody,
                          inventory=inventory),'continuous wallet and vault reconciliation')
    require(sent==(0 if n=='bare' else 2) and combined==(n=='dust'),'all observed debits')
    bare=n=='bare'
    dust=n=='dust'
    levels=[13 if dust else 22,10]
    labels=[c['label'] for c in r['checkpoints']]
    require(len(set(labels))==len(labels)==(18 if bare else 30 if dust else 22),'checkpoints')
    state=dict(zip(labels,r['checkpoints']))
    retained='scheduled-0-sent' if n in ('booking','unknown') else 'credit'
    same(state['retained'],dict(state[retained],label='retained'),'preserved account')
    paid=[]
    withdraw=r['end']['withdrawals']
    require(len(withdraw)==(0 if bare else 2),'withdrawal count')
    require(len(r['commands'])==(6 if dust else 4),'receiver command count')
    for j,c in enumerate(r['commands']):
        side=j%2
        cycle=['scheduled',*(['combined'] if dust else []),'repeat'][j//2]
        prefix=f'{cycle}-{side}-'
        paid_now=not bare and cycle==('combined' if dust else 'scheduled')
        keep=dust and j==0
        amount=levels[side] if paid_now else 2 if keep else 0
        fee=2+side
        net=amount-fee if paid_now else 0
        block=[13,5][side] if paid_now else 0
        request=str(len(paid)+1)
        fields(c,dict(id=str(j+1),route=0,kind=1,side=side,stage=6,code=0 if paid_now else 6 if keep else 1,
            amount=str(amount),paid=str(net),payout_block=str(block),fee0='2',fee1='3',pool_id=request,
            forced=cycle!='scheduled'),'command receipt')
        ready=state[prefix+'ready']
        require(int(ready['available'][side])==amount and ready['completed']==str(j),'funds before attempt')
        if not paid_now:
            same(state[prefix+'kept'],dict(ready,label=prefix+'kept',cursor=side+1,completed=str(j+1)),
                 'empty or fee-sized amount retained')
            continue
        slot=withdraw[side]
        require(slot['transaction']==11+side+int(n=='transfer'),'withdrawal slot')
        op=slot['status']
        fields(op,dict(id=request,requested=str(amount),route=5,decision=6,settled=True,expires=c['expires'],
            zero_for_one=side==0,partial=False,minimum='0',subaccount=[]),'owner withdrawal')
        fields(op['output'],dict(gross=str(amount),state=4,fee=str(fee),block=dict(some=str(block))),
               'payout receipt')
        require(int(c['started'])<=int(c['completed']) and int(c['expires'])>int(c['started']),'clock')
        sent=state[prefix+'sent']
        balances=ready['available'].copy()
        balances[side]='0'
        custody=ready['custody'].copy()
        vault,wallet,height=map(int,custody[side])
        require(wallet==0 and height==block,'wallet before payment')
        custody[side]=[str(vault-amount),str(net),str(block+1)]
        same(sent,dict(ready,label=prefix+'sent',high=request,available=balances,custody=custody,
                      cursor=side+1,active=str(j+1)),'payment before booking')
        same(state[prefix+'pending'],dict(sent,label=prefix+'pending'),'awaiting receipt')
        same(state[prefix+'booked'],dict(sent,label=prefix+'booked',active='0',completed=str(j+1)),
            'confirmed, no second payment')
        paid.append(dict(gross=amount,net=net,fee=fee,block=block))
    first=state['paid']
    for label in labels[labels.index('paid'):]:
        fields(state[label],{k:first[k] for k in ('available','high','custody','inventory')},'empty repeated cycle')
    require(state['unchanged']['completed']==str(len(r['commands'])) and state['unchanged']['phase']==0,
            'repeat complete')
    return paid


def cycles(r):
    labels=[]
    for j,c in enumerate(r['commands']):
        cycle=['scheduled',*(['combined'] if r['mode']=='dust' else []),'repeat'][j//2]
        prefix=f'{cycle}-{j%2}-'
        if j%2==0:
            labels.append(cycle+'-sync')
        labels.append(prefix+'withdraw')
        if c['code']==0:
            labels.append(prefix+'book')
        if j%2:
            labels.extend([cycle+'-wait',cycle+'-idle'])
    data={}
    for label,step in zip(labels,r['wakes'],strict=True):
        require(step['label']==label,'scheduled step')
        ms=step['ms']
        require((1800000<=ms<=1800010) if label.endswith('-idle') else ms==61000,'schedule interval')
        values=step['cycles']
        require(len(values)==5 and all(type(x) is int and 0<=x<2**53 for x in values),'local cycle samples')
        data[label]=sum(values)
    return data


def installed(folder,name,replays):
    path=folder/name
    cli=read(path/'run.json')
    fields(cli,dict(status='PASS',assertionsPassed=True,installedWasmSha256=V7),'installed registry')
    for key,file in [('pocketIc',run.PIC),('artifact',run.REGISTRY),('scenario',ROOT/'scenario.mjs')]:
        same(cli[key],dict(path=str(file),bytes=file.stat().st_size,sha256=sha(file)),key)
    require(cli['ticks']['submitted']>0 and
            'Local fresh-install test passed.' in (folder/(name+'.log')).read_text(),name)
    r=read(path/'result.json')
    fields(r,dict(mode=name,registry=V7,fees=V5,source=C14,destination=C15,charges=['2','3']),name)
    # These are deterministic canister IDs of the disposable test topology.
    fields(r,dict(receiver='xi2pc-dl777-77777-aaaaq-cai',pool='xt7th-zt777-77777-aaaca-cai'),
           'installed service identities')
    require(int(r['creation'])>0,'registered generation')
    history(path,r,replays)
    counts=maintenance(path,r)
    payments=payout(r)
    costs=cycles(r)
    return dict(result=sha(path/'result.json'),journal=sha(path/'journal/batches.json'),
                installed=sha(path/'run.json'),**counts,transition=r['upgrade'],income=r['claims'],
                transfers=payments,exit=r.get('exit'),heights=HEIGHTS[name],wakes=len(costs),checkpoints=len(r['checkpoints']),
                cycleDeltas=costs)


def verify(output):
    run.dependencies()
    run.staged()
    require(models.check()==DESIGN,'local design receipt')
    folder=output/'checks'
    spec=output/'verification.toml'
    text=spec.read_text()
    require(text==run.expanded(),'combined verification plan')
    plan=tomllib.loads(text)
    report=read(folder/'report.json')
    fields(report,dict(schema='cdk-rsx-proof-workspace-v1',status='checks-passed',implementation='unresolved',
           cliSha256=run.TOOLS[run.CLI],skipped=[],designOnly=False,qualified=False,qualificationRequested=False),
           'proof scope')
    inputs={str(p.relative_to(ROOT)):sha(p) for p in (ROOT/'proof').glob('*') if p.is_file()}
    inputs.update({f:sha(ROOT/f) for f in run.FILES})
    inputs['proof/verification.toml']=sha(spec)
    same(report['inputs'],inputs,'recorded inputs')
    rows=report['checks']
    require(len(rows)==31,'checks')
    models.check_rows(folder,report,plan,inputs)
    out=Path(rows[0]['report']).parents[1]
    for task,row in zip(plan['check'],rows,strict=True):
        name=task['name']
        fields(row,{k:task[k] for k in ('name','kind','claims')},name)
        if task['kind']=='custom':
            fields(row,dict(status='app-command-passed',exitCode=0,
                            command=[str(out/name) if x=='{out}' else x for x in task['command']]),name)
    requirement,=plan['claim']
    claim,=report['claims']
    fields(claim,dict(requirement,implementation='unresolved',qualified=False,qualifiedEvidence=[],
                      checks=[r['name'] for r in rows]),'bounded model scope')
    temporal=(folder/'temporal.log').read_text()
    require(DESIGN in temporal and 'Fair completion passed. Omitting the wake stalled at Ready' in temporal,
            'conditional progress')
    log=(folder/'client.log').read_text()
    require(log.count('✔ ')==42 and all('ℹ '+item in log for item in
            ['tests 42','pass 42','fail 0','cancelled 0','skipped 0']),'native client checks')
    lines=(folder/'replay.log').read_text().splitlines()
    tests=[line for line in lines if line.startswith('test book::upgrade::rebuild::restore_tests::')]
    require(len(set(tests))==len(tests)==3 and all(line.endswith(' ... ok') for line in tests),'restore probes')
    entries=[parse(line) for line in lines if line.startswith('{')]
    require(len(entries)==20,'certified observations')
    replays=iter(entries)
    cases={key:installed(folder,key,replays) for key in run.CASES}
    require(next(replays,None) is None,'unaccounted observation')
    return dict(report=sha(folder/'report.json'),design=DESIGN,checks=len(rows),inputs=len(inputs),
        client=42,model=dict(states=526,witnesses=15,controls=20),restore=3,certificates=len(entries),
        replayed=sum(r['revision'] for r in entries),observations=sum(c['observations'] for c in cases.values()),
        wakes=sum(c['wakes'] for c in cases.values()),installed=cases,qualified=False,implementation='unresolved')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    print(json.dumps(verify(parser.parse_args().output.resolve()),indent=2,sort_keys=True))

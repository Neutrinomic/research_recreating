"""Reconstruct local measurements. No network, repository imports or new executions."""
from pathlib import Path
import math, json, hashlib, re, statistics, os

os.chdir(Path(__file__).resolve().parent)
root=Path('../..')
def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def distinct(pairs):
    assert len(dict(pairs))==len(pairs), 'duplicate object key'
    return dict(pairs)
def read(f):
    return json.loads(Path(f).read_text(),object_pairs_hook=distinct)
def save(f,data):
    encode=lambda item,indent:json.dumps(item,indent=indent,ensure_ascii=False,allow_nan=False)
    s='\n'.join(encode(i,None) for i in data) if f.endswith('.jsonl') else encode(data,2)
    Path(f).write_text(s+'\n')
def same(a,b):
    assert a==b,(a,b)
assert __debug__, 'run without -O'
digest='f4d8ba46fa365a0deacc71f856aa538a21bc7314ab55d2c3a2f94a1a3d3c029d'
same(sha('plan.json'),digest)
plan=read('plan.json')
for f,pin in plan['pins'].items(): same(sha(root/f),pin)
names=['icpswap','rangeswap']
images=[plan['A'],plan['B']['pool']['wasm']]
pic='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
def capture(job):
    path=Path('raw')/job
    r=read(path/'report.json')
    same(r['status'],'PASS')
    same(r['assertionsPassed'],True)
    same(r['installedWasmSha256'],images[1])
    same(r['pocketIc']['sha256'],pic)
    same(r['scenario']['sha256'],sha('bench/'+('idle' if job.startswith('idle') else 'active')+'.mjs'))
    same(r['artifact']['sha256'],plan['B']['pool']['manifest'])
    return (path/'result.log').read_text().splitlines()
def oracle():
    # Fixed 100 atom trades. Tick zero is also the left edge of a bitmap word.
    q=1<<96
    p=q
    l=1001550
    for route in ['direct','wallet']:
        outputs=[0,0]
        for i in range(32):
            a=i%2
            old=p
            m=100
            out=0
            if a==0:
                if p>q:
                    c=-(-(l*(p-q))//p)
                    assert 0<c<99
                    m-=c+1
                    out=l*(p-q)//q
                    p=q
                d=l*q+(m*997//1000)*p
                new=-(-(l*q*p)//d)
                out+=l*(p-new)//q
                p=new
            else:
                p+=(99*q)//l
                out=l*q*(p-old)//(p*old)
            outputs[a^1]+=out
        tick=sum(p*p*10000**t>=q*q*10001**t for t in (1,2))
        assert tick<2 and p>=q
        if route=='direct':
            credit=[4400+x for x in outputs]
            values=[50000,11996,50000]*2
        else:
            values=[x for out in outputs for x in (50000-16*102+out-16*2,11996+1600-out,50000-16*102)]
        yield route,dict(gross=str(sum(outputs)),closing=dict(market=dict(sqrtPriceX96=str(p),tick=str(tick),liquidity=str(l)),
                credit=dict(balance0=str(credit[0]),balance1=str(credit[1])),values=list(map(str,values))))
def percentile(vals,p):
    assert all(x>0 and math.isfinite(x) for x in vals)
    return sorted(vals)[math.ceil(len(vals)*p)-1]
def run(job):
    result,=[json.loads(line.split(' ',1)[1],object_pairs_hook=distinct) for line in capture(job) if line.startswith('PAIRED_COMPARISON ')]
    same([result['originalHash'],result['appHash']],images)
    same([r['pool'] for r in result['mint']],names)
    expected=dict(oracle())
    same(len(result['result']),4)
    for r in result['result']:
        same(r['n'],32)
        same(len(r['observed']),32)
        same(len(r['quotes']),32)
        same(int(r['beforeCycles'])-int(r['afterCycles']),int(r['cycles']))
        same(int(r['cycles'])/32,r['cyclesPerTrade'])
        for key,p in [('p50',.5),('p95',.95),('quoteP50',.5)]:
            same(percentile(r['quotes' if key.startswith('q') else 'observed'],p),r[key])
        for k,v in expected[r['route']].items(): same(r[k],v)
        r.update(run=job,cyclesM=r['cyclesPerTrade']/1e6,memoryMB=int(r['totalMemory'])/1e6,
                 mintM=int(result['mint'][names.index(r['pool'])]['cycles'])/1e6)
        yield r
def idle(side):
    recs=[json.loads(x[5:]) for x in capture('idle1') if x.startswith('IDLE ')]
    rows=[r for r in recs if r['who']==names[side] and r['stage'].startswith('quiet-')]
    same([r['stage'] for r in rows],['quiet-start','quiet-control']+['quiet-'+str(1440*d) for d in range(1,5)])
    same({r['wasm'] for r in rows},{images[side]})
    same(rows[0]['at'],rows[1]['at'])
    probe=int(rows[0]['cycles'])-int(rows[1]['cycles'])
    daily=[]
    for prev,r in zip(rows[1:],rows[2:]):
        same(r['at']-prev['at'],86400000)
        daily.append(int(prev['cycles'])-int(r['cycles'])-probe)
    return dict(probe=probe,daily=daily,total=sum(daily))
def inventory():
    data=read(root/'rangeswap/services/journeys15/evidence.json')
    methods=[]
    for line in (root/'PARITY.md').read_text().splitlines():
        m=re.match(r'^\| \[`([^`]+)`\]\(.*?/src/([^)]+)\) \| [^|]+ \| (J\d+) \| [^|]+ \| (\w+) \|',line)
        if m:
            method,source,jid,status=m.groups()
            methods.append(dict(method=method,source=source,journey=jid,build13=status))
    same(len(methods),263)
    for k,n in data['priorMethodCounts'].items(): same(sum(m['build13']==k for m in methods),n)
    save('methods.jsonl',methods)
    matched={4:'Fee refusal and withdrawal',6:'Range quote',7:'Minimum, partial and credit swap',8:'Wallet swap',10:'Income claim',11:'Close position'}
    setup={3:'Funded fixture',9:'Mint fixture'}
    rows=[]
    for i in range(1,23):
        jid='J'+str(i)
        hist=[m for m in methods if m['journey']==jid]
        rows.append(dict(id=jid,**data['journeys'][jid],role=next(role for limit,role in [(8,'Trader'),(14,'LP'),(16,'Creator'),(17,'Owner'),(22,'Operator')] if i<=limit),
                         methods=len(hist),pair=matched.get(i,setup.get(i)),scope='slice' if i in matched else 'setup' if i in setup else 'unpaired',
                         original=[m['method'] for m in hist]))
    same(sum(row['methods'] for row in rows),263)
    save('inventory.jsonl',rows)
    return rows
def collect():
    records=[r for i in (1,2,3) for r in run('pair'+str(i))]
    save('runs.jsonl',records)
    results={}
    for route in ['direct','wallet']:
        results[route]=[]
        for side in names:
            rows=[r for r in records if r['route']==route and r['pool']==side]
            same([r['run'] for r in rows],['pair1','pair2','pair3'])
            results[route].append({k:dict(value=statistics.median(v),runs=v) for k in ['p50','p95','quoteP50','cyclesM','memoryMB','mintM'] for v in [[r[k] for r in rows]]})
    outcome=read('outcomes/evidence.json')
    same([outcome['original'],outcome['rewrite']],images)
    same(sha('outcomes/'+outcome['resultFile']),outcome['resultSha256'])
    same(sha('outcomes/plan.md'),outcome['planSha256'])
    same(sha('outcomes/local-8f1fbwir/scenario.mjs'),outcome['scenarioSha256'])
    same(outcome['matched'],7)
    checkpoints=read('outcomes/'+outcome['resultFile'])['reads']
    same(checkpoints['A'],checkpoints['B'])
    same(set(checkpoints['A']),{'initial',*outcome['cases']})
    outcome['checkpoints']=checkpoints
    same(outcome['orders'],['AB','BA'])
    for r in outcome['payouts']: same(r['gross']-r['chargedFee'],r['net'])
    scale=read('scale/summary.json')
    same([scale['A'],scale['B']],images)
    same(scale['completionsPerSide'],384)
    same(scale['backlogPerSide'],0)
    prof=read('profiles/results.json')
    same([prof['sha256'][k] for k in names+['server']],images+[pic])
    assert prof['completeInstructionCounters'] and not prof['droppedExecutions'] and not prof['truncatedWindows'] and prof['identicalBreakdownsAndGross']
    for route in prof['means'].values():
        for side in names:
            p=route[side]
            for k in ('instructions','count'):
                same(sum(p[key][k] for key in ('submit','helpers','callbacks','timers')),p['replicated'][k])
                same(p['quote'][k]+p['polls'][k],p['query'][k])
    data=dict(**results,oracle=dict(oracle()),idle=list(map(idle,[0,1])),outcomes=outcome,scale=scale['rows'],instructions=prof['means'],windows=prof['windows'],profileRuns=len(prof['runs']))
    save('metrics.json',data)
    return data
if __name__=='__main__':
    inventory()
    print(collect()['wallet'])


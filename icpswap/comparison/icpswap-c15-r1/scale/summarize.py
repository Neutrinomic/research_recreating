"""Recheck raw PocketIC receipts, recompute rates and summarize matched runs."""
from pathlib import Path
import math,json,statistics,sys,hashlib
D=Path(__file__).resolve().parent
def read(p):return json.loads(p.read_bytes())
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def require(value,where):
    if not value: raise ValueError(where)
def oracle(n):
    q=2**96
    l=1001550
    p=q
    amounts=[6000,6000]
    for i in range(0,n,4):
        k=0 if i==0 else (i//4+1)%2
        outputs=[]
        for j in range(4):
            new=-((-l*q*p)//(l*q+99*p)) if not k else p+(99*q)//l
            outputs.append(l*(p-new)//q if not k else (l*q*(new-p))//(new*p))
            p=new
        require(len(set(outputs))==1,'gross')
        amounts[k]-=100
        amounts[k^1]+=outputs[0]
    return [str(p),*map(str,amounts)]
def state(s,n):
    m=s['market']
    require(m['liquidity']=='1001550' and s['values']==['29996','50000','50000',*['0']*6]*2,'fixture')
    require([m['sqrtPriceX96'],s['credit']['balance0'],s['credit']['balance1']]==oracle(n),n)
    require(m['tick']==('0' if n==0 else '-16'),'tick')
def recompute(o):
    n=o['completions']
    require(o['backlog']==o['timeouts']==o['refusals']==0,'unfinished')
    w=o['width']
    t=o['ticketTimes']
    require(n==len(t),'sample count')
    require(0<=t[0][0] and t[-1][1]<=o['elapsedMs'],'timing boundary')
    for i in range(0,n,w):
        wave=t[i:i+w]
        ticks=[a[0] for a in wave]+[a[1] for a in wave]
        require(ticks==sorted(ticks) and (i==0 or t[i-1][1]<=ticks[0]),'staging')
    lat=sorted(e-s for s,e in t)
    for k,q in [('p50',.50),('p95',.95)]:
        require(o[k]==lat[math.ceil(q*n)-1],k)
    require(math.isclose(o['rate'],n*1e3/o['elapsedMs']),'completion rate')
    require(int(o['netCycles'])==int(o['rawCycles'])-int(o['probeCost'])==o['cyclesPer']*n,'cycles')
    require(o['stableAfter']==o['stableBefore']=='0','stable')
    return o
def paired(a,b,k):
    delta=[y-x for x,y in zip(a,b,strict=True)]
    rel=[100*(y-x)/x for x,y in zip(a,b,strict=True)]
    md=statistics.median
    clear=(min(rel)>0 or max(rel)<0) and abs(md(rel))>(1 if k=='cyclesPer' else 10)
    return dict(delta=round(md(delta),3),pct=round(md(rel),3),consistent=clear)
def main(folder):
    pins=read(folder/'pins.json')
    def pinned(suffix):
        [v]=[v for k,v in pins['files'].items() if k.endswith('/'+suffix)]
        return v
    require(all(sha(D/f)==pinned('scale/'+f) for f in ('plan.json','workload.mjs','run.py')),'input pin')
    source=sha(folder/'adapter.mjs')
    require((folder/'adapter.mjs').read_bytes().endswith((D/'workload.mjs').read_bytes()),'workload')
    plan=read(D.parent/'plan.json')
    require(plan['A'] in pins['files'].values() and plan['B']['pool']['wasm']==pinned('fresh/rangeswap.wasm'),'pinned images')
    data={}
    evidence={}
    for w in [1,4]:
        for repeat in [1,2,3]:
            run=folder/f'width{w}-r{repeat}'
            raw=read(run/'data.json')
            cli=read(run/'report.json')
            text=(run/'cli.log').read_text()
            [line]=[s for s in text.splitlines() if s.startswith('SCALE_PAIR ')]
            require(json.loads(line.split(' ',1)[1])==raw,'capture')
            require(cli['scenario']['sha256']==source and cli['status']=='PASS' and cli['assertionsPassed'] is True,'installed')
            require(cli['pocketIc']['sha256']==pinned('bin/pocket-ic'),'simulator')
            require(raw['original']==plan['A'] and raw['rewrite']==plan['B']['pool']['wasm']==cli['installedWasmSha256'],'version')
            require(cli['artifact']['sha256']==plan['B']['pool']['manifest'],'manifest')
            for name in ['report.json','data.json','cli.log']:
                evidence[str((run/name).relative_to(D))]=sha(run/name)
            require((w,repeat)==(raw['width'],raw['repeat']),'case')
            state(raw['initial'],0)
            for rec,(n,count,measure) in zip(raw['results'],[(0,8,False),(8,32,True),(40,64,False),(104,32,True)],strict=True):
                state(rec['state'],n+count)
                require((n,count,measure)==(rec['from'],rec['count'],rec['measured']),'measurement index')
                require([o['side'] for o in rec['result']]==list('AB' if (repeat+(n>40))%2 else 'BA'),'order')
                for o in rec['result']:
                    require((o['width'],o['from'],o['completions'])==(w,n,count),'count')
                    recompute(o)
                    if measure:data.setdefault((w,n,o['side']),[]).append(o)
    rows=[]
    for w in [1,4]:
        for horizon in [8,104]:
            row={'width':w,'history':horizon,'nPerSide':96,'repeats':3,'A':{},'B':{},'paired':{}}
            for k in ['rate','p50','p95','cyclesPer','memoryAfter','heapAfter','drainMs']:
                seq={}
                for side in ['A','B']:
                    v=[float(o[k]) for o in data[(w,horizon,side)]]
                    seq[side]=v
                    row[side][k]=round(statistics.median(v),3)
                    row[side][k+'Range']=[round(min(v),3),round(max(v),3)]
                if k in ['rate','p50','p95','cyclesPer']:
                    row['paired'][k]=paired(seq['A'],seq['B'],k)
            rows.append(row)
    summary=dict(id='DEX.credit.direct.closed',method='3 paired repeats per cell, 32 direct-credit updates per side per repeat. Four owners. Width is the number of ingress tickets outstanding before pumping the next round. History is prior direct trades per pool. Medians of run rates (completions/s), nearest-rank p50 and p95 (ms), adjusted cycles per successful trade. Separate drain in ms. Paired differences are median B minus A over paired runs. Time and rates are local, closed loop and include simulator overhead.',A=plan['A'],B=plan['B']['pool']['wasm'],completionsPerSide=384,backlogPerSide=0,rows=rows,plan=sha(D/'plan.json'),adapter=source,files=evidence)
    payload=json.dumps(summary,indent=2,allow_nan=False)+'\n'
    results=(D if folder.name=='measure-b' else folder)/'summary.json'
    if results.exists():require(results.read_text()==payload,'saved summary')
    else:
        with results.open('x') as out:out.write(payload)
    for x in rows:
        print(x['width'],x['history'],[f"{k}: {x['A'][k]} → {x['B'][k]}" for k in ['rate','p50','p95','cyclesPer','memoryAfter']],x['paired'])
if __name__=='__main__':
    folder=sys.argv[1]
    require(folder.startswith('measure-') and folder[len('measure-'):].isalnum(),'folder')
    main(D/folder)


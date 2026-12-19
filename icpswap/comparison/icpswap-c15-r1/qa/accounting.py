"""Independent arithmetic checks against raw local receipts, no imports from the application."""
from pathlib import Path
import json
from statistics import median, mean

base=Path(__file__).resolve().parents[1]
def read(p):
    return json.loads((base/p).read_text())
assert __debug__
m=read('metrics.json')
names=('icpswap','rangeswap')
checked=dict()
for t in ('direct','wallet'):
    memory=[]
    for j,side in enumerate(names):
        rows=[]
        for i in [1,2,3]:
            log=(base/f'raw/pair{i}/result.log').read_text()
            data=json.loads(log.split('PAIRED_COMPARISON ')[1].splitlines()[0])
            r,=[r for r in data['result'] if r['pool']==side and r['route']==t]
            elapsed=sorted(r['observed'])
            assert len(elapsed)==32
            rows.append([elapsed[15],elapsed[30],(int(r['beforeCycles'])-int(r['afterCycles']))/32000000,int(r['totalMemory'])/1000000])
        for k,batch in zip(('p50','p95','cyclesM','memoryMB'),zip(*rows)):
            assert m[t][j][k]==dict(value=median(batch),runs=list(batch))
        memory.append(round(median(r[3] for r in rows)*1e6))
    checked[t+'MemoryDifferenceBytes']=memory[1]-memory[0]
prof=read('profiles/results.json')
n=0
for t in ('direct','wallet'):
    for name in names:
        totals={'query':[], 'inspect':[], 'replicated':[], 'timers':[]}
        for run in prof['runs']:
            for direction in ['0to1','1to0']:
                window=read('profiles/'+run+'/raw/'+t+'-'+direction+'-'+name+'.json')
                events=window['most_expensive_executions']
                assert int(window['executions'])==len(events)
                n+=len(events)
                sums=dict.fromkeys(totals,0)
                for e in events:
                    kind=e['api_type']
                    cost=int(e['instructions'])
                    section={'inspect message':'inspect','non replicated query':'query'}.get(kind,'replicated')
                    sums[section]+=cost
                    if kind=='global timer': sums['timers']+=cost
                assert sum(sums.values())-sums['timers']==int(window['instructions']['total'])
                for k,v in sums.items(): totals[k].append(v)
        for k,v in totals.items(): assert mean(v)==m['instructions'][t][name][k]['instructions']
assert n==prof['executions']
checked['executions']=n
finished=0
for x in m['scale']:
    for side in 'AB':
        results=[]
        for trial in range(1,4):
            w=x['width']
            data=read(f'scale/measure-b/width{w}-r{trial}/data.json')
            rec,=[r for r in data['results'] if r['from']==x['history'] and r['measured']]
            row,=[r for r in rec['result'] if r['side']==side]
            times=sorted(end-start for start,end in row['ticketTimes'])
            assert len(times)==row['completions']==32
            assert row['timeouts']==row['refusals']==row['backlog']==0
            finished+=32
            net=int(row['rawCycles'])-int(row['probeCost'])
            results.append((32000/row['elapsedMs'],times[15],times[30],net/32,int(row['memoryAfter'])))
        for k,v in zip(('rate','p50','p95','cyclesPer','memoryAfter'),zip(*results)):
            assert x[side][k]==round(median(v),3)
            assert x[side][k+'Range']==[round(min(v),3),round(max(v),3)]
assert finished==768
checked['loadCompletionsAcrossBothSides']=finished
checked['activeObservationsAcrossBothSides']=3*2*2*32
checked['status']='PASS'
(base/'qa/accounting.json').write_text(json.dumps(checked,indent=2)+'\n')
print(checked)

"""Reconcile stopped execution counters, indexed receipts and cross-pool trade outcomes."""
from collections import Counter
import hashlib, json, statistics, sys
from pathlib import Path

if not __debug__:
    raise RuntimeError("Run with verification assertions enabled")
here = Path(__file__).resolve().parent
icpswap = 'c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440'
rangeswap = '6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069'
server = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
manifest = 'cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864'
adapter = '87f5ad17a256070c4b2047a2a54812a258e2b05d85515dd8c42c373cda67e2ca'
services = ('icpswap', 'rangeswap')
routes = ('direct', 'wallet')
directions = ('0to1', '1to0')
digest = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
read = lambda path: json.loads(path.read_bytes())

def reconcile(profile, summary, operation, next_seq):
    p = profile
    assert p['server_binary_hash'] == server
    assert p['tracing'] is False and p['truncated'] is False
    assert p['dropped_instructions_incomplete'] is False
    assert int(p['dropped_instructions']) == int(p['dropped_executions']) == 0
    assert p['instructions']['detail_complete'] is True
    rows = p['most_expensive_executions']
    assert 0 < len(rows) == int(p['executions']) == int(p['instructions']['available_executions']) < 64
    assert int(p['first_sequence_number']) == next_seq
    assert int(p['last_sequence_number']) == next_seq + len(rows) - 1
    assert sorted(int(x['sequence_number']) for x in rows) == list(range(next_seq, next_seq+len(rows)))
    assert sum(int(x['instructions']) for x in rows) == int(p['instructions']['total'])
    assert sum(int(x['page_access_instructions']) for x in rows) == int(p['instructions']['page_access_total'])
    assert all(int(x['instructions']) > 0 and x['outcome'] in ('reply', 'no_response') for x in rows)
    logical = Counter(x['kind'] for x in p['logical_executions'].values())
    assert logical['ingress'] == 1 and sum(logical.values()) == len(rows)
    types = Counter(x['api_type'] for x in rows)
    assert types == Counter({'update': 1+logical['request'], 'reply callback': logical['response'],
                            'global timer': logical['global_timer'], 'inspect message': logical['inspect message'],
                            'non replicated query': logical['non replicated query']})
    def collect(matches):
        subset = [x for x in rows if matches(x)]
        return dict(count=len(subset), instructions=sum(int(x['instructions']) for x in subset))
    nonrep = ('non replicated query', 'inspect message')
    parts = dict(replicated=collect(lambda x:x['api_type'] not in nonrep),
                 query=collect(lambda x:x['api_type']==nonrep[0]),
                 inspect=collect(lambda x:x['api_type']==nonrep[1]),
                 quote=collect(lambda x:x['function']=='canister_query quote'),
                 polls=collect(lambda x:x['function']=='canister_query operation'),
                 submit=collect(lambda x:x['function']=='canister_update '+operation),
                 helpers=collect(lambda x:x['api_type']=='update' and x['function']!='canister_update '+operation),
                 timers=collect(lambda x:x['api_type']=='global timer'),
                 callbacks=collect(lambda x:x['api_type']=='reply callback'))
    for part in ('replicated', 'query', 'inspect'):
        assert parts[part] == {k:int(v) for k,v in summary[part].items()}
    assert parts['quote']['count'] == parts['submit']['count'] == 1
    for field in ('count','instructions'):
        assert parts['query'][field] == parts['quote'][field]+parts['polls'][field]
        assert parts['replicated'][field] == sum(parts[k][field] for k in ('submit','helpers','timers','callbacks'))
    return parts

def verify(name):
    pair = (here/name).resolve()
    assert pair.parent == here and pair.name.startswith('pair-')
    raw = pair/'raw'
    r = read(raw/'report.json')
    assert r['status']=='PASS' and r['assertionsPassed'] is True
    assert r['scenario']['sha256'] == digest(pair/'adapter.mjs') == adapter
    assert (pair/'adapter.mjs').read_bytes().endswith((here/'capture.mjs').read_bytes())
    assert r['pocketIc']['sha256']==server and r['artifact']['sha256']==manifest
    o = read(raw/'outcomes.json')
    assert o['A']==icpswap and o['B']==r['installedWasmSha256']==rangeswap
    assert [(x['route'],x['direction']) for x in o['cases']] == [(r,d) for r in routes for d in directions]
    previous = o['cases'][0]['before']
    assert list(map(int, previous['values'])) == [50000,11996,50000]*2
    assert previous['credit']=={'balance0':'6000','balance1':'6000'}
    assert previous['market']=={'sqrtPriceX96':str(2**96),'liquidity':'1001550','tick':'0'}
    sequence, generation, instance, ids, results = 0, -1, None, {}, []
    for c in o['cases']:
        route, direction, before, after = (c[k] for k in ('route','direction','before','after'))
        wallet = route=='wallet'
        assert previous==before and after['market']['liquidity']=='1001550'
        previous=after
        gross=int(c['icpswap']['gross'])
        assert gross==int(c['rangeswap']['gross']) and gross>2
        for side in (0,1):
            delta = -100 if side==int(direction[0]) else gross
            key='balance'+str(side)
            assert int(after['credit'][key])-int(before['credit'][key])==(0 if wallet else delta)
            changes=[int(after['values'][i])-int(before['values'][i]) for i in range(3*side,3*side+3)]
            assert changes==([delta-2,-delta,min(0,delta-2)] if wallet else [0]*3)
        row=dict(route=route,direction=direction,gross=gross)
        for service in services if direction=='0to1' else services[::-1]:
            file = f'{route}-{direction}-{service}.json'
            assert c[service]['file']==file
            p=read(raw/file)
            identity=(p['server_generation'],p['instance_id'])
            if instance is None: instance=identity
            assert instance==identity and int(p['trace_generation'])>generation
            generation=int(p['trace_generation'])
            assert ids.setdefault(service,p['canister_id'])==p['canister_id']
            op='submit' if service=='rangeswap' else ('depositFromAndSwap' if wallet else 'swap')
            row[service]=reconcile(p,c[service],op,sequence)
            sequence+=int(p['executions'])
        results.append(row)
    assert len(set(ids.values()))==2
    return instance,results,sequence

def main(names):
    assert names and len(names)==len(set(names))
    runs=[verify(name) for name in names]
    assert len({r[0] for r in runs})==len(names)
    receipts=[digest(here/name/'raw/outcomes.json') for name in names]
    samples=[r[1] for r in runs]
    identical=all(x==samples[0] for x in samples)
    means={}
    for route in routes:
        means[route]={}
        for service in services:
            rows=[c[service] for cases in samples for c in cases if c['route']==route]
            means[route][service]={part:{f:statistics.mean(row[part][f] for row in rows)
                                    for f in ('count','instructions')} for part in rows[0]}
    data=dict(scope='Pool executions only. Local PocketIC. Credit then wallet, one 100-atom swap per direction per pair.',
              unit='IC instructions, including page charges. Counts are executions. Means weight observations equally.',
              breakdown='replicated = submit + helpers + timers + callbacks. query = quote + polls. inspect is separate.',
              sha256=dict(icpswap=icpswap,rangeswap=rangeswap,server=server,manifest=manifest,adapter=adapter),
              index=names[0],runs=names,windows=8*len(runs),executions=sum(r[2] for r in runs),
              completeInstructionCounters=True,droppedExecutions=0,truncatedWindows=0,
              identicalBreakdownsAndGross=identical,identicalOutcomes=len(set(receipts))==1,
              outcomesSha256=receipts,means=means)
    if identical:
        data['casesPerRun']=samples[0]
    else:
        data['casesByRun']=dict(zip(names,samples))
    print(json.dumps(data,indent=2))
if __name__=='__main__': main(sys.argv[1:])

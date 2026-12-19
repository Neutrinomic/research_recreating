"""Verify matched registry and pool receipts, recompute the comparison."""
from math import ceil, isfinite
from pathlib import Path
from statistics import mean
import argparse
import gzip
import json
import runpy

HERE=Path(__file__).resolve().parent
driver=runpy.run_path(str(HERE/'measure.py'))
check, sha, pins = driver['check'], driver['sha'], driver['PINS']
images={'c14':pins['../../../target/candidate14/rangeswap.wasm'],
        'c15':pins['../target/exact/fresh/rangeswap.wasm']}
registry='../../registry-v6/target/exact/build/registry.'
WEEK=604800000000000


def read(path):
    return json.loads(path.read_bytes())


def load(root, image, mode):
    report=read(root/'report.json')
    data=read(root/'observations.json')
    check(report['status']=='PASS' and report['assertionsPassed'] is True, 'failed test')
    check(data['wasm']==images[image] and data['image']==image and data['mode']==mode,'pool')
    check(data['registry']==report['installedWasmSha256']==pins[registry+'wasm'],'registry')
    check(report['scenario']['sha256']==pins['claims.mjs'] and
          report['pocketIc']['sha256']==driver['PIC'] and
          report['artifact']['sha256']==pins[registry+'manifest.json'],'pins')
    prior=0
    check(len(data['events'])==20,'rounds')
    for n,event in enumerate(data['events'],start=1):
        check(event['index']==str(16+n*10) and int(event['committed_at_ns'])>=prior+WEEK,'history')
        check([event['amount0'],event['amount1']]==['11','10'] and
              event['available']==[str(n*11),str(n*10)],'credits')
        check(all(int(t['receiver'])==0 for t in event['balances']),'unexpected ledger payout')
        prior=int(event['committed_at_ns'])
    kinds=['accepted','empty']+['early','accepted','empty']*19
    check([r['kind'] for r in data['calls']]==kinds,'collection order')
    for r in data['calls']:
        check(0<r['after']<r['before']<2**53 and 0<=r['drain']<2**53 and
              r['cycles']==r['before']-r['after'] and 0<r['ms']<float('inf'),'call')
    return data


def distribution(ms,wall):
    ordered=sorted(ms)
    rank=lambda q:round(ordered[ceil(q*len(ms))-1],3)
    return dict(n=len(ms),p50ms=rank(.5),p95ms=rank(.95),perSecond=round(1000*len(ms)/wall,2))


def collections(runs):
    calls=[]
    for kind in ('accepted','early','empty'):
        batches=[[e for e in r['calls'] if e['kind']==kind] for r in runs]
        debits=[[e['cycles'] for e in batch] for batch in batches]
        check(debits[0]==debits[1],'collection charges differ on repeat')
        ms=[e['ms'] for batch in batches for e in batch]
        row=distribution(ms,sum(ms))
        calls.append(dict(kind=kind,first=debits[0][0],last=debits[0][-1],meanCycles=mean(debits[0]),
                          minCycles=min(debits[0]),maxCycles=max(debits[0]),**row))
    intervals=[[e['drain'] for e in run['calls'] if e['drain']] for run in runs]
    check(intervals[0]==intervals[1] and intervals[0],'different drain windows')
    return dict(calls=calls,priorDebits=intervals[0])


def queries(runs):
    rows=[]
    limits=[0,1,16] if runs[0]['image']=='c15' else [0]
    for run in runs:
        check([r['depth'] for r in run['reads']]==[1,19],'depth')
    for i,depth in enumerate((1,19)):
        for run in runs:
            layout=[(w,n) for w,num in [(1,20),(4,5)] for rep in range(num)
                    for n in (limits if rep%2==0 else reversed(limits))]
            check([(s['width'],s['limit']) for s in run['reads'][i]['rows']]==layout,'sampling order')
        for limit in limits:
            samples=[s for r in runs for s in r['reads'][i]['rows'] if s['limit']==limit]
            sizes=samples[0]['sizes']
            methods=['claim_log']*ceil(depth/limit) if limit else (
                ['token_amount_state'] if len(limits)>1 else ['metadata','pool_terms'])
            check([n for n,_,_ in sizes]==methods and all(s['sizes']==sizes for s in samples)
                  and all(0<a<32768 and 0<b<32768 for _,a,b in sizes),'query pages')
            for width in (1,4):
                group=[s for s in samples if s['width']==width]
                check(all(len(s['ms'])==width and isfinite(s['wall']) and
                      all(0<t<=s['wall'] for t in s['ms']) for s in group),'duration')
                stats=distribution([v for s in group for v in s['ms']],sum(s['wall'] for s in group))
                rows.append(dict(depth=depth,limit=limit,width=width,pages=len(sizes),
                                 requestBytes=sum(p[1] for p in sizes),responseBytes=sum(p[2] for p in sizes),
                                 maxReply=max(p[2] for p in sizes),**stats))
    return rows


def profile(root,run):
    summary=read(root/'summary.json')
    check(summary['canister_id']==run['pool'] and summary['instance_id']==0, 'target')
    check(not summary['tracing'] and summary['pages']['detail_complete']
          and summary['instructions']['detail_complete'],'summary coverage')
    # Source-level attribution is out of scope. The pinned gzip digest
    # covers the complete capture, including the large module dictionary.
    with gzip.open(root/'trace.json.gz') as f:
        blob=f.read()
    start=blob.index(b',"modules":')
    end=blob.index(b',"charge_rules":',start)
    check(blob.startswith((',"modules":{"'+run['wasm']+'":').encode(),start),'module dictionary')
    raw=json.loads(blob[:start]+blob[end:])
    del blob
    for key in ('server_generation','trace_generation','server_binary_hash'):
        check(raw[key]==summary[key],key)
    for record in (raw,summary):
        check(record['server_binary_hash']==driver['PIC'] and
              record['dropped_executions']==record['dropped_instructions']=='0' and
              not record['dropped_instructions_incomplete'] and not record['truncated'] and
              not record['runtime_cost_totals_incomplete'],'trace loss')
        cycles=sum((-1 if r['kind']=='refund' else 1)*int(r['amount'])
                   for r in record['runtime_cost_totals'] if r['unit']=='cycles')
        check(cycles==run['calls'][-2]['cycles'],'charge mismatch')
    events=raw['executions']
    expected=['metadata','pool_terms','collect_protocol'] if run['image']=='c14' else [
              'token_amount_state','collect_protocol','claim_log','claim_log']
    check(len(expected)==len(events)==int(summary['executions'])
          ==int(summary['instructions']['available_executions']),'missing call')
    results=[]
    for i,(name,e) in enumerate(zip(expected,events)):
        update=name=='collect_protocol'
        check(e['module_hash']==run['wasm'] and e['sequence_number']==str(i) and
              e['function']==('canister_update ' if update else 'canister_query ')+name and
              e['api_type']==('update' if update else 'non replicated query')
              and e['outcome']=='reply' and
              e['disposition']['state']==('committed' if update else 'not_applicable'),'turn')
        a=e['attempt']
        check(a['status']=='completed' and a['instructions_available'] and
              a['memory_details_available'] and not e['detail_truncated'] and
              not e['instruction_profile']['page_details_truncated'],'coverage')
        check(e['wasm_memory_size']==summary['wasm_memory_size'] and int(e['stable_memory_size'])==0,'memory')
        results.append(dict(method=name,instructions=int(e['instructions']),
                            pageInstructions=int(e['page_access_instructions']),
                            limitedStacks=e['instruction_profile']['stack_details_truncated'],
                            limitedOrigins=e['instruction_profile']['module_origin_map_truncated']))
    for field,name in [('instructions','total'),('page_access_instructions','page_access_total')]:
        check(sum(int(e[field]) for e in events)==int(summary['instructions'][name]),name)
    return dict(events=results,cycles=cycles,heapPages=int(summary['wasm_memory_size']),
                pageSizes=run.get('pageSizes'))


def results(folders):
    check(len(set(p.resolve() for p in folders))==6,'six fresh installations')
    result={}
    reference=None
    for i,v in enumerate(images):
        roots=folders[i::2]
        runs=[load(root,v,'ordinary' if j<2 else 'trace') for j,root in enumerate(roots)]
        for run in runs:
            reference=reference or run
            check(run['events']==reference['events'] and run['host']==reference['host'],'different workloads')
            check([r['cycles'] for r in run['calls']]==[r['cycles'] for r in runs[0]['calls']],
                  'profile charge differs')
        result[v]=dict(collections=collections(runs[:2]),queries=queries(runs[:2]),
                       profile=profile(roots[-1],runs[-1]))
    return result


def records(path):
    names=['report.json','observations.json','run.log']
    if (path/'summary.json').exists():
        names+=['summary.json','trace.json.gz']
    return {f:sha(path/f) for f in names}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',type=Path,nargs=6,help='C14 then C15 directories, two ordinary pairs then a trace pair')
    args=parser.parse_args()
    driver['inputs']()
    if args.run:
        values=results(args.run)
    else:
        saved=read(HERE/'evidence.json')
        folders=[HERE/path for path in saved['captures']]
        for folder in folders:
            check(folder.parent==HERE and folder.name.startswith('run-'),'run name')
            check(records(folder)==saved['captures'][folder.name],folder)
        check(sha(HERE/'claim.html')==saved['view'],'view')
        values=results(folders)
        check(values==saved['results'],'saved totals differ')
    print(json.dumps(values,indent=2))

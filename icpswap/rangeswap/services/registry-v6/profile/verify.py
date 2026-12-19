"""Recheck captured V6 reads and aggregate fresh local observations."""
from pathlib import Path
from math import ceil, isfinite
import argparse
import gzip
import json
import runpy

HERE=Path(__file__).resolve().parent
driver=runpy.run_path(str(HERE/'measure.py'))
check, sha, pins = driver['check'], driver['sha'], driver['PINS']
WASM=pins['../target/exact/build/registry.wasm']
DEPTHS=[16,32,144,160]
TAGS="configure token token policy pull pull issue policy return withdraw withdraw withdraw withdraw stage stage policy".split()


def read(path):
    return json.loads(path.read_bytes())


def load(root, tracing):
    report=read(root/'report.json')
    data=read(root/'observations.json')
    check(report['status']=='PASS' and report['assertionsPassed'] is True, 'failed test')
    check(data['wasm']==report['installedWasmSha256']==WASM, 'image')
    check(report['scenario']['sha256']==pins['manager.mjs'], 'scenario')
    check(report['pocketIc']['sha256']==driver['PIC'], 'server')
    check(report['artifact']['sha256']==pins['../target/exact/build/registry.manifest.json'], 'manifest')
    check(data['ledger']==pins['../../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'],
          'ledger')
    check(data['capture']==tracing, 'wrong trace window')
    depths=[g['depth'] for g in data['groups']]
    check(depths==([tracing] if tracing else DEPTHS),'depths')
    for i,g in enumerate(data['groups']):
        check(g['tags']==(TAGS if g['depth']==16 else ['issue','return']*8),'suffix')
        check(0<g['before']==g['after'],'cycle debit')
        check(len(bytes.fromhex(g['tip']))==32,'tip')
        layout=[(w,l) for w,n in [(1,24),(4,8)] for j in range(n)
                for l in ([1,8] if (i+j)%2==0 else [8,1])]
        if tracing:
            layout=[(1,1),(1,8)]
        check([(s['width'],s['limit']) for s in g['waves']]==layout,'sample order')
        for s in g['waves']:
            n=s['width']
            check(len(s['ms'])==n and isfinite(s['wall']) and
                  all(0<t<=s['wall'] for t in s['ms']),'duration')
            check(len(s['pages'])==16//s['limit'] and
                  all(0<a<32768 and 0<b<32768 for a,b in s['pages']),'page size')
            if not tracing:
                http=s['http']
                check(set(http)<={'200','202','409'} and
                      http.get('200',0)+http.get('202',0)==n*len(s['pages']) and
                      http.get('409',0)>=0,'transport')
    return data


def profile(root, data):
    summary=read(root/'summary.json')
    check(summary['canister_id']==data['registry'] and summary['instance_id']==0, 'target')
    check(not summary['tracing'] and summary['executions']=='18' and summary['pages']['detail_complete']
          and summary['instructions']['available_executions']=='18'
          and summary['instructions']['detail_complete'], 'summary coverage')
    # Origin maps account for most of this archive. Verify the SHA-256 of
    # every byte separately, and parse the totals and actual query turns.
    with gzip.open(root/'trace.json.gz') as f:
        blob=f.read()
    start=blob.index(b',"modules":')
    end=blob.index(b',"charge_rules":',start)
    check(blob.startswith((',"modules":{"'+WASM+'":').encode(),start),'module dictionary')
    raw=json.loads(blob[:start]+blob[end:])
    del blob
    for key in ('server_generation','trace_generation','server_binary_hash'):
        check(raw[key]==summary[key],key)
    for record in (raw,summary):
        check(record['server_binary_hash']==driver['PIC'] and
              record['dropped_executions']==record['dropped_instructions']=='0' and
              not record['dropped_instructions_incomplete'] and not record['truncated'],'trace loss')
    events=raw['executions']
    check(len(events)==18,'missing query')
    for i,e in enumerate(events):
        check(e['module_hash']==WASM and e['sequence_number']==str(i) and
              e['function']=='canister_query manager_log' and e['api_type']=='non replicated query'
              and e['outcome']=='reply' and e['disposition']['state']=='not_applicable','query')
        a=e['attempt']
        check(a['status']=='completed' and a['instructions_available'] and
              a['memory_details_available'] and not e['detail_truncated'] and
              not e['instruction_profile']['page_details_truncated'],'coverage')
        check(e['wasm_memory_size']==summary['wasm_memory_size'] and int(e['stable_memory_size'])==0,'memory')
    for field,name in [('instructions','total'),('page_access_instructions','page_access_total')]:
        check(sum(int(e[field]) for e in events)==int(summary['instructions'][name]),name)
    rows=[]
    for limit,part in [(1,events[:16]),(8,events[16:])]:
        rows.append(dict(depth=data['capture'],limit=limit,pages=len(part),
            queryInstructions=sum(int(e['instructions']) for e in part),
            pageInstructions=sum(int(e['page_access_instructions']) for e in part),
            limitedStacks=sum(int(e['instruction_profile']['stack_details_truncated']) for e in part),
            heapPages=int(summary['wasm_memory_size'])))
    return rows


def summary(depth,width,limit,samples):
    durations=sorted(d for s in samples for d in s['ms'])
    rank=lambda q:round(durations[ceil(q*len(durations))-1],3)
    pages=samples[0]['pages']
    return dict(depth=depth,width=width,limit=limit,completed=len(durations),
        p50ms=rank(.5),p95ms=rank(.95),
        reviewsPerSecond=round(len(durations)*1000/sum(s['wall'] for s in samples),2),
        requests=len(pages),requestBytes=sum(p[0] for p in pages),responseBytes=sum(p[1] for p in pages),
        largestReply=max(p[1] for p in pages),
        httpBusy=sum(s['http'].get('409',0) for s in samples))


def results(ordinary, traces):
    runs=[load(path,0) for path in ordinary]
    profiles=[load(path,d) for d,path in zip(DEPTHS,traces)]
    rows=[]
    for i,depth in enumerate(DEPTHS):
        groups=[run['groups'][i] for run in runs]
        references=groups+([profiles[i]['groups'][0]] if profiles else [])
        check(len({g['tip'] for g in references})==1,'different snapshots')
        for limit in [1,8]:
            pages=[w['pages'] for g in references for w in g['waves'] if w['limit']==limit]
            check(all(p==pages[0] for p in pages),'wire sizes')
            for width in [1,4]:
                waves=[s for g in groups for s in g['waves'] if s['limit']==limit and s['width']==width]
                rows.append(summary(depth,width,limit,waves))
    capture=[row for root,data in zip(traces,profiles) for row in profile(root,data)]
    return dict(ordinary=rows,profiles=capture)


def records(path):
    names=['report.json','observations.json','run.log']
    if (path/'summary.json').exists():
        names+=['summary.json','trace.json.gz']
    return {f:sha(path/f) for f in names}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',type=Path,nargs='+',help='Fresh ordinary run directories')
    parser.add_argument('--traces',type=Path,nargs=4,help='Fresh capture directories in depth order')
    args=parser.parse_args()
    driver['inputs']()
    if args.run:
        values=results(args.run,args.traces or [])
    else:
        check(not args.traces,'--traces requires --run')
        saved=read(HERE/'evidence.json')
        folders=[HERE/path for path in saved['captures']]
        check(len(folders)==6,'expected six runs')
        for folder in folders:
            check(folder.parent==HERE and folder.name.startswith('run-'),'run name')
            check(records(folder)==saved['captures'][folder.name],folder)
        values=results(folders[:2],folders[2:])
        check(values==saved['results'],'saved totals differ')
    print(json.dumps(values,indent=2))

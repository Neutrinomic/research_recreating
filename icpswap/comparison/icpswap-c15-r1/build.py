"""Recheck immutable inputs, produce the two public views and build a local candidate."""
from pathlib import Path
import os,json,re,statistics,runpy,hashlib
os.chdir(Path(__file__).resolve().parent)
assert __debug__
c=runpy.run_path('collect.py')
read,save,same,sha,plan,digest=[c[k] for k in ('read','save','same','sha','plan','digest')]
names=plan['reviewers']
identity=dict(comparison=plan['comparison'],planDigest=digest)
start='<!-- RSX-COMPARE:BEGIN -->'
end='<!-- RSX-COMPARE:END -->'
nav='<a href="#comparison">Compare</a>'
explain={
 'C01':'The difference is when a reservation counts. The original debits in the worker before calling the ledger. Until then an LP can spend the credit and cancel delivery. C15 reserves at commit. See SwapPool.mo 1125–1133 and 2485–2488.',
 'C03':'A caught error leaves a failed record. That record cannot prove the ledger effect. The 24-hour check covers Created and CreditCompleted withdrawals, with no age check on Failed itself. See SwapPool.mo 1103–1105 and 2710–2729.',
 'C07':'Factory upgrade steps do have targets and results. The next batch clears that history. Reviewers applied different retention standards. See SwapFactory.mo 532–534 and 909–920.',
 'C12':'The factory records an upgrade boundary. That does not identify a missing prefix of claims. Only C15 labels that specific gap. See SwapFactory.mo 275–285 and C15 book/claims.rs.'}
def verify_inputs():
    same(sha('inputs.sha256'),'16d0050b2b8c4f213372732340daa9b705528faf1acb88fe3e32e8a72d2279d4')
    inputs={}
    for line in Path('inputs.sha256').read_text().splitlines():
        h,f=line.split('  ',1)
        assert f not in inputs
        same(sha(f),h)
        inputs[f]=h
    same(sha('source.sha256'),'ef0e39befcd191696b3af9893b14b2a8374a9c262abda1574edf383d92617cea')
    same(read('../../rangeswap/services/journeys15/evidence.json')['images'],plan['B'])
    checks=Path('../../rangeswap/services/protocol-claims/target/batch-w2554njy/checks')
    keep=read(checks/'keep/claims.json')
    same(keep['candidate'],c['images'][1])
    same(keep['paid'],dict(gross='7',fee='3',net='4',block='6'))
    rollback=read(checks/'rollback/claims.json')
    assert rollback['rejectedDowngrade'] is True
    same(rollback['source'],rollback['candidate'])
    same(read('../../rangeswap/services/journeys15/model.json')['implementation'],'unresolved')
    return inputs
def sanitize(value):
    s=value.replace('/tmp/icpswap-research.gI7CAjfA/icpswap-v3-service/','ICPSwap/').replace('/srv/shared/exptemp_icpswap/','')
    assert not re.search(r'(?<![A-Za-z0-9_])/(?:tmp|home|srv|root|nix/store)/',s)
    return s
def check_reviews(data,metrics):
    same([d['reviewer'] for d in data],names)
    for d in data:
        for k,v in identity.items(): same(d[k],v)
        same([r['id'] for r in d['rows']],[r['id'] for r in plan['criteria']])
        for r in d['rows']:
            for key,mask,idx in [('a','maskA',0),('b','maskB',1)]:
                score=r[key]
                assert score is None or type(score)==int and 0<=score<=5
                if r['id'] in ('C09','C10','C11'):
                    same(r[mask],'-')
                    if r['id']=='C11': same(score,None)
                    else:
                        value=metrics['wallet'][idx]['p95' if r['id']=='C09' else 'cyclesM']['value']
                        same(score,sum(value<=n for n in plan['thresholds'][r['id']]))
                else:
                    assert re.fullmatch('[01?]{5}',r[mask])
                    same(score,None if '?' in r[mask] else r[mask].count('1'))
                for f in ('source','reason'):assert r[f+key.upper()].strip()
            assert r['next'].strip()
def rollup(rows):
    eligible=[r for r in rows if not r.get('excluded')]
    paired=[r for r in eligible if r['median'] is not None]
    w=sum(r['weight'] for r in paired)
    total=sum(r['weight'] for r in eligible)
    def score(i):return 20*sum(r['weight']*r['median'][i] for r in paired)/w
    return dict(rowIds=[r['id'] for r in rows],paired=[r['id'] for r in paired],missing=[r['id'] for r in eligible if r not in paired],
                coverage=w*100/total if total else None,weight=w,index=[score(0),score(1)] if w else None,
                equalWeight=[20*statistics.mean(r['median'][i] for r in paired) for i in [0,1]] if paired else None)
def triple(votes,disputed=False):
    if disputed or len(votes)!=3 or any(None in v for v in votes):return None
    return [statistics.median(v) for v in zip(*votes)]
def status(gates):
    return 'blocked' if any(r['state']!='pass' for r in gates) or not gates else 'review required'
def validate(o,d):
    for k,v in identity.items():same(o[k],v);same(d[k],v)
    same(o['rowIds'],[r['id'] for r in d['rows']])
    same(len(set(o['rowIds'])),len(plan['criteria']))
    same(d['images'],c['images'])
    same(d['original'],plan['original'])
    same(d['peers'],plan['B'])
    same(d['metrics']['outcomes']['matched'],len(d['metrics']['outcomes']['cases']))
    for f,h in d['evidence'].items(): same(h,sha(f))
    same({r['name'] for r in d['gates']},set(plan['gates']))
    same(len(d['gates']),len(plan['gates']))
    same(o['open'],[g['id'] for g in d['gates'] if g['state']!='pass'])
    for row,spec in zip(d['rows'],plan['criteria'],strict=True):
        for k,v in spec.items():same(row[k],v)
        same([v['reviewer'] for v in row['reviews']],names)
        same(row['median'],triple([(v['a'],v['b']) for v in row['reviews']]))
    same({r['id'] for r in d['rows'] if r['flag']},set(o['dissent']))
    same(d['metrics']['wallet'],read('metrics.json')['wallet'])
    same(d['metrics']['direct'],read('metrics.json')['direct'])
    same(d['metrics']['outcomes']['checkpoints'],read('outcomes/local-8f1fbwir/results.json')['reads'])
    same(o['release'],status(d['gates']))
    for k,v in rollup(d['rows']).items():same(o[k],v)
    assert all(r['criterion'] in o['rowIds'] for r in d['gates'])
    assert all(ref in d['evidence'] for r in d['rows'] for ref in r['evidence'])
    same([r['id'] for r in d['rows']],[r['id'] for r in plan['criteria']])
def bundle(inputs,m,inv,reviews):
    context=read('context.json')
    gates=[]
    for i,rec in enumerate(context['gates']):
        k,owners,a,b,next_step,depends,state=rec
        gates.append(dict(id='G'+str(i+1),name=plan['gates'][i],criterion=k,owners=owners,a=a,b=b,close=next_step,depends=depends,state=state,critical=True))
    evidence=['plan.json','runs.jsonl','metrics.json','inventory.jsonl','methods.jsonl','bench/active.mjs','bench/idle.mjs','qa/accounting.json','inputs.sha256','outcomes/evidence.json','profiles/results.json','scale/summary.json','scale/growth.json','../../PARITY.md','../../SPEC.md','../../rangeswap/services/protocol-claims/evidence.json','../../rangeswap/services/journeys15/evidence.json','../../rangeswap/services/collector15/evidence.json']
    evidence.extend(['source.sha256','manifest.json','../../rangeswap/services/journeys15/model.json',
                     '../../rangeswap/services/protocol-claims/target/batch-w2554njy/checks/keep/claims.json',
                     '../../rangeswap/services/protocol-claims/target/batch-w2554njy/checks/rollback/claims.json'])
    evidence=dict((f,sha(f)) for f in evidence)
    save('evidence.jsonl',[dict(file=k,sha256=v) for k,v in {**inputs,**evidence}.items()])
    paths=[[14,15,9],[1,2,5,7,9],[14,17],[8,15,16],[15,16],[3,4,13,16],[14,16],[14,16],[1,5,7],[1,5,7],[11,12],[15,17]]
    records=[];disputes=[]
    for i,criterion in enumerate(plan['criteria']):
        k=criterion['id']
        source=[r['rows'][i] for r in reviews]
        votes=[(r['a'],r['b']) for r in source]
        med=triple(votes)
        delta=med[1]-med[0] if med else None
        spread=[max(t)-min(t) for t in zip(*votes)] if med else None
        flag=len(set(votes))>1
        same(flag,k in explain)
        if flag:
            disputes.append(dict(id=k,submitted=votes,scope='Interpretation',resolution=explain[k],status='Evidence checked, individual judgments retained',opposing=any(a>b for a,b in votes) and any(a<b for a,b in votes)))
        entries=[]
        for name,r in zip(names,source):
            entry={key:sanitize(v) if isinstance(v,str) else v for key,v in r.items()}
            if name=='Fable' and k=='C02':
                # The submitted adapter citation exceeds its 210 lines. Use the checked assertion spans.
                for side in ('sourceA','sourceB'): entry[side]='bench/active.mjs 98–123, 132–161, 178–205 · raw/pair1–3/result.log (corrected locator)'
            if name=='Fable' and k=='C03':
                entry['clarification']='The age guard depends on state. A failed withdrawal has no general 24-hour delay.'
            entries.append(dict(reviewer=name,**entry))
        b=context['basis'][i]
        same(k,b[0])
        records.append(dict(**criterion,basis=b[1:],median=med,spread=spread,delta=delta,flag=flag,resolution=explain.get(k),
              outcome='unknown' if delta is None else 'improved' if delta>0 else 'regressed' if delta<0 else 'unchanged',
              reviews=entries,gates=[g['id'] for g in gates if k==g['criterion']],evidence=[list(evidence)[j] for j in [0]+paths[i]],
              thresholds=plan['thresholds'].get(k)))
    save('disputes.jsonl',disputes)
    same(sum(r['weight'] for r in records),100)
    growth=read('scale/growth.json')
    same(growth['summarySha256'],sha('scale/summary.json'))
    m['growth']=[[r['width'],r['side'],r['cyclesPer']['pct']] for r in growth['rows']]
    publicReviews=[dict(reviewer=r['reviewer'],verification=sanitize(r['verification']),verdict=sanitize(r['verdict']),
                         sha=inputs['reviews/'+r['reviewer'].lower()+'/original.json']) for r in reviews]
    detail=dict(**identity,rows=records,metrics=m,inventory=inv,lanes=context['lanes'],gates=gates,reviews=publicReviews,
                evidence=evidence,images=c['images'],original=plan['original'],peers=plan['B'],runtime=c['pic'])
    save('detail.json',detail)
    overview=dict(**identity,title='ICPSwap vs RangeSwap',**rollup(detail['rows']),release=status(gates),
                  open=[g['id'] for g in gates if g['state']!='pass'],dissent=[r['id'] for r in records if r['flag']],
                  slices=[j['id'] for j in inv if j['scope']=='slice'],setup=[j['id'] for j in inv if j['scope']=='setup'])
    validate(overview,detail)
    save('overview.json',overview)
    return overview,detail
def encode(data):
    return json.dumps(data,ensure_ascii=True,separators=(',',':'),allow_nan=False).replace('<','\\u003c').replace('>','\\u003e').replace('&','\\u0026')
def merge(template,o,d):
    validate(o,d)
    same(template.count(nav),1)
    same(template.count(start),1);same(template.count(end),1)
    left,rest=template.split(start)
    _,right=rest.split(end)
    part=Path('section.html').read_text()
    same(part.count('@@JS@@'),1);same(part.count('@@DATA@@'),1)
    part=part.replace('@@JS@@',Path('renderer.js').read_text()).replace('@@DATA@@',encode(dict(overview=o,detail=d)))
    assert not any(token in part for token in [start,end,'/tmp/','/home/','/srv/','/nix/store/'])
    return left+start+'\n'+part+end+right
def run():
    inputs=verify_inputs()
    m=c['collect']()
    same(runpy.run_path('outcomes/verify.py')['summarize'](Path('outcomes/local-8f1fbwir').resolve()),read('outcomes/evidence.json'))
    inv=c['inventory']()
    runpy.run_path('qa/accounting.py')
    reviews=[read(f'reviews/{name.lower()}/original.json') for name in names]
    check_reviews(reviews,m)
    save('manifest.json',dict(**identity,date='2026-12-19',environment='Local PocketIC 16.1, Linux 6.12.119 x86_64, NixOS 26.05, AMD Threadripper PRO 3975WX, Node 24.22.3. Shared host. Scheduling, host limits and subnet settings not independently controlled.',
        commands=['bash bench/run.sh pilot1','bash bench/run.sh pair1 pair2 pair3 idle1','python3 -IB build.py'],
        setup=plan['bench'],scope=plan['profiles'],boundary=plan['exclude'],sourceIndex=sha('source.sha256'),
        originalCheckout='Clean pinned Git revision, no submodule entries. Relative Motoko source paths.',
        pool='C15 overlay, opt 3, overflow checks off, exact component identities in source.sha256',
        motoko='0.14.14 relative source build, rangeswap/evidence/COMPARISON.md',rsx='0.1.5 wasm64 rustc 1.101.0-nightly 7df81381d',
        original=plan['original'],images=c['images'],peers=plan['B'],runtime=c['pic'],fixture='cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b',
        cdk='aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727',models=['gpt-6.3-astra','Fable 5.2 medium','gemini-4-neon-xhigh'],inputs=sha('inputs.sha256')))
    o,d=bundle(inputs,m,inv,reviews)
    html=Path('backup/index.html').read_text()
    same(sha('backup/index.html'),'23c30fec614aede6991e1fb672daf9ca83d55acccf04603f3a7165fbe240dad2')
    marker='<section id="roadmap">'
    template=html.replace('</a><a href="#roadmap">','</a>'+nav+'<a href="#roadmap">',1).replace(marker,start+end+'\n'+marker,1)
    same(template.replace(nav,'').replace(start+end+'\n',''),html)
    out=merge(template,o,d)
    same(merge(out,o,d),out)
    Path('publish/index.html').write_text(out)
    print('candidate',sha('publish/index.html'),o['index'],o['coverage'])
if __name__=='__main__':run()

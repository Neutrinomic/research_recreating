"""Recompute the seven comparisons from paired local receipts without invoking either app."""
from hashlib import sha256
from pathlib import Path
import json
from math import isqrt
import sys

here = Path(__file__).resolve().parent

def digest(path):
    return sha256(path.read_bytes()).hexdigest()

def check(test, why):
    if not test:
        raise ValueError(why)

def summarize(batch):
    evidence=json.loads((batch/'results.json').read_text())
    for name in ('AB/run.log', 'AB/report.json', 'BA/run.log', 'BA/report.json'):
        check(digest(batch/name)==evidence['receipts'][name], name)
    check(evidence['orders']==['AB','BA'], 'order')
    check(evidence['original']=='c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440', 'original')
    check(evidence['rewrite']=='6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069', 'rewrite')
    inputs=json.loads((batch/'inputs.json').read_text())
    for source in (here/'steps.mjs', here/'run.py', here/'plan.md',batch/'scenario.mjs'):
        [expected]=[h for path,h in inputs.items() if Path(path).name == source.name]
        check(digest(source)==expected,source.name)
    ticks=[]
    for order in evidence['orders']:
        report=json.loads((batch/order/'report.json').read_text())
        check(report['status']=='PASS' and report['assertionsPassed'] is True,order)
        check(report['scenario']['sha256']==digest(batch/'scenario.mjs'), 'scenario')
        check(report['installedWasmSha256']==evidence['rewrite'], 'installed')
        ticks.append(report['ticks']['submitted'])
        log=(batch/order/'run.log').read_text().splitlines()
        [data]=[json.loads(s[9:]) for s in log if s.startswith('OUTCOMES ')]
        check(data=={**{k:evidence[k] for k in ('original','rewrite','reads','oracle')},'order':order},'receipt')
    reads=evidence['reads']['A']
    check(reads==evidence['reads']['B'],'paired outcomes')
    Q=1<<96
    lo=isqrt(10000**60*Q**2//10001**60)+1
    hi=isqrt(10001**60*Q**2//10000**60)+1
    L=min(3000*Q//(Q-lo),3000*hi//(hi-Q))
    pre=-(-(Q-lo)*L//lo)
    fee=-(-pre*3//997)
    used=pre+fee
    gross=(Q-lo)*L//Q
    earned=((fee<<128)//L)*L>>128
    claim=earned-earned//5
    principal=(hi-lo)*L*Q//(hi*lo)
    oracle=dict(liquidity=L,used=used,fee=fee,gross=gross,earned=earned,claim=claim,principal=principal)
    check(oracle=={k:int(v) for k,v in evidence['oracle'].items()},'integer oracle')
    for name in ('quote','minimumRefused','feeRefused'):
        check(reads[name]==reads['initial'],name)
    rows=[]
    for label, amount, fee_expected, asset in (('withdrawal',1000,2,1),('claim',claim,2,0),('close',principal,2,0)):
        pre=reads[{'withdrawal':'partial','claim':'withdrawal','close':'claim'}[label]]
        post=reads[label]
        wallet=lambda r:int(r['sub1'] if asset else r['values'][0])
        vault=lambda r:int(r['values'][1+3*asset])
        net=wallet(post)-wallet(pre)
        check(net==amount-fee_expected and vault(pre)-vault(post)==amount,label)
        check(int(post['lengths'][asset])==int(pre['lengths'][asset])+1,label)
        rows.append(dict(case=label,asset=asset,gross=amount,chargedFee=fee_expected,net=net))
    check(reads['partial']['credit']==dict(balance0=str(6000-used), balance1=str(6000+gross)), 'credit delta')
    check(reads['close']['positions']==0, 'position closed')
    return dict(localOnly=True,sourceCommit='5975bb2b3467c08d3e6efff057cc0582ca0342f8',
                original=evidence['original'],rewrite=evidence['rewrite'],
                pairedRuns=2,orders=evidence['orders'],submittedTicks=ticks,
                matched=7,cases=['quote','minimumRefused','feeRefused','partial','withdrawal','claim','close'],
                unchanged=['quote','minimumRefused','feeRefused'],oracle=oracle,payouts=rows,
                inputOffer=4000,remainder=4000-used,failedMinimum=3000,failedFee=3,
                resultFile=batch.name+'/results.json',resultSha256=digest(batch/'results.json'),
                planSha256=digest(here/'plan.md'),scenarioSha256=digest(batch/'scenario.mjs'))

if __name__=='__main__':
    if len(sys.argv)==2:
        print(json.dumps(summarize(Path(sys.argv[1]).resolve()),indent=2))
    else:
        saved=json.loads((here/'evidence.json').read_text())
        check(summarize((here/saved['resultFile']).parent)==saved,'summary')
        print('Matched seven outcomes across both local orderings.')

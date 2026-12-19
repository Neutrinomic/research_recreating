"""Verify the stored release identities, reports, traces and payments without executing report commands."""
import argparse
import json
from pathlib import Path
import re
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import run
import models
import threshold
from audit import require, CLI

V6 = 'd90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2'
POOL = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369'
LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b'
STAGES = ['funding','manual','unknown','feeHold','sparse','reconnect','paused','frozen',
          'released','retry','recovered','retired','closed']


def unique(pairs):
    require(len(dict(pairs)) == len(pairs),'duplicate JSON name')
    return dict(pairs)


def parse(text):
    return json.loads(text, object_pairs_hook=unique)


def marker(log, prefix):
    row, = [line.removeprefix(prefix) for line in log.splitlines() if line.startswith(prefix)]
    return parse(row)


def same(actual,expected,label):
    require(json.dumps(actual,sort_keys=True)==json.dumps(expected,sort_keys=True),label)


def outcome(delta):
    residual = 3+delta
    dust = residual if residual<=3 else 0
    returned = residual-3 if residual>3 else 0
    checks = []
    for stage,n in zip(('funding','held','unrestored','unknown','wrongBlock','combined',
                        'withdrawn','recovered'),(1,1,1,1,1,2,3,3),strict=True):
        refund_due = residual>3 and stage in ('held','unrestored')
        output_due = stage not in ('funding','recovered')
        credit = dust if output_due and n<3 else 0
        if stage=='combined':
            credit += 10
        checks.append(dict(stage=stage,examined=n,items=int(output_due)+int(refund_due),
                           pendingFunding=int(stage=='funding'),available=credit,
                           reserved=[residual if refund_due else 0,2995 if output_due else 0]))
    return dict(delta=delta,checks=checks,pool=POOL,registry=V6,fee=3,residual=residual,available=dust,
                reserved=residual-dust,refund=returned,outputReserved=2995,outputNet=2993,
                inputNet=7+dust+returned,block='7')


def installed(folder,name):
    data = parse((folder/(name+'.json')).read_bytes())
    require(data['status']=='PASS' and data['assertionsPassed'] is True and
            data['installedWasmSha256']==V6 and data['ticks']['submitted']>0,name)
    scenario = 'mixed.mjs' if name=='mixed' else 'target/threshold.mjs'
    for k,file in [('artifact',ROOT/run.V6),('scenario',ROOT/scenario)]:
        info = data[k]
        require(info['sha256']==run.sha(file) and info['bytes']==file.stat().st_size
                and Path(info['path']).name==file.name,name+'/'+k)
    require(data['pocketIc']['sha256']==run.POCKET,'PocketIC')
    log = (folder/(name+'.log')).read_text()
    require(log.count('Local fresh-install test passed.')==1,name+' log')
    require(log.count('verified. '+LEDGER)==1,'fixture ledger')
    if name=='mixed':
        same(marker(log,'OWNER_ACTIVITY_PEERS '),dict(registry=V6,pool=POOL,ledger=LEDGER),'peers')
        same(marker(log,'OWNER_ACTIVITY_MIXED '),dict(transactions=47,ownerRows=46,records='81',
             creation='10',unknownBlock='9',paidBlock='5'),'settlement')
        result = marker(log,'QUEUE_MIXED ')
        same(result,dict(registry=V6,pool=POOL,ledger=LEDGER,stages=STAGES,pages=22,
                         held=['500','1000'],callerIsolation=True,stale=True,disconnect=True,
                         pageBudget=True,retired=True,finalExamined=46),'owner queue')
        return result
    result = marker(log,'QUEUE_THRESHOLD ')
    same(result,outcome(run.CASES[name]),'threshold '+name)
    return result


def verify(output):
    models.check()
    require(run.sha(ROOT/'dependencies.sha256')==run.PINS,'pins')
    for line in (ROOT/'dependencies.sha256').read_text().splitlines():
        sha,path = line.split('  ',1)
        require(sha==run.sha(ROOT/path),path)
    require((ROOT/'target/threshold.mjs').read_text()==threshold.module(),'threshold source')
    spec = output/'verification.toml'
    require(spec.read_text()==run.expanded(),'application plan')
    plan = tomllib.loads(spec.read_text())
    folder = output/'checks'
    report = parse((folder/'report.json').read_bytes())
    require(report['schema']=='cdk-rsx-proof-workspace-v1' and report['cliSha256']==CLI
            and report['status']=='checks-passed' and report['skipped']==[]
            and report['implementation']=='unresolved' and report['designOnly'] is False
            and report['qualified'] is False and report['qualificationRequested'] is False,'RSX scope')
    inputs = {str(f.relative_to(ROOT)):run.sha(f) for f in (ROOT/'proof').rglob('*') if f.is_file()}
    inputs.update({f:run.sha(ROOT/f) for f in run.FILES})
    inputs['proof/verification.toml'] = run.sha(spec)
    require(report['inputs']==inputs,'RSX inputs')
    rows = report['checks']
    require(len(rows)==21,'RSX checks')
    out = Path(rows[0]['report']).parents[1]
    cli,tlc = rows[0]['command'][0],rows[0]['command'][10]
    # The expanded plan is checked byte for byte above. The original
    # manifest carries only the sealed model and controls.
    _,pins = models.design()
    models.check_rows(folder,report,plan,{**inputs,'proof/verification.toml':pins['proof/verification.toml']})
    results = {}
    for task,row in zip(plan['check'],rows,strict=True):
        name = task['name']
        require(all(row[k]==task[k] for k in ('name','kind','claims')),name)
        args = {'{cli}':cli, '{tlc}':tlc, '{out}':str(out/name)}
        if name in run.CASES:
            args['{pocketic}'] = row['command'][row['command'].index('--pocket-ic')+1]
            args['{out}.json'] = str(out/(name+'.json'))
        require(row['command']==[args.get(x,x) for x in task['command']],name+' command')
        if task['kind']!='custom':
            require(row['report']==str(out/name/'summary.json'),name+' report')
        else:
            require(row['status']=='app-command-passed' and row['exitCode']==0,name)
            if name in run.CASES:
                results[name] = installed(folder,name)
    require(set(results)==set(run.CASES),'scenario coverage')
    spec_claim, = plan['claim']
    claim, = report['claims']
    require(all(claim[k]==v for k,v in spec_claim.items()) and claim['qualified'] is False
            and claim['qualifiedEvidence']==[] and claim['implementation']=='unresolved'
            and claim['checks']==[r['name'] for r in rows],'evidence scope')
    log = (folder/'wallet.log').read_text()
    for k,n in dict(tests=40, pass_count=40, fail=0, skipped=0, cancelled=0, todo=0).items():
        label = 'pass' if k=='pass_count' else k
        require(re.findall(r'^ℹ '+label+r' (\d+)$',log,re.M)==[str(n)],label+' count')
    require(log.count('✔ ')==40,'Node test rows')
    return dict(report=run.sha(folder/'report.json'),inputs=len(inputs),checks=len(rows),
                design=dict(states=77,witnesses=10,controls=14),native=40,installed=results,
                qualified=False,implementation='unresolved')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

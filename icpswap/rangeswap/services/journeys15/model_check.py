"""Verify the model checks and bind the separate fresh delivery report to the same observations."""
from pathlib import Path
import sys
import tomllib
sys.path.insert(0,str(Path(__file__).resolve().parent))
import verify as v
from proof_run import TLC,tools

c=v.c
root=c.HERE
require=c.require


def check(directory):
    batch=directory/'checks'
    result=c.read(batch/'report.json')
    require(result['status']=='checks-passed' and result['implementation']=='unresolved'
            and result['skipped']==[] and result['qualified'] is False
            and result['designOnly'] is False and result['cliSha256']==c.md(c.CLI), 'report')
    plan=tomllib.loads((root/'proof/verification.toml').read_text())
    require(len(result['inputs'])==19 and len(plan['check'])==len(result['checks'])==11, 'plan')
    for path,sha in result['inputs'].items():
        require(c.md(root/path)==sha,path)
    controls={}
    witnesses={}
    for step,actual in zip(plan['check'],result['checks']):
        name=step['name']
        require((name,step['kind'])==(actual['name'],actual['kind']),name)
        if step['kind']=='custom':
            require(actual['status']=='app-command-passed' and actual['exitCode']==0,name)
            continue
        file=batch/name/'summary.json'
        require(actual['report']==str(file) and actual['sha256']==c.md(file),file)
        summary=c.read(file)
        require(summary['target']=='ic' and summary['jarSha256']==tools[TLC] and
                summary['loadedModules']==['IndependentDelivery','Naturals'] and
                summary['invariants']==['IndependentDelivery'] and
                summary['sourceSha256']['IndependentDelivery.tla']==c.md(root/'proof/IndependentDelivery.tla') and
                summary['configSha256']==c.md(root/step['command'][step['command'].index('--config')+1]),name)
        if step['kind']=='control':
            require(actual['status']=='fault-detected' and summary['status']=='refuted' and
                    actual['counterexample']['invariant']=='IndependentDelivery' and
                    actual['counterexample']['initial'] is False and actual['counterexample']['actions'],name)
            controls[name]=actual['counterexample']['actions']
            continue
        safety,*paths=summary['results']
        require(actual['status']==summary['status']==safety['outcome']=='bounded' and
                safety['case']=='Safety' and safety['distinctStates']==50 and safety['queuedAtExit']==0, name)
        for trace in paths:
            op=trace['case']
            require(trace['outcome']=='witness' and trace['expectedViolation']==op and trace['actions']
                    and op in step['command'],op)
            witnesses[op]=trace['actions']
    require(len(witnesses)==6 and len(controls)==8,'witnesses and controls')
    folder=batch/'installed'
    fresh=v.validate('delivery',c.read(folder/'report.json'),(folder/'cli.log').read_text(),
                     folder,v.expected(),v.lines())
    v.expect_equal(fresh,c.read(folder/'checked.json'),'independent recording')
    v.expect_equal(fresh,c.read(root/'evidence.json')['results']['delivery'],'installed observation')
    return dict(distinctStates=50,controls=controls,witnesses=witnesses,
                installed=fresh['observed']['DELIVERY15'],status=result['status'],
                implementation=result['implementation'])


if __name__=='__main__':
    folder=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else root/'target/proof-npent3x4'
    print(c.fmt(check(folder)),end='')

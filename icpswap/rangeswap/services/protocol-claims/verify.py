"""Verify the sealed local protocol-claim reports. Never run commands from evidence."""
import argparse
import json
from pathlib import Path
import re
import sys
import tomllib

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import models
import run
from audit import require, CLI

PINS='337b2ec0bd0c01e8a5285000ea67f265700df2290108efc97ce6749ec7ebb6c7'
V6='d90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2'
V7='041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c'
C13='b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711'
C14='ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369'
C15='6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069'
REVISIONS={'fresh':[180,180,194],'rollback':[34,54],'keep':[38,38,61],
           'linked':[40,40,63],'edge':[256,256,279],'gap':[257,257,278,278,292]}
WEEK=604800000000000


def unique(pairs):
    require(len(dict(pairs))==len(pairs),'duplicate JSON field')
    return dict(pairs)


def parse(text):
    return json.loads(text,object_pairs_hook=unique)


def read(path):
    return parse(path.read_bytes())


def same(a,b,label):
    require(json.dumps(a,sort_keys=True)==json.dumps(b,sort_keys=True),label)


def total(rows):
    return [str(sum(int(r['amounts'][t]) for r in rows)) for t in (0,1)]


def wallet(name,r):
    n={'fresh':18,'gap':5}.get(name,4)
    gap=name=='gap'
    offset=2 if gap else 0
    high=n-offset
    keep=name not in ('fresh','rollback')
    require(r['mode']==name and r['creation']=='10' and r['candidate']==C15
            and r['source']==(C14 if keep else C15)
            and r['intermediate']==(C13 if name=='linked' else None)
            and r['restoredRegistry'] is keep and r['rejectedDowngrade'] is (name=='rollback'),name+' route')
    same(r['paid'],dict(gross='7',fee='3',net='4',block='6') if keep else None,name+' hold')
    rows=r['rows']
    require(len(rows)==n and r['high']==high,name+' high')
    require(r['unindexed_records']==('257' if gap else '0')
            and r['prior_last_ns']==(rows[1]['committed_at_ns'] if gap else '0'),name+' prefix')
    require(0<r['bytes']<1024 and r['bytes']=={'fresh':278,'gap':116}.get(name,119),name+' Wire page')
    stamps=[int(row['committed_at_ns']) for row in rows]
    indices=[int(row['index']) for row in rows]
    require(indices[:2]==[26,32] and indices[-1]==REVISIONS[name][-1]-1
            and indices==sorted(set(indices)),name+' chain positions')
    for i,(stamp,row) in enumerate(zip(stamps,rows,strict=True)):
        require(0<stamp<2**64 and str(stamp)==row['committed_at_ns'],name+' time')
        if i:
            elapsed=stamp-stamps[i-1]
            require(elapsed>=0 and (elapsed<WEEK)==(i==n-1),name+' seven days')
        same(row['amounts'],{1:['11','0'],2:['0','10']}.get(i,['11','10']),name+' values')
    same(r['totals'],total(rows),name+' lifetime')
    same(r['visible'],total(rows[offset:]),name+' suffix')
    scans=[]
    for i,width in enumerate([16 if name=='fresh' else 1,1,2,7,16]):
        frozen=high-int(i==0)
        scans.append(dict(limit=width,calls=(frozen+width-1)//width,high=frozen,newHigh=high))
    same(r['scans'],scans,name+' interleaving')
    obs=r['observations']
    start=2 if keep else 0
    pos=0
    for i in range(start,n):
        accrued=obs[pos]['inventory']
        spent=[str(int(v)-int(a)) for v,a in zip(accrued,rows[i]['amounts'],strict=True)]
        require(all(0<=int(v)<2**64 for v in spent),name+' inventory')
        for stage in (['accrued','tooEarly','collected','empty'] if i else ['accrued','collected','empty']):
            paid=stage in ('collected','empty')
            expected=i-offset+int(paid)
            same(obs[pos],dict(stage=stage,high=expected,inventory=spent if paid else accrued,
                due=['0','0'] if paid else rows[i]['amounts'],firstPage=min(16,expected),
                complete=not gap and expected<=16),name+' '+stage)
            pos+=1
    require(pos==len(obs),name+' all stages')


def installed(folder,name,replays):
    d=folder/name
    t=read(d/'run.json')
    require(t['status']=='PASS' and t['assertionsPassed'] is True and t['installedWasmSha256']==V6
            and t['ticks']['submitted']>0 and t['pocketIc']['sha256']==run.POCKET,name+' installed')
    for key,p in [('scenario',ROOT/'scenario.mjs'),('artifact',run.V6)]:
        same(t[key],dict(path=str(p),sha256=run.sha(p),bytes=p.stat().st_size),name+' '+key)
    log=(folder/(name+'.log')).read_text()
    require(log.count('Local fresh-install test passed.')==1 and
            log.count('verified. cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b')==1,
            name+' ledger')
    r=read(d/'claims.json')
    wallet(name,r)
    cuts=r['cuts']
    revisions=REVISIONS[name]
    for i,c in enumerate(cuts):
        if c['label'] in ('restored','reopened'):
            same(cuts[i-1]['tip'],c['tip'],name+' retained tip')
    for label,cut,rev in zip(run.CASES[name],cuts,revisions,strict=True):
        check=read(d/label/'anchor.json')
        file=d/label/'history.bin'
        same(dict(label=label,**check),cut,name+' sealed observation')
        count={'closing':len(r['rows'])-1,'reopened':len(r['rows'])-1,'after':len(r['rows'])}.get(label,2)
        require(cut['revision']==rev and cut['pages']==(rev+7)//8 and cut['claims']==count
                and cut['wasm']==(r['source'] if label=='before' else C15)
                and cut['source']==cuts[0]['source'] and re.fullmatch('[a-f0-9]{64}',cut['tip'])
                and file.stat().st_mode & 0o777==0o600 and cut['sha256']==run.sha(file),name+' history')
        rows=[dict(sequence=i+1,timestamp_ns=row['committed_at_ns'],
                   amount0=row['amounts'][0],amount1=row['amounts'][1]) for i,row in enumerate(r['rows'][:count])]
        expected=dict(**check,native=f'Verified {rev} canonical records, {count} protocol claims',entries=rows)
        if name=='fresh' and label=='closing':
            expected['refused']=['collection hash','realized fees']
        same(next(replays),expected,name+' exact reconstruction')
    return dict(records=revisions,claims=len(r['rows']),visible=r['high'],totals=r['totals'],
                publicTotals=r['visible'],priorRecords=int(r['unindexed_records']),heldPayment=r['paid'],
                checkpoints=len(r['observations']),firstPageBytes=r['bytes'],sha256=run.sha(d/'claims.json'))


def verify(output):
    models.check()
    require(run.sha(ROOT/'dependencies.sha256')==PINS,'pins')
    for line in (ROOT/'dependencies.sha256').read_text().splitlines():
        sha,path=line.split('  ',1)
        require(sha==run.sha(ROOT/path),path)
    spec=output/'verification.toml'
    require(spec.read_text()==run.expanded(),'application plan')
    plan=tomllib.loads(spec.read_text())
    folder=output/'checks'
    report=read(folder/'report.json')
    require(report['schema']=='cdk-rsx-proof-workspace-v1' and report['cliSha256']==CLI
            and report['status']=='checks-passed' and report['skipped']==[]
            and report['implementation']=='unresolved' and report['designOnly'] is False
            and report['qualified'] is False and report['qualificationRequested'] is False,'RSX scope')
    inputs={str(p.relative_to(ROOT)):run.sha(p) for p in (ROOT/'proof').rglob('*') if p.is_file()}
    inputs.update({f:run.sha(ROOT/f) for f in run.FILES})
    inputs['proof/verification.toml']=run.sha(spec)
    same(report['inputs'],inputs,'RSX inputs')
    rows=report['checks']
    require(len(rows)==25,'RSX checks')
    out=Path(rows[0]['report']).parents[1]
    cli,tlc=rows[0]['command'][0],rows[0]['command'][10]
    models.check_rows(folder,report,plan,inputs)
    for task,row in zip(plan['check'],rows,strict=True):
        name=task['name']
        require(all(row[k]==task[k] for k in ('name','kind','claims')),name)
        args={'{cli}':cli, '{tlc}':tlc, '{out}':str(out/name)}
        same(row['command'],[args.get(x,x) for x in task['command']],name+' command')
        if task['kind']!='custom':
            require(row['report']==str(out/name/'summary.json'),name+' report')
        else:
            require(row['status']=='app-command-passed' and row['exitCode']==0,name)
    requirement,=plan['claim']
    claim,=report['claims']
    require(all(claim[k]==v for k,v in requirement.items()) and claim['qualified'] is False
            and claim['qualifiedEvidence']==[] and claim['implementation']=='unresolved'
            and claim['checks']==[r['name'] for r in rows],'evidence scope')
    same(read(folder/'release.log'),read(ROOT/'pins.json'),'release')
    require(read(ROOT/'pins.json')['wasm']==C15,'pool digest')
    same(read(folder/'release/registry.log'),read(ROOT/'registry/target/exact/preflight.log'),'registration build')
    v7=read(ROOT/'registry.json')
    require(v7['wasm']==V7 and v7['manifest']==run.sha(ROOT/'registry/target/exact/build/registry.manifest.json')
            and v7['wasm']==run.sha(ROOT/'registry/target/exact/build/registry.wasm'),'registry digest')
    math=read(folder/'arithmetic.log')
    same(math,read(ROOT/'target/arithmetic.json'),'integer model')
    same(math['counts'],dict(proof=20,witness=17,control=21),'integer scope')
    refinement=read(ROOT/'target/cursor.json')
    require([refinement[k] for k in ('proofs','witnesses','controls')]==[10,3,5] and
        list(refinement['results'].values())==['unsat']*10+['sat']*8,'wire cursor model')
    native=(folder/'native.log').read_text()
    require('test result: ok. 120 passed; 0 failed; 1 ignored;' in native
            and 'replay_verified_history ... ignored' in native
            and 'widest Wire request 63 and page 779 bytes' in native
            and native.count('test book::claims::tests::')==4,'native suite')
    log=(folder/'reader.log').read_text()
    require(log.count('✔ ')==12 and 'ℹ pass 12' in log and 'ℹ fail 0' in log,'reader')
    reg=ROOT/'registry/target'
    registry=read(reg/'design/report.json')
    rows=registry['checks']
    require(registry['designOnly'] and registry['status']=='design-checked' and registry['skipped']==[]
            and registry['cliSha256']==CLI and len(rows)==14 and rows[0]['distinctStates']==2308
            and len(rows[0]['witnesses'])==14 and rows[0]['status']=='bounded'
            and all(row['status']=='fault-detected' for row in rows[1:]),'registry model')
    same(registry['inputs'],{str(p.relative_to(reg.parent)):run.sha(p)
                             for p in (reg.parent/'proof').glob('*') if p.is_file()},'rotation inputs')
    for row in rows:
        require(row['sha256']==run.sha(reg/'design'/row['name']/'summary.json'),'rotation receipt')
    require('test result: ok. 59 passed; 0 failed; 0 ignored;' in (reg/'native.log').read_text(),'registry native')
    replay=(folder/'replay.log').read_text().splitlines()
    tests=[line for line in replay if line.startswith('test book::upgrade::rebuild::restore_tests::')]
    require(len(tests)==3 and len(set(tests))==3 and all(line.endswith(' ... ok') for line in tests),
            'restoration probes')
    entries=[parse(line) for line in replay if line.startswith('{')]
    require(len(entries)==19,'cut count')
    it=iter(entries)
    result={name:installed(folder,name,it) for name in run.CASES}
    require(next(it,None) is None,'unaccounted replay')
    return dict(report=run.sha(folder/'report.json'),inputs=len(inputs),checks=len(report['checks']),
                design=dict(states=176,witnesses=11,controls=13),rotation=dict(states=2308,witnesses=14,controls=13),
                z3=math['counts'],cursor=dict(proofs=10,witnesses=3,controls=5),
                pool=120,registry=59,restore=3,reader=12,certificates=len(entries),
                replayed=sum(r['revision'] for r in entries),installed=result,
                qualified=False,implementation='unresolved')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

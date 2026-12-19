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
import prepare
from audit import check_run, fingerprint, require, CLI

V6 = 'd90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2'
REVISIONS = dict(direct=10, single=15, linked=17, series=19, chain=21)
SOURCE = dict(single='upgrade1213', linked='upgrade111213', series='upgrade10111213',
              chain='upgrade9111213')


def unique(pairs):
    require(len(dict(pairs)) == len(pairs),'duplicate JSON name')
    return dict(pairs)


def parse(text):
    return json.loads(text, object_pairs_hook=unique)


def marker(log, prefix):
    row, = [line.removeprefix(prefix) for line in log.splitlines() if line.startswith(prefix)]
    return parse(row)


def release(data, name, archive):
    pair = archive['direct'] if name == 'direct' else archive['pairs'][SOURCE[name]]
    dst = pair['keep' if name == 'direct' else 'candidate']
    require((data['from'],data['to'],data['registry']) ==
            (pair['baseline']['wasm'],dst['wasm'],V6),'release pair')


def path_check(data,name,archive):
    release(data,name,archive)
    start, count = REVISIONS[name], 2 if name=='direct' else 1
    require((data['path'],data['start'],data['end']) == (name,start,start+count),'path revision')
    hold = dict(gross='100',fee='2',net='98',block='13') if name=='direct' else None
    require(data['withdrawal'] == hold,'path withdrawal')
    groups = []
    for key in ('fresh','current'):
        batch = data[key]
        fresh = key=='fresh'
        require(batch['batch']==key and batch['waitingFor'] is None
                and batch['confirmed']==(count if fresh else 0)
                and batch['revision']==(start if fresh else start+count),'batch')
        group = []
        for i,t in enumerate(batch['tasks']):
            group.append((t['pool'],t['creation']))
            require(t['id']==key+'/'+t['pool'] and int(t['creation'])>0 and t['action']=='none'
                    and t['attempts']==1 and t['error'] is None and t['possibleOpen'] is False,
                    'terminal task')
            if fresh:
                require(t['stage']=='Done' and t['revision']==start+i+1 and
                        re.fullmatch('(?:[a-f0-9]{2})+',t['snapshot']),'confirmation')
            else:
                require(t['stage']=='Skipped' and t['revision'] is None and t['snapshot'] is None,
                        'skipped target')
        require(len(group)==len(set(group))==count,'unique targets')
        groups.append(group)
    require(groups[0]==groups[1],'batch replay')
    return dict(start=start, end=start+count, registered=count, skipped=count, withdrawal=hold)


def installed(folder,name,archive):
    data = parse((folder/(name+'.json')).read_bytes())
    require(data['status']=='PASS' and data['assertionsPassed'] is True and
            data['installedWasmSha256']==V6 and data['ticks']['submitted']>0,name)
    for k,file in [('artifact',ROOT/run.V6),('scenario',ROOT/run.CASES[name])]:
        info = data[k]
        require(info['sha256']==run.sha(file) and info['bytes']==file.stat().st_size
                and Path(info['path']).name==file.name,name+'/'+k)
    require(data['pocketIc']['sha256']==run.POCKET,'PocketIC')
    log = (folder/(name+'.log')).read_text()
    require(log.count('Local fresh-install test passed.')==1,name+' log')
    if name in run.PATHS:
        return path_check(marker(log,'UPGRADE14_PATH '),name,archive)
    if name=='observe':
        return dict(controls=14)
    require(name=='registered','scenario')
    return pressure(log,archive)


def pressure(log,archive):
    data = marker(log,'UPGRADE14_RENEWED ')
    release(data,'direct',archive)
    version = data['version']
    require(re.fullmatch('[1-9][0-9]*',version) and int(version)>32787,'management version')
    pool = data['pool']
    require(re.fullmatch('[a-z0-9-]+',pool),'registered pool')
    times = data['elapsedMs']
    require(len(times)==14 and all(type(v) is int and v>0 for v in times),'observation times')
    expected = dict(registry=V6,pool=pool,creation='8',version=version,
        observed=dict(source=7,destination=7),observations=14,installed=1,registered=1,revision=10,
        rerun='Skipped',transactions=[6,32785,32786],owners=36,high=str(2**64-1),
        protectedRefusals=16,blocks=['6',None],renewed='13',elapsedMs=times,
        hold=dict(block='14',gross='100',fee='2',net='98',pendingSync=32787,
                  admissions=32787,pendingPayments=0))
    expected.update({'from':data['from'],'to':data['to']})
    require(json.dumps(data,sort_keys=True)==json.dumps(expected,sort_keys=True),'recovery receipts')
    stages = [f'RENEWED_FIXTURE {pool} creation 8']
    stages += [f'RENEWED_PREFIX {n}' for n in range(4096,32769,4096)]
    stages.append('RENEWED_PREPARED admissions 32786 owners 36')
    for i in range(1,15):
        if i==5:
            stages.append('RENEWED_INSTALLED '+pool)
        if i==7:
            stages.append('RENEWED_REGISTERED 10')
        client = 'source' if i in (1,2,3,4,5,7,9) else 'destination'
        mode = 2 if 4<=i<=11 else 0
        paused = 'true' if 4<=i<=10 else 'false'
        height = 32860+(i>=4)+(i>=12)
        stages.append(f'RENEWED_OBSERVATION {i} {client} mode {mode} paused {paused} records {height}')
    stages.extend(['RENEWED_REOPENED observations 14','RENEWED_WITHDRAWAL ledger1 13'])
    require([line for line in log.splitlines() if line.startswith('RENEWED_')]==stages,
            'installed sequence')
    return data


def verify(output):
    models.check()
    original = ROOT.parent
    for filename,digest in [
        (original/'SHA256SUMS','d09e367feeba599284460fd1d98b6bddb2256aa093b6a30277388b5f23bfca1e'),
        (original/'dependencies.sha256','93f0ed92576e13843a8001f4c863863e5d9fa7cadd63d841171ed972f92d7e49'),
        (run.PROFILE/'inputs.sha256','e5d43469923d15d95f8b1ada1a6d6fc113d4907f67341f5932a7ad4a49d8ef4d')]:
        for line in prepare.checked(filename,digest).decode().splitlines():
            pin,name = line.split('  ',1)
            prepare.checked(filename.parent/name,pin)
    registry = parse(prepare.checked(ROOT/run.V6,run.MANIFEST))
    require(registry['wasmSha256']==V6,'registry manifest')
    prepare.checked((ROOT/run.V6).with_name('registry.wasm'),V6)
    for name in prepare.MODULES:
        script = name+'.mjs'
        require((prepare.OUT/script).read_text()==prepare.project(name,(original/script).read_text()),
                'generated '+name)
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
    inputs.update({f:run.sha(ROOT/f) for f in run.FILES+run.GENERATED})
    inputs['proof/verification.toml'] = run.sha(spec)
    require(report['inputs']==inputs,'RSX inputs')
    rows = report['checks']
    require(len(rows)==24,'RSX checks')
    out = Path(rows[0]['report']).parents[1]
    cli,tlc = rows[0]['command'][0],rows[0]['command'][10]
    summaries,traces,results = {},{},{}
    archive = parse((run.PROFILE.parent/'pool/archive.json').read_bytes())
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
            summaries[name] = check_run(folder/name,task,row,inputs,traces,models.EXPECTED)
        else:
            require(row['status']=='app-command-passed' and row['exitCode']==0,name)
            if name in run.CASES:
                results[name] = installed(folder,name,archive)
    require(fingerprint(summaries)==models.SUMMARIES and fingerprint(traces)==models.TRACES,
            'TLC summaries and traces')
    require(set(results)==set(run.CASES),'scenario coverage')
    spec_claim, = plan['claim']
    claim, = report['claims']
    require(all(claim[k]==v for k,v in spec_claim.items()) and claim['qualified'] is False
            and claim['qualifiedEvidence']==[] and claim['implementation']=='unresolved'
            and claim['checks']==[r['name'] for r in rows],'evidence scope')
    log = (folder/'native.log').read_text()
    for k,n in dict(tests=45, pass_count=45, fail=0, skipped=0, cancelled=0, todo=0).items():
        label = 'pass' if k=='pass_count' else k
        require(re.findall(r'^ℹ '+label+r' (\d+)$',log,re.M)==[str(n)],label+' count')
    require(log.count('✔ ')==45,'Node test rows')
    require((folder/'arithmetic.log').read_bytes()==(ROOT/'algebra/capacity.log').read_bytes(),
            'arithmetic checks')
    require((folder/'sources.log').read_text().strip()==
            'Checked 8 capacity and request sources in each of 10 C13 and C14 manifests.','sources')
    return dict(report=run.sha(folder/'report.json'),inputs=len(inputs),checks=len(rows),
                design=dict(states=171,witnesses=9,controls=11),
                arithmetic=dict(proofs=20,witnesses=11,controls=12),native=45,
                installed=results,qualified=False,implementation='unresolved')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

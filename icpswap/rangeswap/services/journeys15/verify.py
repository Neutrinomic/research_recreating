"""Bind installed observations to 22 journeys and compare with earlier independent baselines."""
import argparse
from collections import Counter
from pathlib import Path
import re
import sys

sys.path.insert(0,str(Path(__file__).resolve().parent))
import campaign as c

HERE = c.HERE
require = c.require
read = c.read
PINS = read(HERE/'pins.json')
C14 = read(c.T/'wallet/evidence.json')
C15 = c.C15
V7 = c.V7
V6 = read(c.S/'registry-v6/registered/evidence.json')
LEDGER = c.md(c.LEDGER)
JOURNEYS = [
    ['market','trader'], ['consent','handoff','identity'], ['trader','funding','route'], ['trader','official'],
    ['returns'], ['trader','positions'], ['trader','delivery'], ['official','below','equal','above'],
    ['handoff','funding','positions'], ['positions','market'], ['positions','replacement'], ['positions','market'],
    ['positions','replacement'], ['positions','replacement'], ['creator','handoff','overlap','trader'],
    ['identity','overlap','creator'], ['trader','owner','mixed','route'], ['manager','receipts','owner'],
    ['market','delivery'], ['market','delivery','history','owner'], ['manager','trader'], ['returns','manager','positions'],
]


def expect_equal(a,b,label):
    require(c.fmt(a)==c.fmt(b), (label,a,b))


def upstream():
    old = c.T/'evidence.json'
    require(c.md(old)=='d2f91b402cd8464d59806f27f2a453065aaa1ff863ec071dbdab9741816b8737',old)
    inventory = read(old)
    listed = re.findall(r'^\*\*(J\d+)\. (.*?)\.\*\*', (c.APP.parent/'SPEC.md').read_text(), re.M)
    require(len(listed)==len(JOURNEYS)==len(c.CASES)==22, 'journey count')
    require({k for cases in JOURNEYS for k in cases}==set(c.CASES), 'journey map')
    counts = {key: Counter() for key,_ in listed}
    methods = []
    for line in (c.APP.parent/'PARITY.md').read_text().splitlines():
        if line.startswith('| [`'):
            fields = [s.strip() for s in line.split('|')]
            if len(fields)>=6 and fields[2] in ('query','update') and fields[3] in counts:
                counts[fields[3]][fields[5]] += 1
                methods.append(fields[1])
    require(len(set(methods))==len(methods)==263, 'pinned public methods')
    result = {}
    for i,((key,name),cases) in enumerate(zip(listed,JOURNEYS),1):
        saved = inventory['journeys'][key]
        require(key==f'J{i}' and saved['name']==name and Counter(saved['cumulativeMethods'])==counts[key],key)
        result[key] = dict(name=name, cases=cases)
    return dict(upstream=inventory['upstream'], priorMethodCounts=inventory['cumulativeMethods'],
                priorOpen=inventory['openMethods'], journeys=result)


def upgrade():
    # Separate earlier KEEP exercise. Do not treat fresh installs as upgrades.
    file = c.CLAIMS/'evidence.json'
    require(c.md(file)=='833de764b09ffbde2a42058673214e8108169fa3bf59bef4adc24596a34f00e5',file)
    old = read(file)
    checks = c.CLAIMS/'target/batch-w2554njy/checks'
    report = checks/'report.json'
    require(c.md(report)==old['report'] and read(report)['status']=='checks-passed',report)
    [keep] = [row for row in read(report)['checks'] if row['name']=='keep']
    require(keep['status']=='app-command-passed','registered upgrade rehearsal')
    results = checks/'keep/claims.json'
    require(c.md(results)==old['installed']['keep']['sha256'],results)
    data = read(results)
    require(data['mode']=='keep' and data['source']==C14['pool'] and data['candidate']==C15 and
            data['restoredRegistry'] is True and data['rejectedDowngrade'] is False,results)
    expect_equal(data['paid'],dict(gross='7',fee='3',net='4',block='6'),results)
    return dict(report=old['report'],claims=c.md(results),recordedPayment=data['paid'])


def expected():
    # Keep every named field except the image digests and size-derived chunk count.
    fixture = dict(pool=C15,registry=V7,ledger=LEDGER)
    catalog = read(c.IMAGE['catalog'])['wasmSha256']
    trader = read(c.T/'trader/evidence.json')
    creator = read(c.T/'creator/evidence.json')['observed']
    controls = read(c.CLAIMS/'regressions/run-pemqdq8d/summary.json')
    expect_equal(fixture,controls['peers'],'peer fixtures')
    subset = lambda name:{k:v for k,v in controls['cases'][name].items() if k not in ('installed','scenario')}
    peers = dict(fixture,localFixtures=False)
    cases = dict(
        delivery={'FEE_RECEIVER_PEERS':peers,
                  'DELIVERY15':dict(catalog=catalog,mirror=C15,paused=[0,1,0],confirmed=[1,0,1],
                                     gross=11,net=9,effective=20000,catalogSaved=1,acknowledged=6)},
        market={'FEE_RECEIVER_PEERS':peers},
        trader={'TRADER15':dict(trader['outcome'],pool=C15,registry=V7),'OWNER15':trader['owner']},
        manager={'MANAGER_CONTROLS':subset('manager')},
        mixed={'OWNER_ACTIVITY_MIXED':subset('mixed'),'OWNER_ACTIVITY_PEERS':fixture},
        overlap={'PROMPT15':dict(creator['overlap'],poolHash=C15)},
        identity={'RETURN15':creator['identity']},
        returns={},consent={},creator={},
    )
    for k,data in read(c.T/'trader/threshold.json')['outcomes'].items():
        cases[k] = {'THRESHOLD15':dict(data,pool=C15,registry=V7)}
    for k,label in [('handoff','handoff'),('funding','LP recovery'),
                    ('positions','positions'),('replacement','creation continuity')]:
        cases[k] = {f'Wallet {label} verified':dict(C14[k],poolWasm=C15)}
    size = (c.IMAGE['pool'].parent/'rangeswap.wasm').stat().st_size
    for name,evidence in V6['tests'].items():
        observations = c.parse(c.fmt(evidence['observed']).replace(V6['registry'],V7).replace(V6['pool'],C15))
        observations['PROVISIONED'].update(bytes=size,chunks=(size+524287)//524288)
        cases[name] = observations
    require(set(cases)==set(c.CASES), 'missing case')
    return cases


def lines():
    returns = read(c.T/'returns/evidence.json')
    saved = [f'Verified both return blocks {token} {i}n {j}n net each {net}n'
             for _,token,i,j,net in returns['transfers']]
    saved += [f"Verified V7 same-pair replacement with both generations funded {returns['retired']} {returns['replacement']}"]
    timer = 'Protocol principal, LP fee split and timed withdrawal verified 11n 9n'
    texts = dict(
        market=[timer,'Verified catalog image '+read(c.IMAGE['catalog'])['wasmSha256'],
                'Registry-created empty pool, LP-funded market and timed receiver audit verified. '+V7],
        delivery=[timer],
        handoff=['Verified 38 external inputs including the unseeded pool and registry.',
                 'Candidate15 and registry V7 validated all 12 approved submissions across six methods, both ICRC-21 displays and exact Wire bytes.'],
        consent=['ICRC-10, both ICRC-21 displays and all six creator methods verified. Activation used the exact signed Q96 price. No preview changed funds, approvals or tickets.'],
        creator=['Verified stale 8/6 refusal, post-insert guard, return and reconciled exit offline, then 8/8 at 0.25 through V7 activation.'],
        returns=saved,
        manager=['Caller-scoped history, refundable rights during an uncertain payout, withdrawal, realized surplus, recovery and refusal verified.',
                 'Authenticated Rechain observations of pool role, order and mode changes. Later mode retained. '+C15,
                 'Admin and validator separation, stale versions, controller drift, two-pool roles, orders, modes and retirement verified.'],
    )
    for key in ('receipts','history','owner'):
        texts[key] = ['Verified February archive '+V6['ledgerHashes'][1]['archiveHash']]
    return texts


def validate(name,report,log,folder,wanted,texts):
    c.check_report(name,report,PINS)
    content = log.splitlines()
    require(content[-1]==f"Local fresh-install test passed. Report: {folder/'report.json'}",name)
    observations = {}
    for field in wanted[name]:
        rows = [s[len(field)+1:] for s in content if s.startswith(field+' ')]
        require(len(rows)==1,(name,field))
        observations[field]=c.parse(rows[0])
    expect_equal(observations,wanted[name],name)
    wording = texts.get(name,[])
    for line in wording:
        require(content.count(line)==1,(name,line))
    wallet = 'Wallet, approvals, independent receipts, staging and original-price return verified. '+LEDGER
    require(content.count(wallet)==1,(name,'fixture'))
    spawning = [row for row in content if re.match(
        r'^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{9} UTC: \[Canister [a-z0-9-]+\] \[spawn\] ',row)]
    require(len(spawning)==dict(official=3,receipts=6,history=6,owner=6).get(name,0),(name,'archives'))
    require(len(content)==len(wanted[name])+len(wording)+2+len(spawning),(name,'message count'))
    transcript = re.sub(r'(?m)^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{9} UTC: (?=\[Canister [a-z0-9-]+\] \[spawn\] )',
                        '',log.replace(str(folder/'report.json'),'<report>'))
    return dict(observed=observations,checkedMessages=wording,transcript=c.digest(transcript.encode()),
                installed=report['installedWasmSha256'],
                scenario=report['scenario']['sha256'],ticks=report['ticks']['submitted'])


def run_folder(out,wanted,texts):
    require(out.parent==HERE and out.name.startswith('run-') and out.resolve()==out,out)
    require({x.name for x in out.iterdir()}=={'adapters',*c.CASES},out)
    adapters = out/'adapters'
    entries = {str(f.relative_to(adapters)):c.md(f) for f in adapters.rglob('*') if f.is_file()}
    expect_equal(entries,PINS['adapters'],out)
    records,files = {},{}
    for name in c.CASES:
        folder = out/name
        report,log = folder/'report.json',folder/'cli.log'
        require({f.name for f in folder.iterdir()}=={'report.json','cli.log'}, name)
        require(report.resolve()==report and log.resolve()==log, name)
        records[name]=validate(name,read(report),log.read_text(),folder,wanted,texts)
        files[name]=dict(report=c.md(report),log=c.md(log))
    return records,files


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('paths',nargs='*')
    args = parser.parse_args()
    require(c.inputs()==PINS,'input pins')
    wanted, texts = expected(), lines()
    evidence = dict(scope='Local fresh PocketIC replays. Historical method inventory and KEEP evidence are separate.',
                    **upstream(), earlierUpgrade=upgrade(), inputs=c.md(HERE/'pins.json'),
                    images={k:dict(manifest=c.md(p),wasm=read(p)['wasmSha256']) for k,p in c.IMAGE.items()})
    batches = {}
    first = None
    for path in args.paths or ['run-5w_ubhss','run-fhlbkfcj']:
        require(path not in batches and Path(path).name == path, path)
        records,batches[path] = run_folder(HERE/path,wanted,texts)
        if first is None:
            first = records
        else:
            expect_equal(first,records,'repeated observations')
    evidence.update(results=first,batches=batches)
    print(c.fmt(evidence),end='')

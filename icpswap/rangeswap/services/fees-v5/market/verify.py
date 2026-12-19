"""Verify the V5 receiver's PocketIC reports against pinned C14 business outcomes."""
from hashlib import sha256
import json
from pathlib import Path
import runpy
import sys


HERE = Path(__file__).resolve().parent
SERVICE = HERE.parent
APP = HERE.parents[2]
OLD = APP / 'services/journeys14'
RECORDS = HERE / 'records'
CANDIDATE = SERVICE / 'target/exact/build/fees.manifest.json'
MANIFEST = '0ab904946c9eebd5572338aa977e5936b0e19d6a4061b40cfda9a1b708acec45'
WASM = 'c82cf9022495bfb5d4c91c1ed8046f11a5442331020695ae845e65a2f970db5f'
WAIT = '067c162a8c569d3500d0935dd0f1c9d3d4a05c35544a62173991443934068540'
CAPTURE = 'f0996bad29a7743a657c1423317b6db5b33bb53b16c8ce9bf3a74b0148b4ce15'


def need(condition, why):
    if not condition:
        raise ValueError(why)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def trusted(name, expected):
    path = OLD / name / 'verify.py'
    need(digest(path) == expected, path)
    return runpy.run_path(str(path))


# Preserve the original outcome checks, including negative assertions on
# aborted registry reads, without editing those frozen scenarios or receipts.
FEES = trusted('fees','071f00c512a36954e4958c935c5d84dd359c7b3486bafcb2096a716c6803b89e')
MARKET = trusted('market','b6399a52e6d642bb6b412eb4a13b4e50e5f318e78e292cc814a83891a0968b39')
pin, markers = FEES['pin'], FEES['markers']
PINS = {**FEES['PINS'], 'catalog':MARKET['ARTIFACTS']['catalog'],
        'feesV5':(str(CANDIDATE.relative_to(APP)),MANIFEST,WASM)}
FRESH = [*FEES['FRESH'], 'market_repeat','wake','wake-cancel']
UPGRADE = {'large':3,'ring':3,'upgrade_payment':3,'payment_v4':4,'wait128':4,'wake-keep':4,'wake-manual':5,'retained':5,'reject':5}
CASES = FRESH + list(UPGRADE)
MIRROR = {'market_repeat':'market','payment_v4':'upgrade_payment'}


def image(version):
    return APP / PINS[f'feesV{version}'][0]


def scenario(case):
    if case in ('wait128','fresh128'):
        return HERE / (case+'.mjs')
    if case in ('wake','wake-keep','wake-cancel','wake-manual'):
        return SERVICE/'test'/(case+'.mjs')
    prior = FEES['scenario'](MIRROR.get(case,case))
    # Three C14 adapters use the original generated-client helpers.
    return prior if prior.parent == OLD/'fees' else SERVICE/'test'/prior.name


def inputs():
    old = FEES['verify'](FEES['RECORDS'], FEES['inputs']())
    MARKET['inputs']()
    reference = MARKET['verify'](MARKET['RECORDS'])
    need(digest(CANDIDATE) == MANIFEST, 'V5 manifest')
    m = read(CANDIDATE)
    need(m['wasmSha256'] == WASM == digest(CANDIDATE.with_name('fees.wasm')), 'V5 image')
    need(m['sourceUnchangedDuringBuild'] is True and not m['features'], 'unchanged receiver sources')
    for row in m['outputs']:
        path = Path(row['path'])
        need(path.parent == CANDIDATE.parent and pin(path) == row, path)
    for name in ['fees.wire.json','fees.wire.runtime.mjs','fees.wire.codec.mjs','fees.wire.ts']:
        need(digest(CANDIDATE.with_name(name)) == digest(image(4).with_name(name)), name)
    sources = {f['path']:f for f in m['sources']}
    original_tests = APP/'services/fees/test'
    source_names = {Path(p).name for p in sources if Path(p).parent == original_tests}
    current = {p.name for p in (SERVICE/'test').glob('*') if p.suffix in {'.mjs','.json'}}
    need(current == source_names, 'test input inventory')
    for p in sorted((SERVICE/'test'/name for name in current)):
        row = sources[str(APP/'services/fees/test'/p.name)]
        need(pin(p) == dict(row, path=str(p)), p)
        if p.name.startswith('wake'):
            continue
        original = (FEES['SUITE']/p.name).read_text()
        if p.name in {'large.mjs','reject.mjs'}:
            original = original.replace('fees-v4','fees-v5').replace('V4','V5')
        need(p.read_text() == original, p)
    fresh = FEES['scenario']('fresh128').read_text().replace('Fresh V4','Fresh V5')
    fresh = fresh.replace(PINS['feesV4'][2], WASM).replace("from './large.mjs'", "from '../../journeys14/fees/large.mjs'")
    need(scenario('fresh128').read_bytes() == fresh.encode(), 'fresh128')
    need(digest(scenario('wait128')) == WAIT, 'wait128')
    return old,reference


def report(directory,case):
    d = read(directory/(case+'.json'))
    need(d['status'] == 'PASS' and d['scenario'] == pin(scenario(case)), case)
    need(d['pocketIc']['sha256'] == FEES['PIC'] and d['ticks']['submitted']>0, case)
    t=d['ticks']
    need(0 <= t['completed']==t['asynchronous']<=t['submitted'], 'pending PocketIC tick')
    if case in FRESH:
        need(d['assertionsPassed'] is True and d['artifact'] == pin(CANDIDATE), case)
        need(d['installedWasmSha256'] == WASM, case)
        return
    before, after = UPGRADE[case], 3 if case == 'reject' else 5
    stage, = d['stages']
    need(d['baseline'] == pin(image(before)) and stage['candidate'] == pin(image(after)), case)
    need(stage['verified'] is True and stage['step']==1, case)
    pre = stage['preflight']
    need(pre['status']=='compiler-policy-match', case)
    for key,v in [('baseline',before),('candidate',after)]:
        need(pre[key]['manifest'] == str(image(v)), case)
        need(pre[key]['wasm_sha256'] == PINS[f'feesV{v}'][2], case)
        need(pre[key]['compiler'] == pre['baseline']['compiler'], case)
    if case == 'reject':
        need('root catalog rejected' in stage['rejection'] and 'Certified: true' in stage['rejection']
             and stage['stableUnchanged'] is True, case)
    else:
        need('rejection' not in stage, case)
    if case == 'wait128':
        need(stage['check'] == 'V5 honored the V4 conversion deadline with 128 routes and 257 retained commands. Both clients read 385 commands after retirement.', case)
    elif case == 'wake-manual':
        need(stage['check'] == 'Unresolved manual payment slept across KEEP. Only its exact block resumed the schedule.', case)
    elif case == 'wake-keep':
        need(stage['check'] == 'The restored timer booked the pre-upgrade withdrawal once. Both clients read the ledger block and the completed cycle.', case)
    else:
        prior = read(FEES['RECORDS']/(MIRROR.get(case,case)+'.json'))
        check = prior['stages'][0]['check']
        if case == 'reject':
            check = check.replace('paused V4 command','paused V5 command')
        need(check == stage['check'], case)


def transcript(directory,case):
    lines = (directory/(case+'.log')).read_text().splitlines()
    kind = 'fresh-install test' if case in FRESH else 'KEEP rehearsal'
    end = lines.pop()
    need(end.startswith('Local '+kind+' passed. Report: ') and end.endswith('/'+case+'.json'), case)
    if case not in {'operator','reject'}:
        need(markers(lines,'FEE_RECEIVER_PEERS') == [FEES['PEERS']], case)
    if case == 'wait128':
        return lines
    if case in ('wake','wake-keep','wake-cancel','wake-manual'):
        need(len(lines)==3 and lines[0].endswith(FEES['LEDGER']),case)
        if case == 'wake':
            row,=markers(lines,'J19_WAKE')
            first=int(row.pop('firstDelayNs'))
            daily=int(row.pop('dailyDelayNs'))
            need(60_000_000_000<=first<61_000_000_000 and 86_400_000_000_000<=daily<86_401_000_000_000, case)
            need(row==dict(claims=4,swapDelaySeconds=127,missedSeconds=610,disabledDays=4,manualId=5),case)
        elif case == 'wake-cancel':
            need(markers(lines,'J19_CANCEL') == [dict(delaySeconds=172800,checks=2,claims=2)],case)
        elif case == 'wake-manual':
            row,=markers(lines,'J19_MANUAL')
            first,quiet,kept=(row.pop(k) for k in ('first','quiet','kept'))
            need(0 <= 2*quiet < first and 0 <= 2*kept < first and row==dict(net=30,block='7'),case)
        else:
            need(markers(lines,'J19_WAKE_KEEP') ==
                 [dict(poolRequest='1',gross='11',net='9',payoutBlock='10',completed=2)],case)
        return lines
    if case in {'market','market_repeat'}:
        path = MARKET['RECORDS']/('first.log' if case=='market' else 'repeat.log')
    else:
        path = FEES['RECORDS']/(MIRROR.get(case,case)+'.log')
    expected = path.read_text().splitlines()[:-1]
    if case == 'large':
        expected = [line.replace(PINS['feesV4'][2],WASM) for line in expected]
    norm = FEES['normalize']
    need(list(norm(lines))==list(norm(expected)), f'changed business result in {case}')
    return lines


def wait128(lines):
    expected = dict(routes=128,retained=257,delay=1800,firstAutomatic=258,secondAutomatic=259,
                    paidBefore=96,commands=385,retired=[0,127],wallet=192)
    need(markers(lines,'J19_WAIT_KEEP') == [expected], 'restored deadline and command progress')
    need(markers(lines,'J19_EXIT') == [dict(route=127,listed=126,used=128,paid=96,wallet=192,commands=385)],
         'historical exit after restored deadline')
    for count,s in zip([128,128,126], markers(lines,'J19_SYNC'), strict=True):
        need(int(s.pop('receiverBefore')) - int(s.pop('receiverAfter')) == int(s.pop('receiverDelta')) > 0,
             'restored sync cost')
        need(s == dict(limit=128,used=128,listed=count,tokens=min(128,count+1),
                       pages=[32]*(count//32)+[count%32]), 'restored sync')
    labels = [line.partition(' ')[0] for line in lines]
    expected_labels = ['Wallet,','FEE_RECEIVER_PEERS'] + ['J19_SYNC']*3 + ['J19_EXIT','J19_WAIT_KEEP']
    need(labels == expected_labels and lines[0].endswith(FEES['LEDGER']), 'deadline scenario inventory')
    return expected


def verify(directory, controls):
    old,reference = controls
    names = {f'{c}.{ext}' for c in CASES for ext in ['json','log']}
    need({p.name for p in directory.iterdir() if p.suffix in {'.json','.log'}} == names, 'inventory')
    fingerprint = FEES['bundle'](directory,CASES)
    if directory == RECORDS:
        need(fingerprint == CAPTURE, 'archived receipt digest')
    logs={}
    for c in CASES:
        report(directory,c)
        logs[c]=transcript(directory,c)
    summary = FEES['capacity'](logs['large'],True)
    need(summary == FEES['capacity'](logs['fresh128'],False) == old['capacityFreshAndKeep'], 'capacity')
    need(logs['market']==logs['market_repeat'] and logs['settlement']==logs['repeat'], 'repeat')
    need(markers(logs['trace'],'J19_METHODS') == [old['decodedMethods']], 'method list')
    settlement,=markers(logs['settlement'],'J19_SETTLEMENT')
    return dict(status='PASS',scope='Local PocketIC J19 with C14, registry V5 and catalog V2',
                cases=dict(total=len(CASES),fresh=FRESH,keepFromV3=['large','ring','upgrade_payment'],
                           keepFromV4=['wait128','payment_v4','wake-keep'],keepFromV5=['retained','wake-manual'],expectedRejection='reject',
                           withoutPoolOrRegistry=['operator','reject'],catalogV2=['market','market_repeat']),
                inputs={k:dict(file=p,manifest=m,wasm=w) for k,(p,m,w) in PINS.items()},
                cli=FEES['CLI'],fixtureLedger=FEES['LEDGER'],pocketIc=FEES['PIC'],
                decodedMethods=old['decodedMethods'],settlementTwice=settlement,
                marketTwice=dict(protocolGross=reference['protocolGross'],receiverNet=reference['receiverNet']),
                wake=markers(logs['wake'],'J19_WAKE')[0],wakeV4=markers(logs['wake-keep'],'J19_WAKE_KEEP')[0],
                cancel=markers(logs['wake-cancel'],'J19_CANCEL')[0],manual=markers(logs['wake-manual'],'J19_MANUAL')[0],
                fullTableV4=wait128(logs['wait128']),capacityFreshAndV3=summary,
                evidence=dict(sha256=fingerprint,oldFees=old['evidence']['sha256'],oldMarket=reference['records'],
                              newScenarios={c:digest(scenario(c)) for c in ['fresh128','wait128']}))


if __name__ == '__main__':
    controls = inputs()
    if sys.argv[1:] == ['--inputs']:
        print('Pinned local inputs and controls verified.')
    elif len(sys.argv)==1 or (len(sys.argv)==3 and sys.argv[1]=='--run'):
        target=RECORDS if len(sys.argv)==1 else Path(sys.argv[2]).resolve()
        print(json.dumps(verify(target,controls),indent=2,sort_keys=True))
    else:
        sys.exit('usage: verify.py [--inputs | --run directory]')

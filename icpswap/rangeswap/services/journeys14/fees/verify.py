"""Offline local J19 transcript check. Reads only, never installs or executes artifacts."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import tomllib

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
V4 = APP / 'services/fees-v4'
SUITE = V4 / 'test'
PREVIOUS = V4 / 'target/checked'
RECORDS = HERE / 'records'
TOML = V4 / 'proof/verification.toml'
PINS = {
    # Exact retained build manifest, SHA-256 of manifest, SHA-256 of installed module.
    'pool': ('target/candidate14/rangeswap.manifest.json',
             '98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a',
             'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369'),
    'registry': ('target/reg14-strict/final/build/registry.manifest.json',
                 '4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1',
                 'be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf'),
    'feesV4': ('services/fees-v4/target/exact/build/fees.manifest.json',
               'be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d',
               'dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89'),
    'feesV3': ('services/fees-v3/target/exact/build/fees.manifest.json',
               'c517354fd04a3d4c0f063b0307700e19cfcee451e052bde1fa95017b49f04dd7',
               '41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7'),
    'catalog': ('target/index/catalog-growth-v1/build/catalog.manifest.json',
                '841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62',
                'ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2'),
}
LEDGER = 'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b'
PIC = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
CLI = 'aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727'
PLAN = '4d5b71520916c67ba5ac960fa2ee1a86fab9b0dcf7d4b22eeb12b181c314c9f2'
PRIOR_BUNDLE = '916261e0dd52a7f7a6571236db8ccd70d512f20db0ca53eb47a4d86932d10e70'
CAPTURE = '56f227dccc95aa034849864d42800529791993cbe90ed7b49008542f6d83bf22'
REPLACE = {
    'b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711': PINS['pool'][2],
    'c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4': PINS['registry'][2],
}
FRESH = 'settlement registry market operations trace rehearse protocol operator overflow capacity repeat race fresh128'.split()
KEEP = ['large','ring','upgrade_payment','retained','reject']
CASES = FRESH + KEEP
ADAPTED = {'large','ring','race'}
ALIASES = dict(rehearse='installed',registry='discovery',operator='operator_reads',race='scan_race',
               large='upgrade_large',ring='upgrade_ring',reject='upgrade_reject',repeat='settlement')
PEERS = dict(pool=PINS['pool'][2],registry=PINS['registry'][2],ledger=LEDGER,localFixtures=False)


def need(condition, why):
    if not condition:
        raise ValueError(why)


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def pin(path):
    return dict(path=str(path),bytes=path.stat().st_size,sha256=digest(path))


def bundle(directory, names):
    # Bind both names and contents, including cycle samples and the CLI output path.
    rows = (f'{name}.{ext} {digest(directory / (name+"."+ext))}\n'
            for name in sorted(names) for ext in ['json','log'])
    return sha256(''.join(rows).encode()).hexdigest()


def scenario(case):
    name = {'repeat':'settlement','retained':'keep','upgrade_payment':'keep'}.get(case,case)
    return (HERE if name in ADAPTED or name == 'fresh128' else SUITE) / (name + '.mjs')


def retarget(s):
    for old,new in REPLACE.items():
        s = s.replace(old,new)
    return s


def inputs():
    need(digest(APP/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm') == LEDGER, 'ledger')
    for name,(relative,checksum,wasm) in PINS.items():
        path = APP / relative
        need(digest(path) == checksum, name)
        m = read(path)
        need(m['sourceUnchangedDuringBuild'] is True and not m['features'] and m['wasmSha256'] == wasm, name)
        for f in m['outputs']:
            p = Path(f['path'])
            need(p.parent == path.parent and pin(p) == f, p)
        need(digest(path.parent / (m['package'] + '.wasm')) == wasm, name)
    wire = read((APP/PINS['pool'][0]).with_name('rangeswap.wire.json'))
    need('configure' not in {m['name'] for m in wire['methods']}, 'local seeded pool')

    # V4 was built at services/fees. Compare the retained V4 suite, never the older service at that path.
    sources = {f['path']:f for f in read(APP/PINS['feesV4'][0])['sources']}
    for directory,names in [('services/fees/test',[p.name for p in SUITE.glob('*.mjs')]),
                            ('services/registry/test',['wallet.mjs','rehearse.mjs']),
                            ('test',['chunked.mjs']), ('peers/ledger',['idl.mjs'])]:
        if directory != 'peers/ledger':
            names += ['package-lock.json','package.json']
        for filename in names:
            original = APP / directory / filename
            p = SUITE / filename if directory == 'services/fees/test' else original
            need(pin(p) == dict(sources[str(original)],path=str(p)), filename)
    for name in ADAPTED:
        original = (SUITE / (name + '.mjs')).read_bytes().decode()
        helper = 'capacity-keep' if name == 'race' else 'registry'
        expected = retarget(original).replace(f"from './{helper}.mjs'", f"from '../../fees-v4/test/{helper}.mjs'")
        if name == 'large':
            expected += '\nexport {market,sync,deposit,sweep,retiredExit};\n'
        need(scenario(name).read_bytes() == expected.encode(), f'unapproved edits to {name}')
    need(digest(scenario('fresh128')) == 'cf44ebade27d8103a3c66a9b858cabdfb4b3c3e95d1a8f433404546f905b9249', 'fresh128')
    need(digest(TOML) == PLAN, 'plan')
    plan = {row['name']:row['command'] for row in tomllib.loads(TOML.read_text())['check']
            if '--scenario' in row['command']}
    need(len(plan) == 16 and set(plan) == {ALIASES.get(c,c) for c in CASES if c != 'fresh128'}, 'scenarios')
    need(bundle(PREVIOUS,plan) == PRIOR_BUNDLE, 'prior receipts')
    for c in CASES:
        if c != 'fresh128':
            cmd = plan[ALIASES.get(c,c)]
            need(cmd[cmd.index('--scenario')+1] == 'test/' + scenario(c).name, c)
            need(cmd[1] == ('upgrade' if c in KEEP else 'test'), c)
    return sorted(plan)


def receipt(directory, case):
    doc = read(directory / (case + '.json'))
    need(doc['status'] == 'PASS' and doc['scenario'] == pin(scenario(case)), case)
    need(doc['pocketIc']['sha256'] == PIC and doc['ticks']['submitted'] > 0, case)
    target = 'feesV3' if case == 'reject' else 'feesV4'
    if case in FRESH:
        need(doc['assertionsPassed'] is True and doc['artifact'] == pin(APP / PINS[target][0]), case)
        need(doc['installedWasmSha256'] == PINS[target][2], case)
    else:
        source = 'feesV4' if case in {'reject','retained'} else 'feesV3'
        stage, = doc['stages']
        need(doc['baseline'] == pin(APP/PINS[source][0]) and stage['candidate'] == pin(APP/PINS[target][0]), case)
        need(stage['verified'] is True and stage['step'] == 1, case)
        pre = stage['preflight']
        need(pre['status'] == 'compiler-policy-match', case)
        for key,image in [('baseline',source),('candidate',target)]:
            need(pre[key]['wasm_sha256'] == PINS[image][2] and pre[key]['manifest'] == str(APP/PINS[image][0]), case)
        if case == 'reject':
            need('root catalog rejected' in stage['rejection'] and 'Certified: true' in stage['rejection']
                 and stage['stableUnchanged'] is True, case)
        else:
            need('rejection' not in stage, case)
        prior, = read(PREVIOUS / (ALIASES.get(case,case)+'.json'))['stages']
        need(prior['check'] == stage['check'], case)


def markers(lines, key):
    return [json.loads(line.split(' ',1)[1]) for line in lines if line.startswith(key+' ')]


def normalize(lines):
    # Only the two changed peers and cycle counters can differ in the business transcript.
    skip = {'J19_SYNC':{'receiverBefore','receiverAfter','receiverDelta'},'J19_KEEP':{'before','after','receiverDelta'},
            'J19_V3':{'receiverCycles'},'J19_LARGE':{'receiverCycles'},
            'J19_WORK':{p+s for p in ('claimReceiver','conversionReceiver') for s in ('Before','After','Delta')}}
    for line in lines:
        tag = line.partition(' ')[0]
        if tag in skip:
            row, = markers([line],tag)
            for k in skip[tag]:
                need(int(row.pop(k)) > 0, tag)
            yield tag,row
        else:
            yield line


def transcript(directory,case):
    lines = (directory / (case + '.log')).read_text().splitlines()
    kind = 'KEEP rehearsal' if case in KEEP else 'fresh-install test'
    last = lines.pop()
    need(last.startswith('Local '+kind+' passed. Report: ') and last.endswith('/'+case+'.json'), case)
    if case not in {'operator','reject'}:
        need(markers(lines,'FEE_RECEIVER_PEERS') == [PEERS], case)
    if case == 'fresh128':
        need(not any(old in line for old in REPLACE for line in lines), 'stale peer')
    if case != 'fresh128':
        old = (PREVIOUS/(ALIASES.get(case,case)+'.log')).read_text().splitlines()[:-1]
        need(list(normalize(lines)) == list(normalize(map(retarget,old))), f'transcript differs for {case}')
    return lines


def capacity(lines, upgraded):
    pages = markers(lines,'J19_SYNC')
    for i, (n,row) in enumerate(zip([32,33,64,65,96,97,127,128,126],pages,strict=True)):
        used = n if i < 8 else 128
        limit = 32 if upgraded and i == 0 else 128
        need([row[k] for k in ('limit','used','listed','tokens','pages')] ==
             [limit,used,n,min(n+1,128),[32]*(n//32)+[n%32]], 'capacity or page mismatch')
        need(int(row['receiverBefore']) - int(row['receiverAfter']) == int(row['receiverDelta']) > 0, 'page cost')
    need(markers(lines,'J19_CURSOR') == [dict(examined=i,legacy=255) for i in [255,256]], 'cursor')
    work, = markers(lines,'J19_WORK')
    for p in ['claimReceiver','conversionReceiver']:
        need(int(work.pop(p+'Before')) - int(work.pop(p+'After')) == int(work.pop(p+'Delta')) > 0, p)
    need(work == dict(claims=256,emptyClaims=255,paid=96,emptyConversions=126), 'sweep')
    exit_row, = markers(lines,'J19_EXIT')
    need(exit_row == dict(route=127,listed=126,used=128,paid=96,wallet=192,commands=385), 'retired claim')
    row, = markers(lines,'J19_LARGE' if upgraded else 'J19_FRESH')
    if upgraded:
        need(int(row.pop('receiverCycles')) > 0, 'cycles')
        before, = markers(lines,'J19_V3')
        keep, = markers(lines,'J19_KEEP')
        need(keep['before'] == before.pop('receiverCycles') and
             int(keep['before']) - int(keep['after']) == int(keep['receiverDelta']) > 0, 'upgrade readings')
        need(before == dict(saved=32,refused=33,code=7,stagedCredit=98,paused=True), 'V3 state')
    need(row == dict(routes=128,tokens=128,claims=256,conversions=126,commands=385,retired=[0,127],wallet=192), 'full run')
    return dict(pagesAt128=pages[-2]['pages'],tokens=128,cursor=256,sweep=work,retired=[0,127],exit=exit_row)


def verify(directory, plan):
    expected = {f'{name}.{ext}' for name in CASES for ext in ['json','log']}
    need({p.name for p in directory.iterdir() if p.suffix in {'.json','.log'}} == expected, 'receipt inventory')
    fingerprint = bundle(directory,CASES)
    if directory == RECORDS:
        need(fingerprint == CAPTURE, 'archived receipt digest')
    logs = {}
    for case in CASES:
        receipt(directory,case)
        logs[case] = transcript(directory,case)
    summary = capacity(logs['large'],True)
    need(capacity(logs['fresh128'],False) == summary, 'fresh vs KEEP')
    settlement, = markers(logs['settlement'],'J19_SETTLEMENT')
    need(logs['settlement'] == logs['repeat'], 'repeat settlement')
    need(settlement == dict(treasuryGross='3',treasuryNet='1',protocolGross='1199',protocolNet='1197',input='1198',
                            deposit='1192',staged='2',minimum='1123',output='1183',governanceNet='1177',refunded='3',
                            backedWallets='21'), 'settlement')
    methods, = markers(logs['trace'],'J19_METHODS')
    wire = read((APP/PINS['feesV4'][0]).with_name('fees.wire.json'))
    need(methods == sorted(m['name'] for m in wire['methods']) and len(set(methods)) == 28, 'decoded methods')
    conflicts = markers(logs['race'],'J19_SCAN_CONFLICT')
    need([(r['update'],r['retained'],r['code'],r['ready']) for r in conflicts] ==
         [('approve_hash',31,10,False),('retire',33,10,False)], 'revision conflicts')
    retry, = markers(logs['race'],'J19_SCAN_RETRY')
    need(retry == dict(paid=33,used=33,listed=32,earned='99'), 'revision retry')
    return {
        'scope':'J19 local PocketIC only', 'status':'PASS',
        'artifacts':{name:dict(file=p,manifest=checksum,wasm=wasm) for name,(p,checksum,wasm) in PINS.items()},
        'fixtureLedger':LEDGER, 'pocketIc':PIC, 'cli':CLI,
        'checks':dict(total=len(CASES),fresh=FRESH,keep=KEEP[:-1],expectedRejection=KEEP[-1],
                      withoutPoolOrRegistry=['operator','reject']),
        'evidence':dict(sha256=fingerprint,plan=PLAN,previousSha256=PRIOR_BUNDLE,previousMatched=plan,
                        adapted={c:digest(scenario(c)) for c in sorted(ADAPTED | {'fresh128'})}),
        'decodedMethods':methods,'settlementTwice':settlement,
        'capacityFreshAndKeep':summary, 'scan':dict(conflicts=conflicts,retry=retry),
        'ring':dict(before=markers(logs['ring'],'J19_RING_BASELINE')[0],after=markers(logs['ring'],'J19_RING_KEEP')[-1])
    }


if __name__ == '__main__':
    plan = inputs()
    if sys.argv[1:] == ['--inputs']:
        print('Pinned local inputs and scenario equivalence verified.')
    elif len(sys.argv) == 1 or (len(sys.argv) == 3 and sys.argv[1] == '--run'):
        target = RECORDS if len(sys.argv) == 1 else Path(sys.argv[2]).resolve()
        print(json.dumps(verify(target,plan),indent=2,sort_keys=True))
    else:
        sys.exit('usage: verify.py [--inputs | --run directory]')

"""Local IC installation, certified Rechain authentication and offline native comparison."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
POOL = HERE.parents[1]
OUT = HERE / 'target'
PINS = json.loads((HERE / 'pins.json').read_text())
IMAGES = PINS['images']
MANIFESTS = {k: POOL/'target'/v['name']/'rangeswap.manifest.json' for k,v in IMAGES.items()}
EXPECTED = {
    'fresh': dict(records=99, cutoff=0, statuses=29, pages=24, receipts=22, recovered=0, lp=0),
    'keep': dict(records=109, cutoff=104, statuses=31, pages=26, receipts=23, recovered=30, lp=14),
}
NATIVE = ('Matched {kind} {records} records, {cutoff} cutoff, {statuses} statuses, {pages} private '
          'pages, {receipts} receipts, 14 LP commits, {recovered} recovered markets, {lp} recovered LP commits')
SCOPE = ('keep {records} certified records, {cutoff} cutoff, {statuses} settled transactions, '
         '{pages} private pages matched across query and replicated reads.')
# Negative exchanges use copies in a separate private folder. Frame numbers
# from the tail select orders and replies independently of block/DTO size.
FAULTS = {
    'old-digest': (2, 'wrong cutoff digest'),
    'tip': (1, 'wrong final digest'),
    'old-status': (6+EXPECTED['keep']['records']+1, 'owner status differs at slot 0'),
    'order': (-27, 'wrong settlement order'),
    'first-page': (-26, 'private Wire reply differs at page 0'),
    'post-ack-pending': (-1, 'private Wire reply differs at page 12'),
}


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def verify_bundle(kind):
    manifest = MANIFESTS[kind]
    pin = IMAGES[kind]
    require(digest(manifest) == pin['manifest'], 'unexpected '+kind+' manifest')
    outputs = json.loads(manifest.read_text())['outputs']
    actual = {}
    for item in outputs:
        path = Path(item['path'])
        require(path.parent == manifest.parent and digest(path) == item['sha256'],
                'different build output '+path.name)
        actual[path.name] = item['sha256']
    require(actual.get('rangeswap.wasm') == pin['wasm'], 'different '+kind+' image')
    require('rangeswap.source-before.json' in actual, 'missing project receipt')
    recorded = json.loads(manifest.with_name('rangeswap.source-before.json').read_text())
    base = next(Path(r['path']).parents[1] for r in recorded if r['path'].endswith('/src/audit.rs'))
    frozen = POOL / 'target' / ('src-'+pin['name'])
    source = {}
    for item in recorded:
        path = Path(item['path'])
        if path.is_relative_to(base):
            name = path.relative_to(base).as_posix()
            require(digest(frozen/name) == item['sha256'], 'different '+kind+' frozen file '+name)
            if name.startswith(('src/', 'design/')) or name in ('Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'build.rs'):
                source[name] = item['sha256']
    return source


def inputs():
    verify_bundle('old')
    files = verify_bundle('fresh')
    require(verify_bundle('keep') == files, 'different financial code across C13 builds')
    for name, value in PINS['helpers'].items():
        require(digest(POOL/name) == value, 'different helper '+name)
        files[name] = value
    for name in ('check.py','attest.py','controls.py','replay.rs','history.mjs','capture.mjs','business.mjs',
                 'fresh.mjs','keep.mjs','pins.json','package.json','package-lock.json'):
        file = HERE/name
        files[str(file.relative_to(POOL))] = digest(file)
    return files


def snapshot(work):
    frozen = POOL/'target'/('src-'+IMAGES['keep']['name'])
    for name, expected in verify_bundle('keep').items():
        dest = work/name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(frozen/name,dest)
        require(digest(dest) == expected, 'different temporary native file '+name)
    audit = work/'src/audit.rs'
    template = audit.read_text().rstrip()
    require(template.endswith('}') and 'fn reduce(' in template and 'fn take<' in template,
            'unexpected auditor test module')
    audit.write_text(template[:-1]+(HERE/'replay.rs').read_text()+'\n}\n')


def check_installed(fresh, keep, pre):
    for kind, report in [('fresh',fresh), ('keep',keep)]:
        require(report['status'] == 'PASS', 'incomplete '+kind)
        require(report['scenario']['sha256'] == digest(HERE/(kind+'.mjs')), 'different '+kind+' scenario')
    require(fresh['pocketIc'] == keep['pocketIc'], 'different PocketIC')
    require(fresh['assertionsPassed'] is True and fresh['artifact']['sha256'] == IMAGES['fresh']['manifest']
            and fresh['installedWasmSha256'] == IMAGES['fresh']['wasm'], 'different fresh installation')
    require(len(keep['stages']) == 1, 'incomplete migration')
    stage = keep['stages'][0]
    require(stage['step'] == 1 and stage['verified'] is True, 'unverified KEEP')
    require(keep['baseline']['sha256'] == IMAGES['old']['manifest'] and
            stage['candidate']['sha256'] == IMAGES['keep']['manifest'], 'different KEEP manifests')
    require(stage['preflight'] == pre and pre['status'] == 'compiler-policy-match', 'preflight mismatch')
    require(pre['baseline']['wasm_sha256'] == IMAGES['old']['wasm'] and
            pre['candidate']['wasm_sha256'] == IMAGES['keep']['wasm'], 'different KEEP images')
    require(stage['check'] == SCOPE.format(**EXPECTED['keep']), 'different migration coverage')


def inventory(kind):
    e = EXPECTED[kind]
    return dict(**e, ownerViews=4*(1+int(kind=='keep')), historyPages=(e['records']+7)//8,
                encryptedObjects=(e['records']+7)//8+3+int(kind=='keep'),
                native=NATIVE.format(kind=kind,**e))


def inspect(work,kind):
    private = work/(kind+'.bin')
    data = inventory(kind)
    require(private.is_file() and stat.S_IMODE(private.stat().st_mode) == 0o600 and
            0 < private.stat().st_size < 8*1024*1024, 'private exchange permissions or size')
    history = list((work/(kind+'-history')).iterdir())
    sink = list((work/(kind+'-sink')).iterdir())
    require(len(sink)==1 and len(history)+len(sink)==data['encryptedObjects'] and
            all(stat.S_IMODE(f.stat().st_mode)==0o600 for f in history+sink), 'encrypted archive inventory')
    return data


def run_local(command, env):
    proc = subprocess.run(['cdk-rsx',*command], env=env, cwd=HERE, capture_output=True, text=True)
    if proc.returncode:
        for location in re.findall(r'/([a-z-]+\.mjs:\d+:\d+)', proc.stderr+proc.stdout)[:5]:
            print('Fixture location',location,flush=True)
        raise RuntimeError('failed '+command[0])
    return proc.stdout


def native(work, env, kind, expected, fault=None):
    cmd = ['cargo','test','--offline','--locked','--lib',
           'book::audit::tests::transaction_history','--','--exact','--nocapture']
    result = subprocess.run(cmd, cwd=work, env=dict(env,AUDIT_CASE=kind), capture_output=True,text=True)
    if fault:
        require(result.returncode != 0 and '1 failed' in result.stdout and expected in result.stderr,
                'missing refusal for '+fault)
        return
    if result.returncode:
        for line in result.stderr.splitlines():
            if 'panicked at src/' in line or ' --> src/' in line:
                print('Native location',line.split('src/')[-1].split(' ')[0][:75],flush=True)
    require(result.returncode == 0 and 'test result: ok. 1 passed' in result.stdout and
            expected in result.stderr, 'native projection failed')
    print(expected,flush=True)


def negative_copies(work, env):
    original = (work/'keep.bin').read_bytes()
    offsets = []
    i = 0
    while i < len(original):
        size = int.from_bytes(original[i:i+4],'little')
        require(0 < size <= 32768, 'malformed fixture')
        offsets.append(i+4)
        i += size+4
    require(i == len(original), 'truncated fixture')
    for name,(frame,error) in FAULTS.items():
        with tempfile.TemporaryDirectory(dir=work) as private:
            data = bytearray(original)
            data[offsets[frame]] ^= 1
            path = Path(private)/'keep.bin'
            path.touch(mode=0o600,exist_ok=False)
            path.write_bytes(data)
            native(work,dict(env,RANGESWAP_AUDIT_DIR=private),'keep',error,name)
            print('Rejected changed',name,flush=True)


def run():
    OUT.mkdir(exist_ok=True)
    start = time.monotonic()
    before = inputs()
    evidence = Path(tempfile.mkdtemp(dir=OUT,prefix='run-'))
    print('Evidence',evidence,flush=True)
    with tempfile.TemporaryDirectory(dir=OUT,prefix='private-') as name:
        work = Path(name)
        snapshot(work)
        env = dict(os.environ, RANGESWAP_AUDIT_DIR=name, CARGO_TARGET_DIR=str(OUT/'native'),
                   RUST_BACKTRACE='0', CARGO_NET_OFFLINE='true',
                   **{'AUDIT_'+k.upper()+'_WASM':v['wasm'] for k,v in IMAGES.items()})
        pair = ['--baseline',MANIFESTS['old'],'--candidate',MANIFESTS['keep']]
        pre = run_local(['upgrade','preflight',*pair],env)
        require(json.loads(pre)['status'] == 'compiler-policy-match','failed preflight')
        (work/'preflight.json').write_text(pre)
        reports = {}
        for kind,command in [('fresh',['test','--artifact',MANIFESTS['fresh']]),
                             ('keep',['upgrade','rehearse',*pair])]:
            file = work/(kind+'.json')
            run_local([*command,'--scenario',HERE/(kind+'.mjs'),'--output',file],env)
            reports[kind] = json.loads(file.read_text())
        check_installed(reports['fresh'],reports['keep'],json.loads(pre))
        cases = {}
        for kind in reports:
            cases[kind] = inspect(work,kind)
            native(work,env,kind,cases[kind]['native'])
        negative_copies(work,env)
        require(inputs()==before,'inputs changed during rehearsal')
        hashes = {}
        for file in ('fresh.json','keep.json','preflight.json'):
            shutil.copyfile(work/file,evidence/file)
            hashes[file] = digest(evidence/file)
    require(not work.exists(),'incomplete cleanup')
    result = dict(status='PASS',seconds=round(time.monotonic()-start,1),inputs=before,
                  cases=cases,exchangeRemoved=True,refused=list(FAULTS),reports=hashes)
    (evidence/'replay.json').write_text(json.dumps(result,indent=2)+'\n')
    print('Completed',evidence,flush=True)


if __name__ == '__main__':
    run()

"""Exact local 9 → 10 → 11 KEEP and certified replay. Never retain the exchange."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import stat
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
POOL = HERE.parents[1]
OUT = HERE / 'target'
OLD = POOL / 'target/candidate9/rangeswap.manifest.json'
MID = POOL / 'target/upgrade910/rangeswap.manifest.json'
NEW = POOL / 'target/upgrade911/rangeswap.manifest.json'
FROZEN = POOL / 'target/src-upgrade911'
EXPECTED = ['7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db',
            'f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524',
            'c9ee2c836275b6f95aed9ce965a04e23f1d11f2fb978e862b7a2c496e1278fb3']

def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def snapshot(work):
    # Select only the prepared image's canonical Rust and workflow files.
    # A simultaneous source edit elsewhere must not change this rehearsal.
    source = NEW.with_name('rangeswap.source-before.json')
    outputs = json.loads(NEW.read_text())['outputs']
    require(any(o['path']==str(source) and o['sha256']==digest(source) for o in outputs),
            'different source receipt')
    originals = json.loads(source.read_text())
    base = next(Path(o['path']).parents[1] for o in originals if o['path'].endswith('/src/audit.rs'))
    for item in originals:
        path=Path(item['path'])
        if not path.is_relative_to(base):
            continue
        rel=path.relative_to(base)
        if rel.parts[0] not in ('src','design') and str(rel) not in (
                'Cargo.toml','Cargo.lock','rust-toolchain.toml','build.rs'):
            continue
        dest=work/rel
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(FROZEN/rel,dest)
        require(digest(dest)==item['sha256'],'different source for '+str(rel))

def run():
    OUT.mkdir(exist_ok=True)
    evidence = Path(tempfile.mkdtemp(dir=OUT, prefix='run-'))
    print('Evidence', evidence, flush=True)
    require([digest(f) for f in [OLD,MID,NEW]] == EXPECTED,'unexpected manifest')
    start = time.monotonic()
    with tempfile.TemporaryDirectory(dir=OUT,prefix='private-') as name:
        work = Path(name)
        snapshot(work)
        env = dict(os.environ, RANGESWAP_CONTINUED_ROWS='32768', RANGESWAP_AUDIT_DIR=name,
                   CARGO_TARGET_DIR=str(OUT / 'native'), RUST_BACKTRACE='0')
        def invoke(cmd, cwd=HERE):
            return subprocess.run(cmd,cwd=cwd,env=env,capture_output=True,text=True)
        for n,(baseline,candidate) in enumerate(((OLD,MID),(MID,NEW))):
            pre = invoke(['cdk-rsx','upgrade','preflight','--baseline',baseline,'--candidate',candidate])
            require(pre.returncode==0 and json.loads(pre.stdout)['status']=='compiler-policy-match','preflight')
            (evidence/f'preflight-{n}.json').write_text(pre.stdout)
        cmd=['cdk-rsx','upgrade','rehearse','--baseline',OLD,'--candidate',MID,'--candidate',NEW,
             '--scenario',HERE/'scenario.mjs','--output',work/'keep.json']
        with subprocess.Popen(cmd,cwd=HERE,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                              text=True,bufsize=1) as proc:
            for line in proc.stdout:
                if line.strip().startswith(('accepted:', 'audit progress ', 'continued control ')):
                    print(line.strip(),flush=True)
                elif 'scenario.mjs:' in line or 'continued.mjs:' in line or 'continued-indexed.mjs:' in line:
                    print('Fixture location',line.strip().split('/')[-1][:80],flush=True)
            require(proc.wait()==0,'local KEEP failed')
        report=json.loads((work/'keep.json').read_text())
        require(report['status']=='PASS' and len(report['stages'])==2 and all(s['verified'] for s in report['stages']) and
                report['scenario']['sha256']==digest(HERE/'scenario.mjs'),'installed evidence')
        shutil.copyfile(work/'keep.json',evidence/'keep.json')
        saved=work/'records.bin'
        require(stat.S_IMODE(saved.stat().st_mode)==0o600 and saved.stat().st_size<128*1024*1024,
                'private exchange permissions or size')
        print('Complete history verified',int(time.monotonic()-start),'seconds',flush=True)
        inputs = {str(f.relative_to(work)):digest(f) for f in sorted(work.rglob('*'))
                  if f.is_file() and f.name not in ['keep.json','records.bin']}
        inputs.update({str(f.relative_to(POOL)):digest(f) for f in [
            HERE/'scenario.mjs',HERE/'check.py',HERE/'replay.rs',POOL/'test/continued.mjs',
            POOL/'test/continued-indexed.mjs',POOL/'services/continued-audit/scenario.mjs',
            POOL/'test/rehearse.mjs',POOL/'test/chunked.mjs',POOL/'services/backup/verify.mjs',
            POOL/'services/upgrades/pocket.mjs',POOL/'peers/ledger/idl.mjs',
            POOL/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm']})
        audit=work/'src/audit.rs'
        template=audit.read_text().rstrip()
        require(template.endswith('}'),'audit test module')
        audit.write_text(template[:-1] + (HERE/'replay.rs').read_text() + '\n}\n')
        native=invoke(['cargo','test','--offline','--locked','--lib',
                       'book::audit::tests::indexed_history','--','--exact','--nocapture'],work)
        if native.returncode:
            for line in native.stderr.splitlines():
                if 'panicked at src/' in line or ' --> src/' in line:
                    print('Native location',line.split('src/')[-1].split(' ')[0][:75],flush=True)
        expected='Replayed 32858 records, 32815 settled requests, 32 owners, 65 positions, 34 ranges, 68 ticks, 13 receipts, 12 Continued and 35 Expanded height refusals, 34 downgrade refusals'
        require(native.returncode==0 and 'test result: ok. 1 passed' in native.stdout and
                expected in native.stderr,'native projection failed')
        print(expected,flush=True)
        result={'status':'PASS','seconds':round(time.monotonic()-start,1),'native':expected,
                'oldManifest':EXPECTED[0],'middleManifest':EXPECTED[1],'newManifest':EXPECTED[2],'keep':digest(evidence/'keep.json'),
                'inputs':inputs}
    require(not work.exists(),'cleanup')
    result['exchangeRemoved']=True
    (evidence/'replay.json').write_text(json.dumps(result,indent=2)+'\n')
    print('Completed',evidence,flush=True)

if __name__=='__main__':
    run()

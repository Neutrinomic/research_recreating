"""Replay the earlier C14 audit fixture under all C15 native tests."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
from run import sha, environment, checked

prior=ROOT.parents[1]/'target/audit-gg67_7d6'
manifest=prior/'target/checks/build/rangeswap.manifest.json'
wasm='5ef5339d275dc9354ed534d9bea4df2b801598a2b2e85520d2ecf0268b37e5da'

def main():
    env=environment()
    checked(sha(manifest)=='7e4bf19979765bf717f9ee886a515b3a85a4b491a9adda38c706ea502ec6bdbe','C14 fixture')
    checked(sha(prior/'test/audit.mjs')=='a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38','scenario')
    for f in ('test/rehearse.mjs','test/chunked.mjs','test/package-lock.json','peers/ledger/idl.mjs',
              'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'):
        checked(sha(prior/f)==sha(ROOT.parents[1]/f),f)
    def execute(path,*args,cwd=prior):
        with (out/path).open('xb') as log:
            subprocess.run(args,cwd=cwd,env=env,stdout=log,stderr=subprocess.STDOUT,check=True)
        return (out/path).read_text()
    out=Path(tempfile.mkdtemp(dir=ROOT/'target',prefix='legacy-'))
    print(out,flush=True)
    receipt=execute('candidate.log','python3','-IB','stage.py','--verify-only',cwd=ROOT)
    checked(json.loads(receipt)==json.loads((ROOT/'pins.json').read_bytes()),'C15 source')
    verified=execute('fixture.log','cdk-rsx','verify',manifest)
    checked(json.loads(verified)['wasm_sha256']==wasm,'module')
    with tempfile.TemporaryDirectory(dir=out) as private:
        env.update(RANGESWAP_AUDIT_DIR=private,CARGO_TARGET_DIR=str(ROOT/'target/native'))
        execute('keep.log','cdk-rsx','upgrade','rehearse','--baseline',manifest,
                '--candidate',manifest,'--scenario','test/audit.mjs','--output',out/'keep.json')
        report=json.loads((out/'keep.json').read_bytes())
        checked(report['status']=='PASS' and report['stages'][-1]['verified'],'verified local fixture')
        log=execute('native.log','cargo','test','--offline','--locked','--lib','--',
                    '--include-ignored','--nocapture','--test-threads=1',cwd=ROOT/'target/exact/source')
        checked('test result: ok. 121 passed; 0 failed; 0 ignored;' in log,'all tests')
        for label in ('9 records, 2 receipts, settled false','11 records, 3 receipts, settled true',
                      '12 records, 3 receipts, settled true'):
            checked(log.count('Verified '+label)==1,label)
    print('All 121 C15 native tests passed with temporary C14 audit inputs.')

if __name__=='__main__':
    main()

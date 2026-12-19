"""Replay the J19 receiver checks locally using retained build outputs."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import json

HERE = Path(__file__).resolve().parent
proof = runpy.run_path(str(HERE/'verify.py'))
app,fees = proof['APP'],proof['FEES']
deps = HERE/'node_modules'
if not deps.exists():
    deps.symlink_to('../test/node_modules',target_is_directory=True)
proof['need'](deps.samefile(HERE.parent/'test/node_modules'), deps)
controls = proof['inputs']()
candidate = proof['CANDIDATE']
node = shutil.which('node')
cli = shutil.which('cdk-rsx')
pic = os.environ.get('POCKET_IC_BIN',str(Path.home()/'.local/bin/pocket-ic'))
for binary, expected in [(node,'8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c'),
                         (cli,fees['CLI']), (pic,fees['PIC'])]:
    proof['need'](binary and proof['digest'](Path(binary))==expected, binary)
out = Path(tempfile.mkdtemp(prefix='market-', dir=HERE.parent/'target'))
print(out,flush=True)
(out/'tmp').mkdir()
env = dict(PATH=os.environ['PATH'],HOME=str(Path.home()),TMPDIR=str(out/'tmp'),
           CARGO_NET_OFFLINE='true',npm_config_offline='true',POCKET_IC_BIN=pic,
           POCKET_IC_LIBRARY_PATH=os.environ.get('POCKET_IC_LIBRARY_PATH','/run/current-system/sw/lib'))
for key in ['pool','catalog','registry']:
    env['RANGESWAP_'+key.upper()+'_DIR']=str((app/proof['PINS'][key][0]).parent)
def check(case):
    scratch = out/'tmp'/case
    scratch.mkdir()
    if case in proof['FRESH']:
        cmd = [cli,'test','--artifact',candidate]
    else:
        baseline = proof['image'](proof['UPGRADE'][case])
        target = proof['image'](3) if case=='reject' else candidate
        cmd = [cli,'upgrade','rehearse','--baseline',baseline,'--candidate',target]
        if case=='reject':
            cmd.extend(['--expect-rejection','root catalog rejected'])
    cmd.extend(['--scenario',proof['scenario'](case),'--pocket-ic',pic,'--output',out/(case+'.json')])
    log = out/(case+'.log')
    with log.open('xb') as f:
        result = subprocess.run(cmd,env=dict(env,TMPDIR=str(scratch)),cwd=HERE,stdout=f,stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(log.read_text()[-2500:])
    proof['report'](out,case)
    proof['transcript'](out,case)
    print('Passed '+case, flush=True)
# Each scenario runs a separate local PocketIC process with independent scratch data.
with ThreadPoolExecutor(max_workers=4) as executor:
    first = ['wait128','large','fresh128']
    list(executor.map(check, first+[c for c in proof['CASES'] if c not in first]))
summary = proof['verify'](out,controls)
(out/'summary').write_text(json.dumps(summary,indent=2,sort_keys=True)+'\n')
print(f"Verified {summary['cases']['total']} checks in {out}")

"""Repeat the ICQuery model and wallet checks against pinned local PocketIC artifacts."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import threshold

CASES = {'mixed':None,'minus':-1,'equal':0,'plus':1}
FILES = ['DESIGN.md','run.py','client.mjs','client.test.mjs','mixed.mjs','threshold.py',
         'dependencies.sha256','target/threshold.mjs']
V6 = '../registry-v6/target/exact/build/registry.manifest.json'
POCKET = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
JAR = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88'
CLI = 'aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727'
PINS = 'e0a2189bd795b0ecf10822863d053a3e0fb31d3489fe89feb7702d4e2271e70e'


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def expanded():
    base = (ROOT/'proof/verification.toml').read_text()
    result = threshold.once(base,'inputs = ["proof"]','inputs = '+json.dumps(['proof',*FILES]))
    tasks = [('dependencies',['sha256sum','--strict','--check','--quiet','dependencies.sha256']),
             ('wallet',['node','--test','client.test.mjs','../owner-activity/client.test.mjs'])]
    for name,value in CASES.items():
        env = ['env','QUEUE_DELTA='+str(value)] if value is not None else []
        scenario = 'mixed.mjs' if value is None else 'target/threshold.mjs'
        tasks.append((name,env+['{cli}','test','--artifact',V6,'--scenario',scenario,
                                '--pocket-ic','{pocketic}','--output','{out}.json']))
    for name,cmd in tasks:
        result += '\n[[check]]\nname = "'+name+'"\nkind = "custom"\nclaims = ["CompleteQueue"]\n'
        result += 'command = '+json.dumps(cmd)+'\n'
    return result


def repeat():
    env = {k:v for k,v in os.environ.items() if not k.startswith('RANGESWAP_') and k!='NODE_OPTIONS'}
    env.update(RANGESWAP_POOL_DIR=str(ROOT.parents[1]/'target/candidate14'),
               CARGO_NET_OFFLINE='true',npm_config_offline='true')
    for path,pin in [(ROOT/'dependencies.sha256',PINS),(env['POCKET_IC_BIN'],POCKET),
                     (env['TLC_JAR'],JAR),(shutil.which('cdk-rsx'),CLI)]:
        if sha(path)!=pin:
            raise ValueError(f'changed input {path}')
    subprocess.run(['sha256sum','--strict','--check','--quiet','dependencies.sha256'],cwd=ROOT,check=True)
    (ROOT/'target').mkdir(exist_ok=True)
    test = ROOT/'target/threshold.mjs'
    if not test.exists():
        with test.open('x') as out:
            out.write(threshold.module())
    if test.read_text()!=threshold.module():
        raise ValueError('threshold scenario changed')
    output = Path(tempfile.mkdtemp(dir=ROOT/'target',prefix='batch-'))
    print(output,flush=True)
    with tempfile.TemporaryDirectory(dir=ROOT.parent,prefix='.verify-queue-') as work:
        stage = Path(work)
        shutil.copytree(ROOT/'proof',stage/'proof')
        for file in FILES:
            (stage/file).parent.mkdir(exist_ok=True,parents=True)
            shutil.copyfile(ROOT/file,stage/file)
        (stage/'node_modules').symlink_to(ROOT/'node_modules',target_is_directory=True)
        for folder in (stage/'proof',output):
            (folder/'verification.toml').write_text(expanded())
        for name,args in [('doctor',[]),('check',['--offline','--out-dir',str(output/'checks')])]:
            with (output/(name+'.log')).open('xb') as log:
                subprocess.run(['cdk-rsx','proof',name,*args],cwd=stage,env=env,
                               stdout=log,stderr=subprocess.STDOUT,check=True)
    return output


if __name__=='__main__':
    print('Local RSX output',repeat())

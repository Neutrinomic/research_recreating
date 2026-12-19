"""Repeat model and application checks against the local, pinned releases."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[2]
PROFILE = APP/'services/registry14/profile'
sys.path.insert(0, str(ROOT))
import models
import prepare

V6 = '../../registry-v6/target/exact/build/registry.manifest.json'
MANIFEST = '151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a'
POCKET = '9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
NODE = '8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c'
Z3 = '83c45d593a796f35d053a2e6830e8f56f6068e2b9311ca933d423a05eb372037'
PATHS = ('direct','single','linked','series','chain')
CASES = {'registered':'scenario.mjs', 'observe':'target/client/observe.test.mjs',
         **{path:'target/client/paths.mjs' for path in PATHS}}
TESTS = ['lanes.test.mjs', 'feed.test.mjs', 'room.test.mjs']
FILES = ['DESIGN.md','run.py','models.py','prepare.py','pressure.mjs','scenario.mjs',
         'lanes.mjs','feed.mjs','room.mjs',*TESTS, 'algebra/sources.py',
         'algebra/Capacity.smt2','algebra/capacity.log']
GENERATED = [f'target/client/{name}.mjs' for name in prepare.MODULES]


def sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def expanded():
    base = (ROOT/'proof/verification.toml').read_text()
    inputs = ['proof', *FILES, *GENERATED]
    plan = prepare.once(base,'inputs = ["proof"]','inputs = '+json.dumps(inputs))
    tasks = [
        ('pins',['env','--chdir=../../registry14/profile','sha256sum',
                 '--check','--strict','--quiet','inputs.sha256']),
        ('artifacts',['python3','-IB','../../journeys14/exact/offline.py']),
        ('sources',['python3','-IB','algebra/sources.py']),
        ('arithmetic',['z3','-smt2','algebra/Capacity.smt2']),
        ('native',['node','--test',*TESTS]),
    ]
    for name, scenario in CASES.items():
        env = ['env','RANGESWAP_PATH='+name] if name in PATHS else []
        tasks.append((name,[*env,'{cli}','test','--artifact',V6,'--scenario',scenario,
                            '--pocket-ic','{pocketic}','--output','{out}.json']))
    for name,cmd in tasks:
        plan += '\n[[check]]\nname = "'+name+'"\nkind = "custom"\nclaims = ["RenewedSnapshot"]\n'
        plan += 'command = '+json.dumps(cmd)+'\n'
    return plan


def environment():
    env = {k:v for k,v in os.environ.items() if not k.startswith('RANGESWAP_')}
    env.update(CARGO_NET_OFFLINE='true', npm_config_offline='true', NODE_OPTIONS='--max-old-space-size=8192')
    paths = dict(POOL_DIR='candidate9', POOL_FRESH_DIR='candidate10', POOL_SUCCESSOR_DIR='upgrade910',
                 C11='candidate11', C12='candidate12', C13='candidate13')
    for v in ('1011','911','1112','101112','91112','1213','111213','10111213','9111213'):
        paths['U'+v] = 'upgrade'+v
    env.update({'RANGESWAP_'+k:str(APP/'target'/v) for k,v in paths.items()})
    return env


def run():
    env = environment()
    for path, digest in [(ROOT/V6, MANIFEST), (env['POCKET_IC_BIN'], POCKET),
            (env['TLC_JAR'], models.audit.JAR), (shutil.which('cdk-rsx'),models.audit.CLI),
            (shutil.which('node'),NODE), (shutil.which('z3'),Z3),
            (ROOT/'node_modules/.package-lock.json','5518d9fef0d3712a4464cdcc922442a1126b8f17773aa6e0cedc3f3eb847eafb')]:
        prepare.checked(Path(path),digest)
    prepare.main()
    models.check()
    transcript = subprocess.check_output(['z3','-smt2','algebra/Capacity.smt2'],cwd=ROOT,env=env)
    if transcript != (ROOT/'algebra/capacity.log').read_bytes():
        raise ValueError('unexpected arithmetic result')
    out = Path(tempfile.mkdtemp(dir=ROOT/'target',prefix='batch-'))
    print(out,flush=True)
    with tempfile.TemporaryDirectory(dir=ROOT.parent,prefix='.verify-renewals-') as tmp:
        stage = Path(tmp)
        shutil.copytree(ROOT/'proof',stage/'proof')
        for file in FILES + GENERATED:
            (stage/file).parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(ROOT/file,stage/file)
        (stage/'node_modules').symlink_to(ROOT/'node_modules',target_is_directory=True)
        for folder in (stage/'proof',out):
            (folder/'verification.toml').write_text(expanded())
        for name,args in [('doctor',[]),('check',['--offline','--out-dir',str(out/'checks')])]:
            with (out/(name+'.log')).open('xb') as log:
                subprocess.run(['cdk-rsx','proof',name,*args],cwd=stage,env=env,
                               stdout=log,stderr=subprocess.STDOUT,check=True)
    return out


if __name__ == '__main__':
    print('Local RSX output',run())

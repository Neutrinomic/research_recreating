"""Recheck the sealed candidates and exercise the claim reader on local PocketIC."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
CASES={'fresh':['closing','reopened','after'],'rollback':['before','after'],
       **{k:['before','restored','after'] for k in ('keep','linked','edge')},
       'gap':['before','restored','closing','reopened','after']}
STEPS=['release','arithmetic','native','reader',*CASES,'replay']
V6=ROOT.parent/'registry-v6/target/exact/build/registry.manifest.json'
FILES=['DESIGN.md','run.py','stage.py','arithmetic.py','scenario.mjs','fixture.mjs',
       'history.py','restore_tests.rs','history.rs','history.mjs','client.mjs','client.test.mjs','icpswap.mjs',
       'registry.json','pins.json','dependencies.sha256','registry/stage.py']
FILES+=[str(f.relative_to(ROOT)) for base in ('overlay','registry/proof','registry/src')
        for f in sorted((ROOT/base).rglob('*')) if f.is_file()]
POCKET='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
JAR='936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88'
CLI='aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727'


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def checked(b,why):
    if not b:
        raise ValueError(why)


def expanded():
    original=(ROOT/'design.toml').read_text()
    checked(original==(ROOT/'proof/verification.toml').read_text(),'original design')
    plan=original.replace('inputs = ["proof"]','inputs = '+json.dumps(['proof',*FILES]))
    for name in STEPS:
        plan+='\n[[check]]\nname = "'+name+'"\nkind = "custom"\nclaims = ["ClaimHistory"]\n'
        plan+='command = '+json.dumps(['python3','-IB','../protocol-claims/run.py',name,'{out}'])+'\n'
    return plan


def environment():
    env={k:v for k,v in os.environ.items() if not k.startswith(('RANGESWAP_','CLAIM_'))
         and k not in ('NODE_OPTIONS','RUSTFLAGS','RUSTC_WRAPPER','CARGO_ENCODED_RUSTFLAGS')}
    env.update(CARGO_NET_OFFLINE='true',npm_config_offline='true',RUSTUP_NO_UPDATE_CHECK='1')
    for exe,pin in [(env['POCKET_IC_BIN'],POCKET),(env['TLC_JAR'],JAR),(shutil.which('cdk-rsx'),CLI)]:
        checked(sha(exe)==pin,str(exe))
    return env


def run_step(name,out):
    env=environment()
    checked(out.resolve()==out and out.is_relative_to(ROOT/'target') and out.parent.name=='checks'
            and out.name==name and name in STEPS, 'output path')
    for f in FILES:
        checked(sha(Path.cwd()/f)==sha(ROOT/f),f)
    def command(cmd,cwd=ROOT,**kw):
        subprocess.run(cmd,cwd=cwd,check=True,env=env,**kw)
    out.mkdir(exist_ok=True,mode=0o700)
    if name=='release':
        command(['sha256sum','--strict','--check','--quiet','dependencies.sha256'])
        command(['python3','-IB','stage.py','--verify-only'])
        with (out/'registry.log').open('xb') as log:
            command(['python3','-IB','stage.py','--verify-only'],ROOT/'registry',stdout=log)
    elif name=='arithmetic':
        command(['python3','-IB','arithmetic.py'])
    elif name=='native':
        env.update(CARGO_TARGET_DIR=str(ROOT/'target/native'))
        command(['cargo','test','--offline','--locked','--lib','--','--nocapture'],
                ROOT/'target/exact/source')
    elif name=='reader':
        command(['node','--test','client.test.mjs'])
    elif name in CASES:
        env.update(CLAIM_SCENE=name,CLAIM_OUT=str(out))
        command(['cdk-rsx','test','--artifact',str(V6),'--pocket-ic',env['POCKET_IC_BIN'],
                 '--scenario','scenario.mjs','--output',str(out/'run.json')])
    elif name=='replay':
        import history
        history.replay_groups([[out.parent/scene/label for label in labels]
                               for scene,labels in CASES.items()],True)


def repeat():
    env=environment()
    out=Path(tempfile.mkdtemp(dir=ROOT/'target',prefix='batch-'))
    print(out,flush=True)
    with tempfile.TemporaryDirectory(dir=ROOT.parent,prefix='.protocol-') as name:
        work=Path(name)
        shutil.copytree(ROOT/'proof',work/'proof')
        for f in FILES:
            (work/f).parent.mkdir(exist_ok=True,parents=True)
            shutil.copyfile(ROOT/f,work/f)
        plan=expanded()
        for folder in (out,work/'proof'):
            (folder/'verification.toml').write_text(plan)
        for action,args in [('doctor',[]),('check',['--offline','--out-dir',str(out/'checks')])]:
            with (out/(action+'.log')).open('xb') as log:
                subprocess.run(['cdk-rsx','proof',action,*args],env=env,cwd=work,
                               check=True,stdout=log,stderr=subprocess.STDOUT)
    return out


if __name__=='__main__':
    os.umask(0o077)
    if len(sys.argv)==1:
        print('Local evidence',repeat())
    elif len(sys.argv)==3:
        run_step(sys.argv[1],Path(sys.argv[2]).absolute())
    else:
        raise SystemExit('usage: python3 -IB run.py')

"""Run the reviewed model, controls and receiver rehearsals entirely locally."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
CLAIMS = ROOT.parent/'protocol-claims'
REGISTRY = CLAIMS/'registry/target/exact/build/registry.manifest.json'
BW = Path('/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap')
CLI = Path.home()/'.cargo/bin/cdk-rsx'
PIC = Path.home()/'.local/bin/pocket-ic'
JAR = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88'
TOOLS = {BW:'3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4',
         CLI:'aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727',
         PIC:'9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4',
         Path('/run/current-system/sw/bin/node'):'8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c'}
PINS = '1846bb5d724ad480286daa8aa55533c2b3c4f2b0d861cf089996bfcc3af3c8c2'
CUTS = ['before','after','paid']
CASES = dict(credit=CUTS,bare=CUTS,transfer=CUTS,dust=CUTS,booking=CUTS,
             unknown=['uncertain',*CUTS],drift=['before'])
STEPS = ['temporal','client',*CASES,'replay']
TESTS = ['owners.test.mjs','images.test.mjs','maintenance.test.mjs','target/client/room.test.mjs']
FILES = ['DESIGN.md','run.py','models.py','prepare.py','dependencies.sha256','images.mjs',
         'owners.mjs','maintenance.mjs','scenario.mjs','timer.mjs',*TESTS[:-1]]
sys.path.insert(0,str(ROOT))
import prepare


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(path):
    with Path(path).open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def dependencies():
    file = ROOT/'dependencies.sha256'
    require(sha(file)==PINS,'dependency list')
    for line in file.read_text().splitlines():
        pin,name=line.split('  ',1)
        require(sha(ROOT/name)==pin,name)


def staged():
    for name,expected in prepare.outputs().items():
        file=prepare.OUT/name
        require(file.resolve()==file and file.read_text()==expected,name)


def expanded():
    plan=(ROOT/'proof/verification.toml').read_text()
    plan=plan.replace('inputs = ["proof"]','inputs = '+json.dumps(['proof',*FILES]))
    for name in STEPS:
        plan+='\n[[check]]\nname = "'+name+'"\nkind = "custom"\nclaims = ["ReceiverKeep"]\n'
        plan+='command = '+json.dumps(['python3','-IB','../collector15/run.py',name,'{out}'])+'\n'
    return plan


def environment():
    for tool,pin in TOOLS.items():
        require(sha(tool)==pin,str(tool))
    jar=Path(os.environ['TLC_JAR'])
    require(sha(jar)==JAR,'TLC 1.7.4')
    return dict(PATH=f'{CLI.parent}:/run/current-system/sw/bin', HOME=str(Path.home()),
                CARGO_NET_OFFLINE='true', npm_config_offline='true', RUSTUP_NO_UPDATE_CHECK='1',
                LANG='C.UTF-8', TLC_JAR=str(jar),POCKET_IC_BIN=str(PIC),
                POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib')


def step(name,out):
    require(out.resolve()==out and out.is_relative_to(ROOT/'target') and out.parent.name=='checks'
            and out.name==name and name in STEPS, 'output path')
    for f in FILES:
        require(sha(f)==sha(ROOT/f),f)
    env=environment()
    dependencies()
    staged()
    out.mkdir(exist_ok=True,mode=0o700)
    if name=='temporal':
        subprocess.run(['python3','-IB','models.py'],cwd=ROOT,env=env,check=True)
    elif name=='replay':
        sys.path.insert(0,str(CLAIMS))
        import history
        history.replay_groups([[out.parent/scene/label for label in labels]
                               for scene,labels in CASES.items()],True)
    else:
        cmd=[BW,'--unshare-net','--die-with-parent','--ro-bind','/','/',
             '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--bind',out,out,'--chdir',ROOT,'--']
        if name=='client':
            cmd.extend(['node','--test','--test-reporter=spec',*TESTS])
        else:
            env.update(COLLECTOR_CASE=name,COLLECTOR_OUT=str(out))
            cmd.extend([CLI,'test','--artifact',REGISTRY,'--scenario',ROOT/'scenario.mjs',
                        '--pocket-ic',PIC,'--output',out/'run.json'])
        subprocess.run(cmd,cwd=ROOT,env=env,check=True,timeout=240)


def batch():
    env=environment()
    dependencies()
    prepare.main()
    staged()
    base=Path(tempfile.mkdtemp(dir=ROOT/'target',prefix='batch-'))
    print(base,flush=True)
    with tempfile.TemporaryDirectory(dir=ROOT.parent,prefix='.collector-') as name:
        work=Path(name)
        shutil.copytree(ROOT/'proof',work/'proof')
        for f in FILES:
            shutil.copyfile(ROOT/f,work/f)
        plan=expanded()
        for folder in (base,work/'proof'):
            (folder/'verification.toml').write_text(plan)
        for action,args in [('doctor',[]),('check',['--offline','--out-dir',str(base/'checks')])]:
            with (base/(action+'.log')).open('xb') as log:
                subprocess.run([CLI,'proof',action,*args],cwd=work,env=env,check=True,
                               stdout=log,stderr=subprocess.STDOUT)
    return base


if __name__=='__main__':
    os.umask(0o077)
    if len(sys.argv)==1:
        batch()
    elif len(sys.argv)==3:
        step(sys.argv[1],Path(sys.argv[2]))
    else:
        raise SystemExit('Run python3 -IB run.py from the prepared collector15 folder.')

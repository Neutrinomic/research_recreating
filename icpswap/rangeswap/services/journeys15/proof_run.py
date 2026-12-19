"""Run the independent delivery model, regression comparisons and one fresh local PocketIC test."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import campaign as c
import verify as v

TLC=Path('/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar')
tools = {TLC:'936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88',
         c.NODE.parent/'java':'2f92e626438525355ff455a738442ba78c8a3e681387a6378d6578c6e7d246bd',
         c.NODE.parent/'python3':'ff5dd0a0feded53a1717c5888718ff58bdab50a3c963deef86247a3711cec633'}


def step(name,out):
    c.require(out.parent.parent.parent==HERE/'target' and out.resolve()==out and
              out.name==name and out.parent.name=='checks',out)
    out.mkdir(exist_ok=True)
    if name=='observations':
        output=subprocess.check_output([sys.executable,'-I','-B',HERE/'verify.py'])
        c.require(output==(HERE/'evidence.json').read_bytes(),'regression summaries')
        result=subprocess.check_output([sys.executable,'-I','-B',HERE/'test_verify.py'])
        (out/'controls.txt').write_bytes(result)
        return
    c.require(name=='installed' and c.inputs()==v.PINS,'reviewed inputs')
    report=out/'report.json'
    log=out/'cli.log'
    with log.open('xb') as f:
        subprocess.run([c.CLI,'test','--artifact',c.IMAGE['fees'],'--scenario',HERE/'delivery.mjs',
                        '--pocket-ic',c.PIC,'--output',report],cwd=c.APP,check=True,
                       stdout=f,stderr=subprocess.STDOUT,timeout=180)
    seen=v.validate('delivery',c.read(report),log.read_text(),out,v.expected(),v.lines())
    v.expect_equal(seen,c.read(HERE/'evidence.json')['results']['delivery'],'fresh delivery')
    (out/'checked.json').write_text(c.fmt(seen))


def main():
    os.umask(0o077)
    for path,sha in tools.items():
        c.require(c.md(path)==sha,path)
    c.require(c.inputs()==v.PINS,'reviewed inputs')
    (HERE/'target').mkdir(exist_ok=True)
    out=Path(tempfile.mkdtemp(dir=HERE/'target',prefix='proof-'))
    print(out,flush=True)
    env=dict(PATH=str(c.NODE.parent)+':'+str(c.CLI.parent),HOME='/tmp',TLC_JAR='/tmp/tlc.jar',
             CARGO_NET_OFFLINE='true',npm_config_offline='true',POCKET_IC_BIN=str(c.PIC),
             POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib',
             **{f'RANGESWAP_{key.upper()}_DIR':str(c.IMAGE[key].parent)+'/'
                for key in ('pool','registry','catalog')})
    cmd=[c.BWRAP,'--unshare-net','--die-with-parent','--ro-bind','/','/','--dev','/dev',
         '--proc','/proc','--tmpfs','/tmp','--ro-bind',TLC,env['TLC_JAR'],'--bind',out,out,
         '--chdir',HERE,'--',c.CLI,'proof']
    for name,args in [('doctor',[]),('check',['--offline','--out-dir',out/'checks'])]:
        with (out/(name+'.log')).open('xb') as f:
            subprocess.run([*cmd,name,*args],check=True,env=env,stdout=f,stderr=subprocess.STDOUT,timeout=300)
    report=c.read(out/'checks/report.json')
    c.require(report['status']=='checks-passed' and len(report['checks'])==11,'proof report')
    print(report['status'],report['implementation'])


if __name__=='__main__':
    if len(sys.argv)==1:
        main()
    else:
        step(sys.argv[1],Path(sys.argv[2]))

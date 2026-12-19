"""Assemble the paired benchmark in a fresh directory. Only that directory is writable."""
from pathlib import Path
import hashlib,json,os,subprocess,sys
D=Path(__file__).resolve().parent
APP=D.parents[2]/'rangeswap'
OLD=Path(os.environ.get('ICPSWAP_POOL_WASM','/tmp/icpswap-research.gI7CAjfA/relative.wasm')).resolve(strict=True)
PIC=Path('/home/devbox/.local/bin/pocket-ic')
CLI=Path('/home/devbox/.cargo/bin/cdk-rsx')
NODE=Path('/run/current-system/sw/bin/node')
BWRAP=Path('/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap')
COMPARE=APP/'test/compare.mjs'
IMAGE=APP/'services/protocol-claims/target/exact/fresh/rangeswap.manifest.json'
def md(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()
def save(path,data):
    with path.open('x') as out:
        json.dump(data,out,sort_keys=True,indent=2,allow_nan=False)
        out.write('\n')
def require(test,reason):
    if not test: raise ValueError(reason)
def check():
    pins=json.loads((APP/'services/journeys15/pins.json').read_bytes())
    files=[CLI,NODE,PIC,BWRAP,APP/'test/chunked.mjs',APP/'test/rehearse.mjs',
           APP/'peers/ledger/idl.mjs',APP/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm',
           IMAGE,*(IMAGE.parent/('rangeswap.'+suffix) for suffix in ['wasm','wire.ts','wire.runtime.mjs','wire.codec.mjs','wire.json'])]
    for p in files: require(md(p)==pins['files'][str(p)],p)
    require(md(IMAGE)=='cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864','manifest')
    require(md(COMPARE)=='92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6','adapter')
    require(md(OLD)=='c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440','original')
    root=APP/'test/node_modules'
    modules={}
    for p in root.rglob('*'):
        require(not p.is_symlink(),p)
        if p.is_file(): modules[str(p.relative_to(root))]=md(p)
    digest=hashlib.sha256(json.dumps(modules,sort_keys=True).encode()).hexdigest()
    require(digest==pins['modules'][str(root)],'modules')
    return {'files':{str(p):md(p) for p in [*files,COMPARE,OLD,D/'workload.mjs',D/'run.py',D/'plan.json']},'modules':digest}
def execute(out,repeat,width):
    result=out/f'width{width}-r{repeat}'
    result.mkdir()
    script=out/'adapter.mjs'
    env=dict(PATH=str(NODE.parent),HOME='/tmp',CARGO_NET_OFFLINE='true',npm_config_offline='true',POCKET_IC_BIN=str(PIC),
             POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib',ICPSWAP_POOL_WASM='/tmp/original.wasm',
             SCALE_WIDTH=str(width),SCALE_REPEAT=str(repeat))
    cmd=[BWRAP,'--unshare-net','--die-with-parent','--ro-bind','/','/','--dev','/dev','--proc','/proc','--tmpfs','/tmp',
         '--ro-bind',OLD,'/tmp/original.wasm','--ro-bind',script,COMPARE,'--bind',result,result,
         '--chdir',APP,'--',CLI,'test','--artifact',IMAGE,'--scenario',COMPARE,'--pocket-ic',PIC,'--output',result/'report.json']
    print('Running',result,flush=True)
    with (result/'cli.log').open('xb') as f:
        subprocess.run(cmd,check=True,env=env,stdin=subprocess.DEVNULL,stdout=f,stderr=subprocess.STDOUT,timeout=240)
    report=json.loads((result/'report.json').read_bytes())
    require(report['status']=='PASS' and report['assertionsPassed'] is True and report['scenario']['sha256']==md(script)
        and report['artifact']['sha256']==md(IMAGE) and report['pocketIc']['sha256']==md(PIC),'report')
    [line]=[s for s in (result/'cli.log').read_text().splitlines() if s.startswith('SCALE_PAIR ')]
    data=json.loads(line.split(' ',1)[1])
    require(data['repeat']==repeat and data['width']==width and data['rewrite']==report['installedWasmSha256'],'case')
    save(result/'data.json',data)
    print('PASS',width,repeat,flush=True)
if __name__=='__main__':
    os.umask(0o077)
    run=sys.argv[1]
    require(run in ['smoke','measure'],'mode')
    name=sys.argv[2]
    require(name.isalnum() and name.isascii(),'unsafe suffix')
    out=D/(run+'-'+name)
    out.mkdir()
    pins=check()
    save(out/'pins.json',pins)
    src=COMPARE.read_text().split('async function trade(ctx, f, wallet, left)')[0]
    (out/'adapter.mjs').write_text(src+(D/'workload.mjs').read_text())
    for repeat in ([0] if run=='smoke' else [1,2,3]):
        for width in ([1,4] if repeat%2 else [4,1]):
            execute(out,repeat,width)
    require(check()==pins,'changed input')


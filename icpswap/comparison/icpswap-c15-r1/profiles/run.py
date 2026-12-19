"""One disposable local C15 vs ICPSwap capture. No installs on external networks."""
from pathlib import Path
import hashlib, json, os, subprocess, tempfile

here=Path(__file__).resolve().parent
app=here.parents[2]/'rangeswap'
cli=Path('/home/devbox/.cargo/bin/cdk-rsx')
pic=Path('/home/devbox/.local/bin/pocket-ic')
node=Path('/run/current-system/sw/bin/node')
bwrap=Path('/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap')
original=Path(os.environ.get('ICPSWAP_POOL_WASM','/tmp/icpswap-research.gI7CAjfA/relative.wasm'))
manifest=app/'services/protocol-claims/target/exact/fresh/rangeswap.manifest.json'
scenario=app/'test/compare.mjs'
sha=lambda data:hashlib.sha256(data).hexdigest()
pins={
  cli:'aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727',
  node:'8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c',
  pic:'9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4',
  manifest:'cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864',
  scenario:'92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6',
  original:'c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440',
  app/'test/rehearse.mjs':'e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f',
  app/'test/chunked.mjs':'f4c4499e7e2b43d51071c29705c47de2a662ff6f357d59ed1b9e4d0b64bcdb22',
  app/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm':'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b',
  app/'peers/ledger/idl.mjs':'19f8779c2114820a6f4f0d5d43956115895314bd1272f1c2cccde46216f87d35',
}
def main():
    os.umask(0o077)
    for path,digest in pins.items():
        if sha(path.read_bytes())!=digest: raise ValueError(path)
    modules=app/'test/node_modules'
    contents={}
    for file in modules.rglob('*'):
        if file.is_symlink(): raise ValueError(file)
        if file.is_file():contents[str(file.relative_to(modules))]=sha(file.read_bytes())
    if sha(json.dumps(contents,sort_keys=True).encode())!='6df784ec4bcf5d8de588beda5e7c08704915f1d8d3fb234a336abddce8efc460':
        raise ValueError('module tree')
    out=Path(tempfile.mkdtemp(prefix='pair-',dir=here))
    print(out,flush=True)
    adapter=out/'adapter.mjs'
    adapter.write_text(scenario.read_text().split('export async function seed(ctx)')[0]+(here/'capture.mjs').read_text())
    raw=out/'raw'
    raw.mkdir()
    cmd=[bwrap,'--unshare-net','--die-with-parent','--ro-bind','/','/','--dev','/dev','--proc','/proc',
         '--tmpfs','/tmp','--ro-bind',original,'/tmp/original.wasm','--ro-bind',adapter,scenario,'--bind',raw,raw,
         '--chdir',app,'--',cli,'test','--artifact',manifest,'--scenario',scenario,'--pocket-ic',pic,'--output',raw/'report.json']
    env=dict(PATH=str(node.parent),HOME='/tmp',POCKET_IC_BIN=str(pic),POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib',
        CARGO_NET_OFFLINE='true',npm_config_offline='true',ICPSWAP_POOL_WASM='/tmp/original.wasm',
        PAIR_DIR=str(raw),POCKET_IC_MEMORY_ACCESS_VIEWER_PORT='53427',
        POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES='1',POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB='768')
    with (out/'run.log').open('xb') as log:
        proc=subprocess.run(cmd,env=env,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,timeout=240)
    print((out/'run.log').read_text(),end='')
    proc.check_returncode()
    report=json.loads((raw/'report.json').read_bytes())
    if report['status']!='PASS' or report['scenario']['sha256']!=sha(adapter.read_bytes()):
        raise ValueError('capture')
if __name__=='__main__': main()

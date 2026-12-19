"""Loopback-only paired, untraced acceptance checks. Inspect before invocation."""
from pathlib import Path
from hashlib import sha256
import json
import os
import subprocess
import tempfile

here = Path(__file__).resolve().parent
app = here.parents[2]/'rangeswap'
compare = app/'test/compare.mjs'
pool = app/'services/protocol-claims/target/exact/fresh'
artifact = pool/'rangeswap.manifest.json'
source = Path('/tmp/icpswap-research.gI7CAjfA/relative.wasm')
pic = Path('/home/devbox/.local/bin/pocket-ic')
cli = Path('/home/devbox/.cargo/bin/cdk-rsx')
bwrap = Path('/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap')

def digest(path):
    return sha256(path.read_bytes()).hexdigest()

def verified(ok, label):
    if not ok:
        raise ValueError(label)

def main():
    os.umask(0o077)
    expected = {
        source:'c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440',
        compare:'92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6',
        cli:'aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727',
        pic:'9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4',
        artifact:'cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864',
        app/'test/rehearse.mjs':'e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f',
        app/'test/chunked.mjs':'f4c4499e7e2b43d51071c29705c47de2a662ff6f357d59ed1b9e4d0b64bcdb22',
        app/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm':'cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b',
    }
    for p,h in expected.items():
        verified(digest(p)==h,p)
    batch = Path(tempfile.mkdtemp(dir=here, prefix='local-'))
    print(batch,flush=True)
    js = compare.read_text()
    scenario = batch/'scenario.mjs'
    scenario.write_text(js[:js.index('async function trade(')] +
        js[js.index('async function inspect('):js.index('export async function seed(')] +
        (here/'steps.mjs').read_text())
    pins = {str(f):digest(f) for f in [*expected,here/'steps.mjs',here/'plan.md',scenario,Path(__file__),app/'peers/ledger/idl.mjs',app/'test/package-lock.json']}
    (batch/'inputs.json').write_text(json.dumps(pins,indent=2)+'\n')
    results = []
    for order in ['AB','BA']:
        out = batch/order
        out.mkdir()
        env = dict(PATH='/run/current-system/sw/bin', HOME='/tmp', CARGO_NET_OFFLINE='true',
                   npm_config_offline='true', POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib',
                   POCKET_IC_BIN=str(pic), ICPSWAP_POOL_WASM='/tmp/relative.wasm', OUTCOME_ORDER=order)
        cmd = [bwrap,'--unshare-net','--die-with-parent','--ro-bind','/','/','--dev','/dev',
               '--proc','/proc','--tmpfs','/tmp','--ro-bind',source,'/tmp/relative.wasm',
               '--ro-bind',scenario,compare,'--bind',out,out,'--chdir',app,
               '--',cli,'test','--artifact',artifact,'--scenario',compare,'--pocket-ic',pic,'--output',out/'report.json']
        with (out/'run.log').open('xb') as f:
            subprocess.run(cmd, check=True, env=env, stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT,timeout=120)
        data = json.loads((out/'report.json').read_text())
        verified(data['status']=='PASS' and data['assertionsPassed'] is True,order)
        verified(data['scenario']['sha256']==digest(scenario),order)
        [item]=[json.loads(row[9:]) for row in (out/'run.log').read_text().splitlines() if row.startswith('OUTCOMES ')]
        verified(item.pop('order')==order and data['installedWasmSha256']==item['rewrite'],order)
        results.append(item)
    verified(results[0]==results[1],'divergent orders')
    result=results[0]
    verified(result['reads']['A']==result['reads']['B'],'divergent sides')
    print(result['oracle'])
    result['orders']=['AB','BA']
    result['receipts']={str(p.relative_to(batch)):digest(p) for x in ('AB','BA') for p in (batch/x/'run.log',batch/x/'report.json')}
    (batch/'results.json').write_text(json.dumps(result,indent=2)+'\n')

if __name__=='__main__':
    main()

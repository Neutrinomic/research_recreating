"""Paired C15/V7 fresh installs in an isolated PocketIC namespace."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
CLAIMS = ROOT.parent
SERVICES = CLAIMS.parent
REG = CLAIMS/'registry/target/exact/build/registry.manifest.json'
POOL = CLAIMS/'target/exact/fresh'
FEES = SERVICES/'fees-v5/target/exact/build/fees.manifest.json'
CONTROLS = SERVICES/'registry-v6/test/manager-controls.mjs'
CASES = {
    'mixed': (REG, SERVICES/'owner-activity/test/mixed.mjs'),
    'manager': (REG, CONTROLS),
    **{k: (FEES, SERVICES/f'fees-v5/test/{k}.mjs') for k in ('protocol','registry','rehearse')},
}
CLI = '/home/devbox/.cargo/bin/cdk-rsx'
PIC = '/home/devbox/.local/bin/pocket-ic'
BWRAP = '/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap'


def digest(path):
    with Path(path).open('rb') as src:
        return hashlib.file_digest(src,'sha256').hexdigest()


def require(ok, label):
    if not ok:
        raise ValueError(label)


def run():
    os.umask(0o077)
    for line in (ROOT/'pins.sha256').read_text().splitlines():
        pin, path = line.split('  ')
        require(digest(ROOT/path) == pin, path)
    result = Path(tempfile.mkdtemp(dir=ROOT, prefix='run-'))
    print(result, flush=True)
    env = dict(PATH='/run/current-system/sw/bin', HOME='/tmp',
               RANGESWAP_POOL_DIR=str(POOL), RANGESWAP_REGISTRY_DIR=str(REG.parent),
               CARGO_NET_OFFLINE='true', npm_config_offline='true',
               POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib')
    old = 'ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369'
    expected = dict(pool=digest(POOL/'rangeswap.wasm'), registry=digest(REG.parent/'registry.wasm'),
                    ledger=digest(SERVICES.parent/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'))
    original = CONTROLS.read_text()
    require(original.count(old) == 1, 'unique pool digest')
    replacement = result/'manager-c15.mjs'
    replacement.write_text(original.replace(old,expected['pool']))
    summary = {}
    for name,(manifest,source) in CASES.items():
        cmd = [BWRAP,'--unshare-net','--die-with-parent','--ro-bind','/','/',
               '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--bind',result,result]
        actual = source
        if source == CONTROLS:
            actual = replacement
            cmd += ['--ro-bind',actual,source]
        report = result/f'{name}.json'
        cmd += ['--chdir',ROOT,'--',CLI,'test','--artifact',manifest,'--scenario',source,
                '--pocket-ic',PIC,'--output',report]
        log = result/f'{name}.log'
        with log.open('xb') as f:
            subprocess.run(cmd, check=True, env=env, stdout=f, stderr=subprocess.STDOUT, timeout=120)
        data = json.loads(report.read_bytes())
        require(data['status']=='PASS' and data['assertionsPassed'] is True, name)
        for key,path in [('scenario',actual),('artifact',manifest),('pocketIc',PIC)]:
            require(data[key]['sha256']==digest(path),key)
        require(data['installedWasmSha256']==digest(manifest.parent/(manifest.stem.split('.')[0]+'.wasm')), name)
        lines = log.read_text().splitlines()
        def marker(tag):
            [row] = [json.loads(s[len(tag)+1:]) for s in lines if s.startswith(tag+' ')]
            return row
        if name == 'mixed':
            require(marker('OWNER_ACTIVITY_PEERS') == expected,name)
            evidence = marker('OWNER_ACTIVITY_MIXED')
        elif name == 'manager':
            require(any(s.endswith(expected['pool']) for s in lines),name)
            evidence = marker('MANAGER_CONTROLS')
        else:
            require(marker('FEE_RECEIVER_PEERS') == dict(expected,localFixtures=False),name)
            evidence = {}
            if name == 'protocol':
                [msg] = [x for x in lines if x.startswith('Protocol principal, LP fee split and timed withdrawal verified ')]
                evidence['gross'], evidence['paid'] = [int(x.removesuffix('n')) for x in msg.split()[-2:]]
        summary[name] = dict(scenario=digest(actual), installed=data['installedWasmSha256'], **evidence)
        print(name, 'PASS', evidence, flush=True)
    (result/'summary.json').write_text(json.dumps(dict(peers=expected,cases=summary), indent=2)+'\n')


if __name__ == '__main__':
    run()


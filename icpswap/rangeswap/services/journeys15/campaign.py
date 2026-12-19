"""Replay reviewed journey scenarios on the latest frozen images, entirely offline."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
S = APP / 'services'
CLAIMS = S / 'protocol-claims'
T = S / 'journeys14'
W = S / 'liquidity-client'
CREATOR = S / 'creator/candidate9'
MANAGED = APP / 'target/registered14v6/final-managed'
F = S / 'fees-v5/test'
CLI = Path('/home/devbox/.cargo/bin/cdk-rsx')
NODE = Path('/run/current-system/sw/bin/node')
PIC = Path('/home/devbox/.local/bin/pocket-ic')
BWRAP = Path('/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap')

IMAGE = dict(pool=CLAIMS/'target/exact/fresh/rangeswap.manifest.json',
             registry=CLAIMS/'registry/target/exact/build/registry.manifest.json',
             fees=F.parent/'target/exact/build/fees.manifest.json',
             catalog=APP/'target/index/catalog-growth-v2/build/catalog.manifest.json')
LEDGER = APP/'target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm'
C15 = "6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069"
V7 = "041fd14590c9383e3ccdc028a36c639c4cfb2bf54daff1d12e5e925d4ae8e02c"
M15 = "cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864"

# Registry is the primary install except in market and delivery, where it is a peer.
CASES = {
    'delivery': HERE/'delivery.mjs',
    'returns': HERE/'returns.mjs',
    'market': F/'market.mjs',
    'trader': T/'trader/registered.mjs',
    **{k:T/f'trader/{k}.mjs' for k in ('below', 'equal', 'above')},
    'handoff': CREATOR/'handoff.mjs',
    'funding': W/'scenario.mjs',
    'positions': W/'positions-scenario.mjs',
    'replacement': W/'replacement-scenario.mjs',
    'creator': S/'creator/pricing/scenario.mjs',
    'overlap': S/'creator/pricing/overlap.mjs',
    'identity': T/'creator/identity.mjs',
    'consent': S/'registry/test/consent.mjs',
    'manager': S/'registry-v6/test/manager-controls.mjs',
    'mixed': S/'owner-activity/test/mixed.mjs',
    **{k:MANAGED/f'{k}.mjs' for k in ('official', 'receipts', 'history', 'route')},
    'owner': MANAGED.parent/'owner/history.mjs',
}
MODULES = [HERE, APP/'test', S/'registry/test', S/'standard-review', S/'receipts',
           S/'creator', W, F, S/'owner-activity', S/'registry-v6/test', T/'trader', T/'creator', MANAGED.parent]
DYNAMIC = [LEDGER, CLI, NODE, PIC, BWRAP, CREATOR/'pins.json',
           T/'wallet/evidence.json', T/'creator/evidence.json', T/'returns/evidence.json',
           T/'trader/evidence.json', T/'trader/threshold.json', S/'registry-v6/registered/evidence.json',
           CLAIMS/'regressions/run-pemqdq8d/summary.json',
           *(APP/f'target/official/2026-{tag}-{asset}' for tag in ('03-09','02-02')
             for asset in ('SHA256SUMS', 'ledger.did', 'ic-icrc1-ledger.wasm.gz'))]


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def md(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def parse(data):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), 'duplicate JSON key')
        return dict(pairs)
    return json.loads(data,object_pairs_hook=unique)


def read(path):
    return parse(path.read_bytes())


def fmt(item):
    return json.dumps(item, allow_nan=False, sort_keys=True, indent=2)+'\n'


def mapped(source, pairs):
    text = source.read_text()
    old = re.findall(r'assert\.\w+', text)
    for before, after in pairs:
        require(text.count(before)==1, (source,before))
        text = text.replace(before,after)
    require(old == re.findall(r'assert\.\w+', text), source)
    return text


def stage():
    """Only update pinned identities, paths, output labels and temporary journal location."""
    c14 = read(T/'wallet/evidence.json')
    v6 = read(S/'registry-v6/registered/evidence.json')
    pool = (c14['pool'], C15)
    registry = (c14['registry'], V7)
    v6reg = (v6['registry'], V7)
    manifest = (c14['manifests']['pool'], M15)
    dest = str(IMAGE['pool'].parent.relative_to(APP))+'/'
    path = ('target/candidate14/',dest)
    old = [('b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711', C15),
           ('c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4', V7),
           ('target/candidate13/',dest)]
    edits = {
        CASES['trader']:[pool,registry,path,manifest,('OWNER14','OWNER15'),('TRADER14','TRADER15')],
        T/'trader/threshold.mjs':[pool,registry,path,manifest,('THRESHOLD14','THRESHOLD15')],
        CASES['identity']:[pool,registry,('RETURN14','RETURN15')],
        T/'returns/replacement.mjs':[pool,registry,path,('Verified V5','Verified V7')],
        CASES['manager']:[pool],
        CASES['creator']:[*old, ('703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1', M15),
                          ('C13/V4','C15/V7'),('through V4 activation','through V7 activation')],
        CASES['overlap']:[*old,('PROMPT13','PROMPT15')],
        CASES['official']:[v6reg,path,manifest],
        MANAGED/'provisioned.mjs':[pool,v6reg],
        CASES['route']:[pool,v6reg,path,manifest],
    }
    out = {k:mapped(k,v) for k,v in edits.items()}
    files = set(edits)
    # The creator scenario pins the runtime, codec and constructor to absolute
    # manifest outputs. Keep that check on the mounted C15 and V7 files.
    locations = [('target/candidate9/',dest),
                 ('target/registry/main9/build/', str(IMAGE['registry'].parent.relative_to(APP))+'/')]
    pins = {}
    for key,original in read(CREATOR/'pins.json').items():
        name = key
        for a,b in locations:
            name = name.replace(a,b)
        target = (CREATOR/name).resolve(strict=True)
        require(target.is_relative_to(APP), key)
        actual = md(target)
        if name == key and target != S/'registry/test/rehearse.mjs':
            require(original==actual, name)
        files.add(target)
        pins[name] = actual
    out[CREATOR/'pins.json'] = fmt(pins)
    out[CREATOR/'verify.mjs'] = mapped(CREATOR/'verify.mjs', locations)
    out[CREATOR/'entry13.mjs'] = mapped(CREATOR/'scenario.mjs',
        [locations[0], ('Candidate9 and main9','Candidate15 and registry V7')])
    out[CASES['handoff']] = mapped(T/'wallet/handoff.mjs',
        [("fileURLToPath(new URL('./handoff-journal/', import.meta.url))", "'/tmp/handoff-journal'")])
    files.update([CREATOR/'verify.mjs', CREATOR/'scenario.mjs', T/'wallet/handoff.mjs'])
    return out, files


def inputs():
    out, files = stage()
    files.update(DYNAMIC)
    files.update(IMAGE.values())
    for name,p in IMAGE.items():
        data = read(p)
        outputs = {o['path']:o for o in data['outputs']}
        require(len(outputs)==len(data['outputs']), p)
        for ext in ['wasm','wire.json','wire.ts','wire.runtime.mjs','wire.codec.mjs']:
            file = p.with_name(p.name.split('.')[0]+'.'+ext)
            files.add(file)
            require(outputs[str(file)]==dict(path=str(file), bytes=file.stat().st_size, sha256=md(file)), file)
            if ext=='wasm':
                require(md(file)==data['wasmSha256'], name)
    require(read(IMAGE['pool'])['wasmSha256']==C15 and md(IMAGE['pool'])==M15, 'C15')
    require(read(IMAGE['registry'])['wasmSha256']==V7, 'V7')
    # Follow the static local module graph. Pin dynamic peer imports above.
    pending = list(CASES.values())
    seen = set()
    while pending:
        file = pending.pop()
        if file in seen:
            continue
        seen.add(file)
        if file in out:
            source = out[file]
        else:
            source = file.read_text()
            files.add(file)
        pending.extend((file.parent/ref).resolve() for ref in
                       re.findall(r"""\bfrom\s*['"](\..*?\.(?:mjs|json))['"]""", source))
    require(all(p in seen for p in out), 'unused adapter')
    modules = {}
    for folder in MODULES:
        root = (folder/'node_modules').resolve(strict=True)
        require(root.is_relative_to(APP), root)
        if str(root) not in modules:
            hashes = {}
            for entry in root.rglob('*'):
                require(not entry.is_symlink(), entry)
                if entry.is_file():
                    hashes[str(entry.relative_to(root))] = md(entry)
            modules[str(root)] = digest(json.dumps(hashes,sort_keys=True).encode())
        modules[str(folder/'node_modules')] = modules[str(root)]
    return dict(files={str(p):md(p) for p in files}, modules=modules,
                adapters={str(p.relative_to(APP)):digest(s.encode()) for p,s in out.items()})


def run():
    os.umask(0o077)
    expected = read(HERE/'pins.json')
    require(inputs()==expected, 'input pins')
    out = Path(tempfile.mkdtemp(dir=HERE, prefix='run-'))
    print(out,flush=True)
    env = dict(PATH=str(NODE.parent), HOME='/tmp', CARGO_NET_OFFLINE='true', npm_config_offline='true',
               POCKET_IC_LIBRARY_PATH='/run/current-system/sw/lib', POCKET_IC_BIN=str(PIC),
               **{f'RANGESWAP_{key.upper()}_DIR':str(IMAGE[key].parent)+'/'
                  for key in ('pool','registry','catalog')})
    mounts = []
    for path,text in stage()[0].items():
        rel = path.relative_to(APP)
        actual = out/'adapters'/rel
        actual.parent.mkdir(parents=True,exist_ok=True)
        actual.write_text(text)
        require(md(actual)==expected['adapters'][str(rel)],path)
        if path.parent!=CREATOR:
            mounts.extend(['--ro-bind',actual,path])
    mounts.extend(['--ro-bind',out/'adapters'/CREATOR.relative_to(APP),CREATOR])
    # Each child can write only its own reports and private temporary journals.
    for name,script in CASES.items():
        manifest = IMAGE['fees' if name in ('market','delivery') else 'registry']
        results = out/name
        results.mkdir()
        cmd = [BWRAP,'--unshare-net','--die-with-parent','--ro-bind','/','/','--dev','/dev',
               '--proc','/proc','--tmpfs','/tmp','--bind',results,results,*mounts]
        if script.parent in (W,MANAGED,MANAGED.parent/'owner'):
            cmd += ['--tmpfs',script.parent/'target']
        cmd += ['--chdir',APP,'--',CLI,'test','--artifact',manifest,
                '--scenario',script,'--pocket-ic',PIC,'--output',results/'report.json']
        with (results/'cli.log').open('xb') as f:
            subprocess.run(cmd, check=True, env=env, stdin=subprocess.DEVNULL,
                           stdout=f, stderr=subprocess.STDOUT, timeout=180)
        check_report(name, read(results/'report.json'), expected)
        print(name, 'PASS', flush=True)
    require(inputs()==expected,'changed inputs')
    return out


def check_report(name,report,pins):
    path = CASES[name]
    manifest = IMAGE['fees' if name in ('market','delivery') else 'registry']
    require(report['status']=='PASS' and report['assertionsPassed'] is True,name)
    require(report['installedWasmSha256']==read(manifest)['wasmSha256'],name)
    adapters = stage()[0]
    for key,file in [('pocketIc',PIC),('artifact',manifest),('scenario',path)]:
        raw = adapters.get(file)
        size = len(raw.encode()) if raw is not None else file.stat().st_size
        sha = pins['adapters'][str(file.relative_to(APP))] if raw is not None else pins['files'][str(file)]
        require(report[key]==dict(path=str(file),bytes=size,sha256=sha), (name,key))
    require(report['ticks']['submitted']>0, name)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action',choices=['list','run'])
    if parser.parse_args().action=='list':
        print(fmt(inputs()), end='')
    else:
        run()

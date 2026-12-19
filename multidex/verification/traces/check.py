#!/usr/bin/env python3
"""Replay reviewed TLC witnesses through the candidate's native RSX runtime."""
from pathlib import Path
import argparse, hashlib, json, os, re, shutil, subprocess, tempfile

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1] / 'exchange'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def parse(log):
    """Read only flat scalar fields from ExitRecovery's named TLA+ records."""
    parts = re.split(r'^State [0-9]+: <(\w+)[^\n]*>\n', log, flags=re.M)
    frames = []
    for action, state in zip(parts[1::2], parts[2::2], strict=True):
        frame = {'action': action}
        for field in ('kind', 'now', 'event'):
            match, = re.findall(r'^/\\ ' + field + r' = ("\w+"|\d+)$',state,re.M)
            frame[field] = json.loads(match)
        for record, names in [('scan',('tip','cursor')), ('app',('status','free','locked','tries','queued'))]:
            body, = re.findall(r'^/\\ ' + record + r' = (.+?)(?=^/\\ |\Z)',state,re.M|re.S)
            for name in names:
                value, = re.findall(r'\b' + name + r' \|-> (\d+|TRUE|FALSE)\b',body)
                frame[name] = json.loads(value.lower())
        frames.append(frame)
    require(frames and frames[0]['action']=='Initial', 'no initial frame')
    return frames


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('design', type=Path)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    design = args.design.resolve()
    manifest = json.loads(args.manifest.read_text())
    subprocess.run(['python3',APP/'verification/summary.py',design,'--check'],check=True)
    subset = json.loads((design/'summary/ic-models.json').read_text())['examples']['exit-recovery']
    require(len(subset)==14,'missing recovery witnesses')
    inputs = {Path(r['path']): r['sha256'] for r in manifest['sources']}
    cases = {}
    meta = {}
    for case,actions in subset.items():
        require(re.fullmatch('Never[A-Za-z]+',case),'unexpected witness name')
        path = design/'exit-recovery'/f'{case}.log'
        frames = parse(path.read_text())
        require([f['action'] for f in frames[1:]] == actions, f'path mismatch {case}')
        cases[case] = frames
        meta[case] = {'observations':len(frames),'log':digest(path)}
    target = APP/'target'
    work = Path(tempfile.mkdtemp(prefix='trace.',dir=target))
    checked = 0
    for path in [APP/n for n in ('Cargo.toml','Cargo.lock','rust-toolchain.toml','build.rs')] + list((APP/'src').rglob('*')):
        if path.is_file():
            require(inputs.get(path) == digest(path),f'unbound build input {path}')
            out = work/path.relative_to(APP)
            out.parent.mkdir(exist_ok=True,parents=True)
            shutil.copyfile(path,out)
            checked += 1
    # Append only test visibility wrappers in the copy. Never patch dispatch,
    # storage, the reducer, accounting or a production source path.
    with (work/'src/recovery.rs').open('a') as f:
        f.write("""
#[cfg(test)]
pub(crate) fn trace_delay()->u64 { DELAY }
#[cfg(test)]
pub(crate) fn trace_closed(t:&Transfer,n:u64)->bool {closed(t,n)}
#[cfg(test)]
pub(crate) fn trace_page(t:&Transfer,w:cdk_rsx::Principal,n:u64,i:u64,h:u64)->Action {
    page(t,w,n,i,h)
}
""")
    with (work/'src/root/tests.rs').open('a') as f:
        f.write('\n'+(HERE/'driver.rs').read_text()+'\n')
        for name, frames in cases.items():
            f.write(f'#[test] fn tlc_{name.lower()}() {{ replay_witness(r#"{json.dumps(frames)}"#); }}\n')
    env = os.environ.copy()
    for cmd in ('rustc','rustdoc'):
        env[cmd.upper()] = subprocess.check_output(['rustup','which',cmd],cwd=APP,text=True).strip()
    env['PATH']=str(Path(env['RUSTC']).parent)+os.pathsep+env['PATH']
    env['CARGO_TARGET_DIR']=str(target/'trace-build')
    print(f'Running witness driver in {work}',flush=True)
    run = subprocess.run(['cargo','test','--locked','--offline','--lib','tlc_'],cwd=work,env=env,
                         text=True,stdout=subprocess.PIPE,check=True)
    print(run.stdout)
    require(f'{len(cases)} passed; 0 failed; 0 ignored' in run.stdout,'partial witness run')
    result={'scope':'Native projections of ordered recovery witnesses. Peer events and rollback supplied.',
            'manifest':digest(args.manifest),'wasm':manifest['wasmSha256'],'sourceFiles':checked,
            'driver':digest(HERE/'driver.rs'),'checker':digest(Path(__file__)),
            'observations':sum(len(f) for f in cases.values()),'witnesses':meta}
    args.output.write_text(json.dumps(result,indent=2)+'\n')


if __name__ == '__main__':
    main()

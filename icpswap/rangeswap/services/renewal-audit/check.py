"""Populate C11 and check the C12 encrypted history, both namespaces and deterministic book."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
POOL = HERE.parents[1]
OUT = HERE / 'target'
OLD = POOL / 'target/candidate11/rangeswap.manifest.json'
NEW = POOL / 'target/upgrade1112/rangeswap.manifest.json'
FROZEN = POOL / 'target/src-upgrade1112'
PINS = json.loads((HERE / 'pins.json').read_text())
NATIVE = ('Replayed {} certified records, 32784 unchanged ordinary and 11 renewal requests, '
          '32 owners, 32 positions, 4 paid receipts, 9 released renewals, 66 rejected changes or duplicates')
SCOPE = ('Archived and reopened {} encrypted pages, verified all {} records through the '
         '32842-record certified prefix. Compared 32784 ordinary and 11 renewal statuses '
         'across 32 owners. Native replay checked separately.')


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def recorded():
    require([digest(f) for f in (OLD, NEW)] == PINS['manifests'], 'unexpected manifest')
    require([digest(f.with_name('rangeswap.wasm')) for f in (OLD, NEW)] == PINS['images'],
            'different prepared image')
    receipt = NEW.with_name('rangeswap.source-before.json')
    outputs = json.loads(NEW.read_text())['outputs']
    require(any(o['path'] == str(receipt) and o['sha256'] == digest(receipt) for o in outputs),
            'different source receipt')
    originals = json.loads(receipt.read_text())
    base = next(Path(o['path']).parents[1] for o in originals if o['path'].endswith('/src/audit.rs'))
    files = {str(Path(o['path']).relative_to(base)): o['sha256'] for o in originals
             if Path(o['path']).is_relative_to(base)}
    return {name: value for name, value in files.items() if name.startswith(('src/', 'design/'))
            or name in ('Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'build.rs')}


def inputs():
    files = recorded()
    for name, expected in PINS['helpers'].items():
        require(digest(POOL/name) == expected, 'different helper '+name)
        files[name] = expected
    for name in ('replay.rs', 'scenario.mjs', 'archive.mjs', 'check.py', 'tip.mjs',
                 'package.json', 'package-lock.json', 'pins.json'):
        file = HERE/name
        files[str(file.relative_to(POOL))] = digest(file)
    return files


def snapshot(work):
    # Only the canonical book and workflow sources covered by the final build.
    for name, expected in recorded().items():
        dest = work/name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(FROZEN/name, dest)
        require(digest(dest) == expected, 'different frozen source '+name)
    audit = work/'src/audit.rs'
    template = audit.read_text().rstrip()
    require(template.endswith('}') and 'fn reduce(' in template and 'fn take<' in template,
            'unexpected auditor test module')
    audit.write_text(template[:-1] + (HERE/'replay.rs').read_text() + '\n}\n')


def check_installed(report, pre):
    require(report['status'] == 'PASS' and len(report['stages']) == 1, 'incomplete KEEP')
    stage = report['stages'][0]
    require(stage['step'] == 1 and stage['verified'] is True, 'unverified KEEP')
    require([report['baseline']['sha256'], stage['candidate']['sha256']] == PINS['manifests'],
            'different installed manifests')
    require(report['scenario']['sha256'] == digest(HERE/'scenario.mjs'), 'changed installed scenario')
    require(pre == stage['preflight'] and pre['status'] == 'compiler-policy-match', 'preflight mismatch')
    require([pre[k]['wasm_sha256'] for k in ('baseline', 'candidate')] == PINS['images'],
            'different installed images')
    result = re.fullmatch(SCOPE.format(r'(\d+)', r'(\d+)').replace('.', r'\.'), stage['check'])
    require(result is not None, 'incomplete verification')
    pages, records = map(int, result.groups())
    require(32842 < records < 33000 and pages == (records + 7)//8, 'inconsistent record count')
    return pages, records


def run():
    OUT.mkdir(exist_ok=True)
    before = inputs()
    start = time.monotonic()
    evidence = Path(tempfile.mkdtemp(dir=OUT, prefix='run-'))
    print('Evidence', evidence, flush=True)
    with tempfile.TemporaryDirectory(dir=OUT, prefix='private-') as name:
        work = Path(name)
        snapshot(work)
        env = dict(os.environ, RANGESWAP_CONTINUED_ROWS='32767', RANGESWAP_AUDIT_DIR=name,
                   RANGESWAP_NEW_WASM=PINS['images'][1], CARGO_TARGET_DIR=str(OUT/'native'),
                   RUST_BACKTRACE='0')
        pair = ['--baseline', OLD, '--candidate', NEW]
        pre = subprocess.run(['cdk-rsx','upgrade','preflight',*pair], cwd=HERE, env=env,
                             capture_output=True, text=True, check=True)
        require(json.loads(pre.stdout)['status'] == 'compiler-policy-match', 'preflight')
        (evidence/'preflight.json').write_text(pre.stdout)
        cmd = ['cdk-rsx','upgrade','rehearse',*pair,'--scenario',HERE/'scenario.mjs',
               '--output',work/'keep.json']
        with subprocess.Popen(cmd, cwd=HERE, env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True, bufsize=1) as proc:
            for line in proc.stdout:
                if line.strip().startswith(('accepted:', 'archive progress ', 'continued control ')):
                    print(line.strip(), flush=True)
                elif location := re.search(r'/([a-z-]+\.mjs:\d+:\d+)', line):
                    print('Fixture location', location[1], flush=True)
            require(proc.wait() == 0, 'local KEEP failed')
        report = json.loads((work/'keep.json').read_text())
        pages, records = check_installed(report, json.loads(pre.stdout))
        saved = work/'records.bin'
        require(stat.S_IMODE(saved.stat().st_mode) == 0o600 and saved.stat().st_size < 128*1024*1024,
                'private exchange permissions or size')
        encrypted = list((work/'archive').iterdir())
        require(len(encrypted) == pages+3 and all(stat.S_IMODE(f.stat().st_mode) == 0o600
                for f in encrypted), 'encrypted archive inventory')
        print('Archive verified', pages, records, round(time.monotonic()-start,1), flush=True)
        native = subprocess.run(['cargo','test','--offline','--locked','--lib',
                                 'book::audit::tests::renewal_history','--','--exact','--nocapture'],
                                cwd=work, env=env, capture_output=True, text=True)
        if native.returncode:
            for line in native.stderr.splitlines():
                if 'panicked at src/' in line or ' --> src/' in line:
                    print('Native location', line.split('src/')[-1].split(' ')[0][:75], flush=True)
        expected = NATIVE.format(records)
        require(native.returncode == 0 and 'test result: ok. 1 passed' in native.stdout and
                expected in native.stderr, 'native projection failed')
        require(before == inputs(), 'input changed during rehearsal')
        print(expected, flush=True)
        shutil.copyfile(work/'keep.json', evidence/'keep.json')
        result = dict(status='PASS', seconds=round(time.monotonic()-start,1), native=expected,
                      records=records, pages=pages, encryptedObjects=len(encrypted),
                      keep=digest(evidence/'keep.json'), inputs=before)
    require(not work.exists(), 'incomplete cleanup')
    result['exchangeRemoved'] = True
    (evidence/'replay.json').write_text(json.dumps(result, indent=2)+'\n')
    print('Completed', evidence, flush=True)


if __name__ == '__main__':
    run()

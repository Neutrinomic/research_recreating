"""Exercise the cleanup command against tiny disposable fixtures, never real runs."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest


def fixture(root):
    root.mkdir(exist_ok=True, parents=True)
    job = Path(tempfile.mkdtemp(prefix='trap.', dir=root))
    cache = job / 'probe/target'
    releases = runpy.run_path(str(Path(__file__).with_name('clean-probes.py')))['RELEASES']
    for name in releases:
        folder = cache / name
        (folder / 'build').mkdir(parents=True)
        (folder / 'build/object').write_bytes(b'compiled')
        for lock in ('.cargo-lock', '.cargo-build-lock', '.cargo-artifact-lock'):
            (folder / lock).touch()
    (cache / releases[1] / 'exchange.wasm').write_bytes(b'clean')
    (cache / '.cdk-rsx-build-locks').mkdir()
    (cache / '.cdk-rsx-build-locks/sdk.lock').touch()
    for role in ('trap', 'clean'):
        directory = job / 'probe/artifacts' / role
        (directory / '.cdk-rsx-build-locks').mkdir(parents=True)
        (directory / '.cdk-rsx-build-locks/sdk.lock').touch()
        outputs = {}
        for file in ('exchange.raw.wasm', 'exchange.wasm', 'exchange.wire.json'):
            path = directory / file
            path.write_bytes(role.encode())
            outputs[file] = hashlib.sha256(path.read_bytes()).hexdigest()
        manifest = directory / 'exchange.manifest.json'
        manifest.write_text(json.dumps(dict(package='exchange', wasmSha256=outputs['exchange.wasm'],
            outputs=[dict(path=str(directory / name), sha256=h) for name, h in outputs.items()])))
        outputs[manifest.name] = hashlib.sha256(manifest.read_bytes()).hexdigest()
        (directory / 'exchange.SHA256SUMS').write_text(''.join(f'{h}  {name}\n' for name, h in outputs.items()))
    return job


class CleanupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.root = base / 'exchange/target'
        self.tool = base / 'tools/clean-probes.py'
        self.tool.parent.mkdir()
        for name in (self.tool.name, Path(__file__).name):
            shutil.copyfile(Path(__file__).with_name(name), self.tool.with_name(name))

    def invoke(self, *args, success=True):
        result = subprocess.run([sys.executable, '-B', self.tool, *args], capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stderr

    def test_preview_skip_and_prune(self):
        self.assertIn('0 eligible', self.invoke())
        job = fixture(self.root)
        obj = job / 'probe/target/release/build/object'
        image = job / 'probe/artifacts/clean/exchange.wasm'
        self.assertIn('Skipped', self.invoke('--apply'))
        for p in (job, *job.glob('probe/artifacts/*'), *job.rglob('build')):
            os.utime(p, (1, 1))
        self.assertIn('Would clean', self.invoke())
        with (job / 'probe/target/release/.cargo-lock').open() as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertIn('Skipped', self.invoke('--apply'))
        image.write_bytes(b'wrong')
        self.assertIn('Skipped', self.invoke('--apply'))
        image.write_bytes(b'clean')
        link = obj.with_name('foreign')
        link.symlink_to(image)
        os.utime(obj.parent, (1, 1))
        self.assertIn('unsafe build tree', self.invoke('--apply'))
        link.unlink()
        os.utime(obj.parent, (1, 1))
        self.assertTrue(obj.is_file())
        self.assertIn('1 eligible', self.invoke('--apply'))
        self.assertFalse(any(job.rglob('build')))
        self.assertEqual(image.read_bytes(), b'clean')
        self.assertIn('0 eligible', self.invoke('--apply'))

    def test_automatic_cleanup_is_scoped_to_this_successful_run(self):
        runner = self.tool.with_name('example.py')
        runner.write_text('from test_clean_probes import fixture, Path\n'
                          'fixture(Path(__file__).parents[1] / "exchange/target")\n')
        runner_fail = self.tool.with_name('fail.py')
        runner_fail.write_text(runner.read_text() + 'raise RuntimeError("interrupted")\n')
        self.invoke('--run', runner_fail, success=False)
        failed, = self.root.iterdir()
        self.assertIn('1 eligible', self.invoke('--run', runner))
        self.assertEqual(len(list(failed.rglob('build'))), 4)
        self.assertEqual(len(list(self.root.rglob('build'))), 4)


if __name__ == '__main__':
    unittest.main()

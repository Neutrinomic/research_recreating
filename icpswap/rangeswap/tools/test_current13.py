"""Offline regression tests for the active-source comparison. No build commands."""
from hashlib import sha256
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest

verify = runpy.run_path(str(Path(__file__).with_name("verify_transactions.py")))


class WorkingTree(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.files = {}
        for file in ("src/lib.rs", "src/book/mod.rs", "design/payment.takt.json",
                     "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs"):
            path = self.root / file
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(file.encode())
            self.files[file] = sha256(path.read_bytes()).hexdigest()

    def check(self):
        verify["check_current"](self.files, self.root)

    def test_equal_and_unrelated(self):
        self.check()
        (self.root / "README.md").write_text("Local notes")
        self.check()

    def test_modified_input(self):
        for name in self.files:
            with self.subTest(name=name):
                path = self.root / name
                original = path.read_bytes()
                path.write_bytes(original + b" ")
                with self.assertRaises(ValueError):
                    self.check()
                path.write_bytes(original)

    def test_missing_and_new_source(self):
        extra = self.root / "src/book/new.rs"
        extra.write_text("extra")
        with self.assertRaises(ValueError):
            self.check()
        extra.unlink()
        (self.root / "src/book/mod.rs").unlink()
        with self.assertRaises(ValueError):
            self.check()

    def test_relinked_workflow_with_identical_bytes(self):
        workflow = self.root / "design/payment.takt.json"
        other = self.root / "elsewhere.json"
        workflow.rename(other)
        workflow.symlink_to(other)
        with self.assertRaises(ValueError):
            self.check()


if __name__ == "__main__":
    unittest.main()

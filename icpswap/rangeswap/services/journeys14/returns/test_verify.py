"""Negative controls use disposable report copies only."""
import json
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
MODULE = runpy.run_path(str(HERE / "verify.py"))


class ReportControls(unittest.TestCase):
    def test_invalid_claims(self):
        facts = json.loads((HERE / "evidence.json").read_bytes())
        prior = json.loads((MODULE["OLD"] / "evidence.json").read_bytes())
        (HERE / "target").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=HERE / "target") as tmp:
            copy = Path(tmp) / "copy"
            shutil.copytree(HERE / "reports" / "first", copy)

            def validate():
                return MODULE["inspect"](copy, prior, facts["pool"], facts["registry"])

            validate()
            for filename, original, changed in (
                ("recovery.json", facts["pool"]["wasm"], prior["pool"]),
                ("replacement.json", facts["registry"]["manifest"], facts["pool"]["manifest"]),
                ("consent.json", '"assertionsPassed": true', '"assertionsPassed": false'),
                ("recovery.log", "Verified official return after retirement", "skipped"),
                ("replacement.log", "3n 4n net each 96n", "4n 3n net each 96n"),
                ("replacement.log", "net each 97n", "net each 98n"),
                ("replacement.log", facts["replacement"], facts["retired"]),
            ):
                with self.subTest(filename=filename, original=original):
                    path = copy / filename
                    text = path.read_text()
                    self.assertEqual(text.count(original), 1)
                    path.write_text(text.replace(original, changed))
                    try:
                        with self.assertRaises(ValueError):
                            validate()
                    finally:
                        path.write_text(text)


if __name__ == "__main__":
    unittest.main()

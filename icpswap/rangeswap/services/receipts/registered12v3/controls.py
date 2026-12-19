"""Read stored scenarios, then ensure the verifier rejects altered copies in memory."""
import json
from pathlib import Path
import runpy
import unittest

DIR = Path(__file__).resolve().parent
verify = runpy.run_path(str(DIR.parents[2] / "tools/registered_ledgers12v3.py"))
check = verify["check"]
inputs = verify["inputs"]()


class BindingControls(unittest.TestCase):
    def setUp(self):
        self.row = json.loads((DIR / "target/receipts.json").read_bytes())
        self.log = (DIR / "target/receipts.log").read_text()
        check("receipts", self.row, self.log, inputs)

    def test_v2_secondary_peer(self):
        old = verify["OLD"] / "target/receipts.log"
        with self.assertRaisesRegex(ValueError, "strict registration"):
            check("receipts", self.row, old.read_text(), inputs)

    def test_v2_primary_artifact(self):
        old = verify["OLD"] / "target/route.json"
        row = json.loads((DIR / "target/route.json").read_bytes())
        row["artifact"] = json.loads(old.read_bytes())["artifact"]
        with self.assertRaisesRegex(ValueError, "artifact"):
            check("route", row, (DIR / "target/route.log").read_text(), inputs)

    def test_scenario(self):
        self.row["scenario"]["sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "scenario"):
            check("receipts", self.row, self.log, inputs)

    def test_artifact(self):
        self.row["artifact"]["sha256"] = verify["REG_PIN"]
        with self.assertRaisesRegex(ValueError, "artifact"):
            check("receipts", self.row, self.log, inputs)

    def test_installed_peer(self):
        self.row["installedWasmSha256"] = verify["REGISTRY"]
        with self.assertRaisesRegex(ValueError, "installed Wasm"):
            check("receipts", self.row, self.log, inputs)

    def test_archived_replay(self):
        changed = self.log.replace('"replay":false', '"replay":true')
        with self.assertRaisesRegex(ValueError, "certified recovery"):
            check("receipts", self.row, changed, inputs)

    def test_wrong_archive(self):
        changed = self.log.replace("Verified February archive", "Missing archive")
        with self.assertRaisesRegex(ValueError, "February archive"):
            check("receipts", self.row, changed, inputs)

    def test_double_registration(self):
        entry = next(line for line in self.log.splitlines() if line.startswith("REGISTERED_ICRC "))
        with self.assertRaisesRegex(ValueError, "REGISTERED_ICRC"):
            check("receipts", self.row, self.log + "\n" + entry, inputs)

    def test_duplicate_admission(self):
        row = json.loads((DIR / "target/route.json").read_bytes())
        log = (DIR / "target/route.log").read_text()
        check("route", row, log, inputs)
        with self.assertRaisesRegex(ValueError, "funding route"):
            check("route", row, log.replace('"retries":0', '"retries":1'), inputs)


if __name__ == "__main__":
    unittest.main()

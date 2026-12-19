"""Alter isolated copies of the local test results. Never edit retained data."""
import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parent))
import recheck as audit

FULL = audit.ROOT / "target/checked"


class EvidenceTest(unittest.TestCase):
    def test_population(self):
        record = audit.read(FULL/"upgrade_capacity.json")
        scenario = audit.ROOT/"test/capacity-keep.mjs"
        def validate(data):
            audit.check_run(data, scenario, "upgrade_capacity", audit.OLD)
        validate(record)
        for path, replacement in (
            (["pocketIc","sha256"], "other"),
            (["scenario","sha256"], "other"),
            (["baseline","sha256"], record["stages"][0]["candidate"]["sha256"]),
            (["stages",0,"candidate","sha256"], record["baseline"]["sha256"]),
            (["stages",0,"verified"], False),
            (["stages",0,"preflight","candidate","wasm_sha256"], "other"),
            (["stages",0,"preflight","status"], "unknown"),
        ):
            with self.subTest(path=path):
                data = copy.deepcopy(record)
                cursor = data
                for field in path[:-1]:
                    cursor = cursor[field]
                cursor[path[-1]] = replacement
                with self.assertRaises(ValueError):
                    validate(data)

    def test_outcomes(self):
        for case, key, expected in (
            ("upgrade_capacity","J19_KEEP_BASELINE",audit.BEFORE),
            ("upgrade_capacity","J19_KEEP_CANDIDATE",audit.AFTER),
            ("capacity","J19_CAPACITY",audit.FRESH),
            ("settlement","J19_SETTLEMENT",audit.FLOW),
            ("trace","FEE_RECEIVER_PEERS",audit.PEERS),
        ):
            lines = (FULL/(case+".log")).read_text().splitlines()
            audit.marker(lines,key,expected)
            for field in expected:
                with self.subTest(key=key,field=field):
                    altered = key+" "+json.dumps({**expected,field:None})
                    with self.assertRaises(ValueError):
                        audit.marker([altered],key,expected)
            with self.assertRaises(ValueError):
                audit.marker(lines+lines,key,expected)
            with self.assertRaises(ValueError):
                audit.marker([],key,expected)


if __name__ == "__main__":
    unittest.main()

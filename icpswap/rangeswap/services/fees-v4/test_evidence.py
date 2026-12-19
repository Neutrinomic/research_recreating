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
        record = audit.read(FULL/"upgrade_large.json")
        scenario = audit.ROOT/"test/large.mjs"
        def validate(data):
            audit.check_run(data, scenario, "upgrade_large", audit.OLD)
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
            ("upgrade_ring","J19_RING_SETTLED",audit.RING),
            ("upgrade_large","J19_EXIT",audit.EXIT),
            ("scan_race","J19_SCAN_RETRY",audit.RETRY),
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


    def test_revision_and_receipts(self):
        lines = (FULL/"upgrade_large.log").read_text().splitlines()
        audit.large(lines)
        for i,s in enumerate(lines):
            if not s.startswith("J19_"):
                continue
            with self.subTest(row=i):
                with self.assertRaises((ValueError,TypeError)):
                    audit.large(lines[:i]+lines[i+1:])
                with self.assertRaises((ValueError,TypeError)):
                    audit.large(lines[:i]+[s]+lines[i:])

    def test_wrong_rejection(self):
        data = audit.read(FULL/"upgrade_reject.json")
        for key,value in (("stableUnchanged",False),("verified",False),("rejection","unrelated error")):
            with self.subTest(field=key):
                altered=copy.deepcopy(data)
                altered["stages"][0][key]=value
                with self.assertRaises(ValueError):
                    audit.check_run(altered,audit.ROOT/"test/reject.mjs","upgrade_reject",audit.NEW)

    def test_wire_compatibility(self):
        before,after = [audit.read(d/"fees.wire.json") for d in (audit.OLD,audit.NEW)]
        a,b = [(d/"fees.wire.ts").read_bytes() for d in (audit.OLD,audit.NEW)]
        from verify_archive import wire
        self.assertEqual(wire(before,after,a,b),28)
        for m in after["methods"]:
            with self.subTest(method=m["name"]):
                altered=copy.deepcopy(after)
                next(row for row in altered["methods"] if row["name"]==m["name"])["responseBytes"]-=1
                with self.assertRaises(ValueError):
                    wire(before,altered,a,b)
        with self.assertRaises(ValueError):
            wire(before,after,a,b+b" ")

if __name__ == "__main__":
    unittest.main()

"""Alter only isolated copies of the retained RSX revenue proof evidence."""
from pathlib import Path
import json
import shutil
import sys
import tempfile

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root))
import models

base = root / "target/model-confirmed"


def check(path, change):
    with tempfile.TemporaryDirectory() as work:
        scratch = Path(work) / "copy"
        shutil.copytree(base, scratch)
        file = scratch / path
        old = file.read_text()
        bad = change(old)
        if old == bad:
            raise AssertionError("control did not change " + path)
        file.write_text(bad)
        try:
            models.check(scratch)
        except ValueError as exc:
            print("Rejected", path, exc)
            return
        raise AssertionError(path)


def alter(update, path="report.json"):
    def apply(old):
        row = json.loads(old)
        update(row)
        if row == json.loads(old):
            raise AssertionError("control did not change JSON in " + path)
        return json.dumps(row)
    check(path, apply)


if __name__ == "__main__":
    models.check(base)
    alter(lambda r: r.update(qualified=True))
    alter(lambda r: r.update(skipped=["revenue-Scope"]))
    alter(lambda r: r["inputs"].update({"proof/Revenue.tla": "0"*64}))
    alter(lambda r: r["inputs"].update({"proof/Revenue.smt2": "0"*64}))
    alter(lambda r: r["checks"][0].update(distinctStates=554))
    alter(lambda r: r["checks"][0]["witnesses"].pop())
    alter(lambda r: r["checks"][1].update(status="bounded"))
    alter(lambda r: r["checks"][3]["command"].append("--offline"))
    alter(lambda r: r["claims"][0].update(implementation="proved"))
    alter(lambda r: r["results"][0].update(distinctStates=554), "revenue/summary.json")
    check("report.json", lambda s: s.replace("{", '{"qualified":false,', 1))
    check("revenue/Safety.log", lambda s: s.replace("553 distinct states found", "552 distinct states found"))
    check("revenue/NeverZero.log", lambda s: s.replace("confirmed |-> TRUE", "confirmed |-> FALSE"))
    check("revenue-Direction/Safety.log", lambda s: s.replace("Invariant RevenueSafe", "Invariant Unrelated"))
    check("revenue-Rewind/Safety.cfg", lambda s: s.replace("Rewind", "OK"))
    print("Rejected 15 altered copies of revenue proof evidence.")

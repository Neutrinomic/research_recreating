"""Require the observed step relation to reject plausible wrong readings."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

steps, out = map(Path, sys.argv[1:])
report = json.loads((steps / "result.json").read_text())
raw = (steps / "projection.ndjson").read_bytes()
if (report.get("status") != "bounded" or not report["final"]
        or hashlib.sha256(raw).hexdigest() != report["projectionSha256"]):
    raise ValueError("missing or changed steps")
rows = [json.loads(line) for line in raw.splitlines()]
observed = [r for r in rows if r["phase"] == "installed"]
if len(observed) != 15 or any(stats["exclusions"] for stats in report["phases"].values()):
    raise ValueError("expected complete projected installed path")
law = Path("proof/council.smt2").read_text()
out.mkdir()
for op, field, wrong in [("File", 15, 3), ("Deadline", 15, 0), ("Scan", 6, 19), ("Support", 7, 19),
                         ("Early", 11, 1), ("Execute", 10, 3)]:
    sample = next(r for r in observed if r["mapping"]["operation"] == op
                  and (op not in ("File","Deadline") or r["row"]["kind"] == "commit"))
    before = sample["mapping"]["before"]
    after = sample["row"]["after"].copy()
    if after[field] == wrong:
        raise ValueError("control does not alter this reading")
    after[field] = wrong
    changed = "(Book " + " ".join(map(str, after)) + ")"
    query = law + f"""
(push)
(assert (Next {before} {op} {sample['mapping']['after']}))
(check-sat)
(pop)
(assert (Next {before} {op} {changed}))
(check-sat)
"""
    path = out / (op + ".smt2")
    path.write_text(query)
    result = subprocess.run(["z3", path], text=True, capture_output=True, timeout=15, check=True)
    if result.stdout.split() != ["sat", "unsat"]:
        raise ValueError("expected the original reading only to match " + op)
    print(op, "original matched and wrong field refused", field)

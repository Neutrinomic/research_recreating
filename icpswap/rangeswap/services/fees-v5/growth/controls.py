"""Verify the reader refuses altered measurement copies before loading any real trace."""
import json
from pathlib import Path
import runpy
import sys
import tempfile

here = Path(__file__).resolve().parent
reader = runpy.run_path(str(here / "check.py"))
original = Path(sys.argv[1]) / "v4-a/report.json"


def corrupt(area, key, value):
    with tempfile.TemporaryDirectory(prefix="growth-control-", dir=here.parent / "target") as folder:
        root = Path(folder)
        (root / "v4-a").mkdir()
        row = json.loads(original.read_text())
        obj = row
        for field in area:
            obj = obj[field]
        obj[key] = value
        (root / "v4-a/report.json").write_text(json.dumps(row))
        try:
            reader["audit"](root)
        except ValueError as failure:
            if "inconsistent measurement for" not in str(failure):
                raise
            return
        raise RuntimeError(f"reader accepted altered {key}")


for field in ("wasmSha256", "client", "manifest", "binaryHash", "registryHash", "scenario", "runner"):
    corrupt([], field, "0" * 64)
corrupt(["payment"], "paid", 9)
corrupt(["payment"], "replay", True)
corrupt(["snapshots", 1, "after"], "heap", 0)
corrupt(["samples", 0], "cycles", 1)
corrupt(["samples", 1], "elapsedMs", -1)
corrupt(["samples", 11], "refused", 0)
corrupt(["samples", 32], "task", "sync")
print("Rejected all 14 altered local measurements.")

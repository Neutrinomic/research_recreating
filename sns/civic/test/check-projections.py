"""Run additional finite designs with the same SDK model/control checks.

RSX 0.1.5 allows one design model per qualified claim. These projections
test other schedules and assumptions, with no additional qualification.
"""
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tomllib

cli, jar, directory = sys.argv[1:]
out = Path(directory).resolve()
source = Path("proof")
plan = source / "projections.toml"
checks = tomllib.loads(plan.read_text())["check"]
# The SDK resolves proof/verification.toml relative to its working directory.
proof = out / "source" / "proof"
proof.mkdir(parents=True, exist_ok=False)
shutil.copyfile(plan, proof / "verification.toml")
for path in source.iterdir():
    if path.suffix in (".cfg", ".tla"):
        shutil.copyfile(path, proof / path.name)

subprocess.run([cli, "proof", "check", "--design-only", "--tlc-jar", str(Path(jar).resolve()),
                "--out-dir", str(out / "design")], cwd=proof.parent, check=True)
result = json.loads((out / "design/report.json").read_text())
if result["status"] != "design-checked" or result["skipped"]:
    raise ValueError("incomplete projection run")
for spec, row in zip(checks, result["checks"], strict=True):
    if row["name"] != spec["name"] or row["kind"] != spec["kind"]:
        raise ValueError("unexpected projection check")
    if row["kind"] == "model":
        cmd = spec["command"]
        paths = [cmd[i + 1] for i, arg in enumerate(cmd) if arg == "--witness"]
        if (row["target"] != "ic" or "ICRules" not in row["loadedModules"] or
                row["witnesses"] != paths):
            raise ValueError("incomplete model or witnesses in " + row["name"])
        print(row["module"], row["distinctStates"], "states,", len(paths), "witnesses")
    elif row["kind"] != "control" or row["status"] != "fault-detected":
        raise ValueError("missing fault control " + row["name"])

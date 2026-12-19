"""Check the RecordedSafe projection for a full Takt queue and its control."""
import json
from pathlib import Path
import subprocess
import sys

cli, jar, directory = sys.argv[1:]
out = Path(directory)
out.mkdir()
witnesses = ["NeverFull", "NeverRefused", "NeverReadReleased", "NeverRecovered"]


def run(name, options, status, exit_code):
    path = out / name
    cmd = [
        cli, "model", "check", "--target", "ic", "--model", "proof/Queue.tla",
        "--tlc-jar", jar, "--out-dir", str(path), *options,
    ]
    completed = subprocess.run(cmd, timeout=120)
    report = json.loads((path / "summary.json").read_text())
    if not (
        completed.returncode == exit_code
        and report["status"] == status
        and report["target"] == "ic"
        and report["module"] == "Queue"
        and "ICRules" in report["loadedModules"]
        and report["invariants"] == ["RecordedSafe"]
    ):
        raise ValueError(f"{name} did not produce the required Queue result")
    return report


positive = run("admission", [arg for w in witnesses for arg in ("--witness", w)], "bounded", 0)
safety, *paths = positive["results"]
if (safety["case"] != "Safety" or safety["outcome"] != "bounded"
        or safety["distinctStates"] <= 1 or safety["queuedAtExit"] != 0
        or [row["case"] for row in paths] != witnesses
        or not all(row["outcome"] == "witness" and row["actions"] for row in paths)):
    raise ValueError("incomplete search or missing queue witnesses")
fault = run("fault", ["--config", "proof/QueueFault.cfg"], "refuted", 1)
failure = fault["counterexample"]
if (failure["initial"] or failure["invariant"] != "RecordedSafe"
        or failure["actions"] != ["Submit", "Submit", "Submit"]
        or 'event = "Trap"' not in (out / "fault" / "Safety.log").read_text()):
    raise ValueError("fault did not trap when the third payment met the full queue")
print("Checked admission, typed refusal, read release and recovery. The third admission trapped in the control.")

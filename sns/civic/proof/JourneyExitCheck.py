"""Check the temporal exit model separately from finite release evidence."""
import json
from pathlib import Path
import subprocess
import sys

cli, jar, directory = sys.argv[1:]
out = Path(directory)
out.mkdir()
witnesses = [
    "NeverRestarted", "NeverWaiting", "NeverUncertainFee",
    "NeverSmallReturn", "NeverLargeReturn",
]


def run(name, temporal=True):
    path = out / name
    control = name != "progress"
    options = (["--config", f"proof/JourneyExit{name}.cfg"] if control else
               [arg for witness in witnesses for arg in ("--witness", witness)])
    result = subprocess.run([
        cli, "model", "check", "--target", "ic", "--model", "proof/JourneyExit.tla",
        "--tlc-jar", jar, "--out-dir", str(path), *options,
    ], timeout=120)
    report = json.loads((path / "summary.json").read_text())
    if not (
        result.returncode == (1 if control else 0)
        and report["status"] == ("refuted" if control else "bounded")
        and report["target"] == "ic" and report["module"] == "JourneyExit"
        and "ICRules" in report["loadedModules"]
        and report["invariants"] == ["JourneyExitOpen"]
        and report["properties"] == (["EventuallyRefunded"] if temporal else [])
    ):
        raise ValueError(f"{name} produced the wrong model result")
    return report


positive = run("progress")
search, *paths = positive["results"]
if (search["case"] != "Safety" or search["outcome"] != "bounded"
        or search["distinctStates"] <= 1 or search["queuedAtExit"] != 0
        or [row["case"] for row in paths] != witnesses
        or not all(row["outcome"] == "witness" and row["actions"] for row in paths)):
    raise ValueError("incomplete search or missing exit witnesses")

for name, phase in [("VotingMinimum", "Unlocked"), ("BusyPair", "Paired")]:
    failure = run(name, temporal=False)["counterexample"]
    last = (out / name / "Safety.log").read_text().rsplit("State ", 1)[-1]
    if (failure["initial"] or failure["invariant"] != "JourneyExitOpen"
            or f'phase = "{phase}"' not in last or 'proposal = "Rejected"' not in last
            or (name == "VotingMinimum" and "initial = 100000" not in last)
            or (name == "BusyPair" and "treasury = 9999" not in last)):
        raise ValueError(f"{name} did not strand the expected withdrawal")

# A permanent lack of receipt evidence can prevent progress even when
# the implementation has a legal continuation. Require the exact cycle.
failure = run("NoEvidence")["counterexample"]
log = (out / "NoEvidence" / "Safety.log").read_text()
cycle = log.rsplit(f'State {failure["cycleStart"]}:', 1)[-1]
if (failure["properties"] != ["EventuallyRefunded"] or not failure["stutter"]
        or failure["actions"][-1] != "Transfer" or 'phase = "FeesSent"' not in cycle
        or "treasury = 9999" not in cycle or "debt = 10000" not in cycle):
    raise ValueError("missing receipt did not produce the expected fee-payment cycle")
print(f'Exit progress checked in {search["distinctStates"]} states under weak fairness. '
      'Both blocked withdrawals and the missing receipt cycle reproduced.')

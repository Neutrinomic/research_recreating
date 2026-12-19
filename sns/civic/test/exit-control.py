"""Check the installed exit monitor rejects altered authority, balances, fees and reservations."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

run, out, jar = map(Path, sys.argv[1:])
trace = json.loads((run / "report.json").read_text())["workflowTrace"]
rows = trace["observations"]["checkpoints"]
if trace["status"] != "matched" or [r["step"] for r in rows] != ["Transfer", "Done"]:
    raise ValueError("the installed recovery must match first")
if rows[0]["withdrawing"] is not True or rows[1]["gain"] != 1_599_990_000:
    raise ValueError("unexpected installed withdrawal")
for name, changed in (
    ("early", "IF i = 1 THEN [TraceSamples[i] EXCEPT !.withdrawing = FALSE] ELSE TraceSamples[i]"),
    ("fee", "IF i = 1 THEN [TraceSamples[i] EXCEPT !.assessed = @ + 1] ELSE TraceSamples[i]"),
    ("history", "IF i = 1 THEN [TraceSamples[i] EXCEPT !.fundsReserved = 0] ELSE TraceSamples[i]"),
    ("short", "IF i = 2 THEN [TraceSamples[i] EXCEPT !.gain = @ - 1] ELSE TraceSamples[i]"),
):
    directory = out / name
    shutil.copytree(run / "trace-model", directory)
    monitor = directory / "WorkflowTrace.tla"
    source = monitor.read_text()
    guard = "Matches(TraceSamples[i])"
    if source.count(guard) != 1:
        raise ValueError("SDK monitor changed, review the control")
    monitor.write_text(source.replace(guard, f"Matches({changed})"))
    result = subprocess.run(
        ["java", "-XX:+UseParallelGC", "-cp", str(jar.resolve()), "tlc2.TLC",
         "-workers", "2", "WorkflowTrace"],
        cwd=directory, capture_output=True, timeout=120, text=True,
    )
    log = result.stdout + result.stderr
    (directory / "control.log").write_text(log)
    if result.returncode or "Model checking completed. No error has been found." not in log:
        raise ValueError("incomplete search or matched altered payout " + name)
    print("No matching path for altered payout", name)

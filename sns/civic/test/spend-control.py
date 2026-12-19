"""Reject the same grant trace with its unresolved hold released on expiry."""
from pathlib import Path
import json
import shutil
import subprocess
import sys

run, out, jar = map(Path, sys.argv[1:])
trace = json.loads((run / "report.json").read_text())["workflowTrace"]
if trace["status"] != "matched":
    raise ValueError("the original installed path must match")
rows = trace["observations"]["checkpoints"]
if [row["step"] for row in rows] != ["MissingReply", "ExpiredHold", "Accounted"]:
    raise ValueError("review the grant checkpoint mapping")
if not rows[1]["expired"] or rows[1]["receipt"] or rows[1]["reserved"] != 1:
    raise ValueError("expected an expired unresolved hold")

shutil.copytree(run / "trace-model", out)
monitor = out / "WorkflowTrace.tla"
source = monitor.read_text()
before = "Matches(TraceSamples[i])"
after = "Matches(IF i = 2 THEN [TraceSamples[i] EXCEPT !.reserved = 0] ELSE TraceSamples[i])"
if source.count(before) != 1:
    raise ValueError("review the generated monitor")
monitor.write_text(source.replace(before, after))
result = subprocess.run(
    ["java", "-XX:+UseParallelGC", "-cp", str(jar.resolve()), "tlc2.TLC", "-workers", "2", "WorkflowTrace"],
    cwd=out, capture_output=True, timeout=120, text=True,
)
log = result.stdout + result.stderr
(out / "control.log").write_text(log)
if result.returncode or "Model checking completed. No error has been found." not in log:
    raise ValueError("incomplete search or early release matched a path")
print("No path matches the installed checkpoints with the unresolved hold released on expiry.")

"""A supplied observation without buyer registration must be impossible."""
from pathlib import Path
import json
import shutil
import subprocess
import sys

run, out, jar = map(Path, sys.argv[1:])
report = json.loads((run / "report.json").read_text())
trace = report["workflowTrace"]
if trace["status"] != "matched":
    raise ValueError("control requires the original matched installed path")
rows = trace["observations"]["checkpoints"]
if [row["step"] for row in rows] != ["Fund", "Collect", "Done"] or rows[1]["registered"] is not True:
    raise ValueError("missing observed authorization before collection")

# Keep the verified build, report, observations and generated model intact.
# Perturb the register bit on only the second sample in a fresh monitor.
shutil.copytree(run / "trace-model", out)
monitor = out / "WorkflowTrace.tla"
source = monitor.read_text()
before = "Matches(TraceSamples[i])"
after = "Matches(IF i = 2 THEN [TraceSamples[i] EXCEPT !.registered = FALSE] ELSE TraceSamples[i])"
if source.count(before) != 1:
    raise ValueError("SDK monitor changed, review the control")
monitor.write_text(source.replace(before, after))
result = subprocess.run(
    ["java", "-XX:+UseParallelGC", "-cp", str(jar.resolve()), "tlc2.TLC", "-workers", "2", "WorkflowTrace"],
    cwd=out, capture_output=True, timeout=120, text=True,
)
log = result.stdout + result.stderr
(out / "control.log").write_text(log)
if result.returncode or "Model checking completed. No error has been found." not in log:
    raise ValueError("incomplete search or a path matched the unregistered sweep")
print("No path matches the installed checkpoints with the registration removed before collection.")

"""An application already running the successor still needs an install permit."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

run, out, jar = map(Path, sys.argv[1:])
trace = json.loads((run / 'report.json').read_text())['workflowTrace']
rows = trace['observations']['checkpoints']
if trace['status'] != 'matched' or [row['step'] for row in rows] != ['Pausing', 'Sent', 'Installed', 'Done']:
    raise ValueError('control needs all four installed checkpoints')
if not rows[2]['permitted'] or not rows[2]['newRelease'] or rows[2]['confirmed']:
    raise ValueError('missing installed but unconfirmed release')

# Change only the permit bit in the third observation. The Rechain
# authorization of the second observation cannot disappear after the install.
shutil.copytree(run / 'trace-model', out)
monitor = out / 'WorkflowTrace.tla'
source = monitor.read_text()
pattern = 'Matches(TraceSamples[i])'
perturbed = 'Matches(IF i = 3 THEN [TraceSamples[i] EXCEPT !.permitted = FALSE] ELSE TraceSamples[i])'
if source.count(pattern) != 1:
    raise ValueError('SDK monitor changed, review the control')
monitor.write_text(source.replace(pattern, perturbed))
result = subprocess.run(
    ['java', '-XX:+UseParallelGC', '-cp', str(jar.resolve()), 'tlc2.TLC', '-workers', '2', 'WorkflowTrace'],
    cwd=out, capture_output=True, timeout=120, text=True,
)
log = result.stdout + result.stderr
(out / 'control.log').write_text(log)
if result.returncode or 'Model checking completed. No error has been found.' not in log:
    raise ValueError('incomplete search or installation matched without authorization')
print('No path matches an installed successor with the prior permit removed.')

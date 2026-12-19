"""Reject return traces that contradict the installed authorization or receipt."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

run, out, jar = map(Path, sys.argv[1:])
report = json.loads((run / 'report.json').read_text())
trace = report['workflowTrace']
rows = trace['observations']['checkpoints']
if (report['workflow']['id'] != 'civic.return_app' or trace['status'] != 'matched'
        or [r['step'] for r in rows] != ['Reserved', 'Transferred', 'Returned']
        or not rows[0]['rootHeld'] or not rows[1]['restored'] or rows[1]['finished']
        or not rows[1]['aborted'] or not rows[1]['started'] or not rows[2]['finished']):
    raise ValueError('control requires an authorized return and a complete installed trace')

# The SDK checks existence by finding a violation of TraceIncomplete.
# If even one path matches a mutant, TLC reports that violation and fails.
controls = {
    'early': (1, '!.rootHeld = FALSE, !.restored = TRUE'),
    'noabort': (2, '!.aborted = FALSE'),
    'nostart': (2, '!.started = FALSE'),
    'pending': (3, '!.finished = FALSE, !.returned = FALSE, !.records = 4, !.reserved = 1'),
}
for name, (step, change) in controls.items():
    directory = out / name
    shutil.copytree(run / 'trace-model', directory)
    monitor = directory / 'WorkflowTrace.tla'
    source = monitor.read_text()
    pattern = 'Matches(TraceSamples[i])'
    if source.count(pattern) != 1:
        raise ValueError('SDK monitor changed, review the control')
    mutated = f'Matches(IF i = {step} THEN [TraceSamples[i] EXCEPT {change}] ELSE TraceSamples[i])'
    monitor.write_text(source.replace(pattern, mutated))
    result = subprocess.run(
        ['java', '-XX:+UseParallelGC', '-cp', str(jar.resolve()), 'tlc2.TLC',
         '-workers', '2', 'WorkflowTrace'],
        cwd=directory, capture_output=True, timeout=120, text=True,
    )
    log = result.stdout + result.stderr
    (directory / 'control.log').write_text(log)
    if result.returncode or 'Model checking completed. No error has been found.' not in log:
        raise ValueError(f'{name} matched or TLC failed to complete')
    print(f'{name} excluded from every bounded path')

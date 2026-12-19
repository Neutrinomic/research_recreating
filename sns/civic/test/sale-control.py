"""Require the SDK monitor to reject a switched allocation and a mixed history."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

live, abort, out, jar = map(Path, sys.argv[1:])
out.mkdir()


def trace(directory, expected):
    report = json.loads((directory / 'report.json').read_text())
    path = report['workflowTrace']
    rows = path['observations']['checkpoints']
    if path['status'] != 'matched' or [row['step'] for row in rows] != ['Transfer', 'Done']:
        raise ValueError(f'no matched refund path in {directory}')
    if any(row['sale'] != expected for row in rows):
        raise ValueError('wrong sale outcome for the mapping control')
    return rows


def reject(label, replacement):
    destination = out / label
    shutil.copytree(live / 'trace-model', destination)
    monitor = destination / 'WorkflowTrace.tla'
    original = monitor.read_text()
    before = 'Matches(TraceSamples[i])'
    if original.count(before) != 1:
        raise ValueError('SDK monitor changed')
    after = f'Matches(IF i = 2 THEN {replacement} ELSE TraceSamples[i])'
    monitor.write_text(original.replace(before, after))
    process = subprocess.run(
        ['java', '-XX:+UseParallelGC', '-cp', str(jar.resolve()), 'tlc2.TLC',
         '-workers', '2', 'WorkflowTrace'],
        capture_output=True, timeout=120, cwd=destination, text=True,
    )
    log = process.stdout + process.stderr
    (destination / 'control.log').write_text(log)
    if process.returncode or 'Model checking completed. No error has been found.' not in log:
        raise ValueError(f'{label} matched or TLC did not complete')
    print(f'{label} has no matching path')


success = trace(live, 'Live')
failure = trace(abort, 'Aborted')
if success[1]['n1'] == success[1]['n5']:
    raise ValueError('this control requires unequal stake allocations')
# Preserve the exact aggregate. Relabeling two holders must still be rejected.
reject('switched', '[TraceSamples[i] EXCEPT !.n1 = TraceSamples[i].n5, !.n5 = TraceSamples[i].n1]')
# Both samples matched individually. A live reserve followed by an aborted
# receipt must not match. Copy only scalar observations into a fresh record.
terminal = {**failure[1], 'execution': success[0]['execution']}
fields = ', '.join(f'{name} |-> {json.dumps(value).upper() if isinstance(value, bool) else json.dumps(value)}'
                   for name, value in terminal.items())
reject('mixed', '[' + fields + ']')

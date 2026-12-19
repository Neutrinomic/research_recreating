"""Recompute the activity arithmetic transcript with the local Z3 executable."""
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
EXPECTED = {
    f'{kind}{i:02}': result
    for kind, n, result in [('P', 46, 'unsat'), ('W', 11, 'sat'), ('C', 20, 'sat')]
    for i in range(1, n + 1)
}


def verify(text):
    lines = text.splitlines()
    if len(lines) != 2 * len(EXPECTED):
        raise ValueError('incomplete or excess solver output')
    pending = dict(EXPECTED)
    for name, result in zip(lines[::2], lines[1::2]):
        label, _, title = name.partition(' ')
        if not title or pending.pop(label, None) != result:
            raise ValueError('unexpected label or result ' + label)
    if pending:
        raise ValueError('missing labels')


def main():
    run = subprocess.run(['z3', 'Activity.smt2'], cwd=HERE, text=True,
                         capture_output=True, check=True, timeout=60)
    if run.stderr:
        raise ValueError('unexpected Z3 diagnostic')
    verify(run.stdout)
    if run.stdout != (HERE / 'results.txt').read_text():
        raise ValueError('saved transcript differs')
    for fault in [run.stdout.replace('unsat', 'unknown', 1),
                  run.stdout.replace('unsat', 'sat', 1),
                  run.stdout.replace('P02 ', 'P01 ', 1),
                  run.stdout.rsplit('\n', 3)[0]]:
        try:
            verify(fault)
        except ValueError:
            continue
        raise ValueError('altered transcript accepted')
    print('Z3 matched 46 safety obligations, 11 witnesses and 20 fault controls.')
    print('Rejected unknown, reversed, duplicated and truncated results.')


if __name__ == '__main__':
    main()

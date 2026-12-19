"""Recompute the bounded graph and full-width integer proof locally."""
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
EXPECTED = {
    f'{kind}{i:02}': value
    for kind, count, value in [('P', 20, 'unsat'), ('W', 16, 'sat'), ('C', 12, 'sat')]
    for i in range(1, count + 1)
}


def verify(text):
    lines = text.splitlines()
    if len(lines) != 2 * len(EXPECTED):
        raise ValueError('incomplete or excess solver results')
    pending = dict(EXPECTED)
    for name, result in zip(lines[::2], lines[1::2]):
        label, _, title = name.partition(' ')
        if not title or pending.pop(label, None) != result:
            raise ValueError('unexpected label or result ' + label)


def main():
    run = subprocess.run(['z3', 'Rotation.smt2'], cwd=HERE, capture_output=True,
                         check=True, text=True, timeout=60)
    if run.stderr:
        raise ValueError('unexpected solver diagnostic')
    verify(run.stdout)
    if run.stdout != (HERE / 'results.txt').read_text():
        raise ValueError('saved transcript differs')
    for fault in [run.stdout.replace('unsat', 'unknown', 1),
                  run.stdout.replace('unsat', 'sat', 1),
                  run.stdout.replace('W01 ', 'W02 ', 1),
                  run.stdout.rsplit('\n', 3)[0]]:
        try:
            verify(fault)
        except ValueError:
            continue
        raise ValueError('altered transcript accepted')
    print('Z3 matched 20 safety obligations, all 15 histories, the u64 edge and 12 controls.')
    print('Unknown, reversed, duplicated and truncated results refused.')


if __name__ == '__main__':
    main()

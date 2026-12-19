"""Recompute the finite arithmetic certificate and reject incomplete solver output."""
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
EXPECTED = {f'{kind}{i:02}': value for kind,count,value in
            [('S',50,'unsat'), ('W',8,'sat'), ('C',20,'sat')] for i in range(1,count+1)}


def verify(text):
    lines = text.splitlines()
    if len(lines) != 2 * len(EXPECTED):
        raise ValueError('incomplete or excess solver output')
    pending = dict(EXPECTED)
    for name,value in zip(lines[::2],lines[1::2]):
        label = name.split(' ',1)[0]
        if not re.fullmatch('[SWC][0-9]{2}',label) or pending.pop(label,None) != value:
            raise ValueError('unexpected label or result '+label)
    if pending:
        raise ValueError('missing labels')


def main():
    run = subprocess.run(['z3','Routes.smt2'],cwd=HERE,text=True,capture_output=True,check=True)
    if run.stderr:
        raise ValueError('Z3 diagnostic')
    verify(run.stdout)
    if run.stdout != (HERE/'results.txt').read_text():
        raise ValueError('the saved transcript differs')
    for fault in [run.stdout.replace('unsat','unknown',1),
                  run.stdout.replace('unsat','sat',1),
                  run.stdout.replace('C02 ','C01 ',1),
                  run.stdout.rsplit('\n',3)[0]]:
        try:
            verify(fault)
        except ValueError:
            continue
        raise ValueError('altered transcript accepted')
    print('Z3 matched 50 safety obligations, 8 witnesses and 20 fault controls.')
    print('Rejected unknown, reversed, duplicated and truncated results.')


if __name__ == '__main__':
    main()

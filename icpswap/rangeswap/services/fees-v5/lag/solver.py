"""Match every label and result against the reviewed ledger of timing cases."""
from pathlib import Path
from subprocess import run


def check(output):
    expected = Path("proof/expected.txt").read_bytes()
    if output != expected:
        raise ValueError("solver transcript differs")
    rows = expected.decode().splitlines()
    labels = [r.split()[0] for r in rows[::2]]
    if labels != [f"{k}{i:02}" for k,n in [("S",6),("W",3),("F",3)] for i in range(1,n+1)]:
        raise ValueError("solver labels")
    if rows[1::2] != ["unsat"]*6 + ["sat"]*6:
        raise ValueError("solver outcomes")


if __name__ == "__main__":
    result = run(["z3", "-smt2", "proof/Lag.smt2"], timeout=25, capture_output=True, check=True)
    if result.stderr:
        raise ValueError(result.stderr)
    check(result.stdout)
    for broken in (result.stdout.replace(b"unsat", b"sat", 1), result.stdout[:-4],
                   result.stdout.replace(b"sat", b"unknown", 1)):
        try:
            check(broken)
        except ValueError:
            continue
        raise AssertionError("altered proof admitted")
    print(result.stdout.decode(),end="")

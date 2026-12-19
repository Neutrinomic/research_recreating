"""Require each local timestamp obligation and each deliberate fault to match."""
from hashlib import sha256
from pathlib import Path
from shutil import which
from subprocess import run


OBLIGATIONS = (
    "positive representable timer delay",
    "disable and overflow",
    "preserve an earlier pending timer including dispatch",
    "start advances a later timer",
    "rearm skips every missed interval",
    "exact swap bound",
    "daily due and saturation",
    "manual work consumes the prior deadline without rearming",
)
CONTROLS = (
    "interval replays late",
    "forgetting pending postpones work",
    "wrapping a minute can schedule the past",
)


def check(lines):
    expected = []
    for label in OBLIGATIONS:
        expected.extend((label, "unsat"))
    for label in CONTROLS:
        expected.extend((label, "sat"))
    if lines != expected:
        raise ValueError(f"Unexpected Z3 wake results {lines!r}")


if __name__ == "__main__":
    solver = Path(which("z3") or "").resolve(strict=True)
    model = Path(__file__).with_name("Wake.smt2")
    result = run([solver, "-smt2", model], check=True, timeout=30,
                 capture_output=True, text=True)
    if result.stderr:
        raise ValueError(result.stderr)
    check(result.stdout.splitlines())
    print("Z3 SHA-256", sha256(solver.read_bytes()).hexdigest())
    print(result.stdout.strip())

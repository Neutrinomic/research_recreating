"""Check the L0 fill relation and a conservation-preserving fee allocation error."""
import argparse
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
OBLIGATIONS = {
    "initial": "sat",
    "initialStep": "sat",
    "base": "unsat",
    "enabled": "sat",
    "inputCoverage": "unsat",
    "expectedSuccessor": "unsat",
    "preservation": "unsat",
    "guarantee:ExactAllocation": "unsat",
    "guarantee:RefusalFrame": "unsat",
    "consequence": "unsat",
    "cover:initial:Worked": "sat",
    "cover:initial:ShortByOne": "sat",
    "cover:initial:SellTaker": "sat",
    "path:Odd,Odd": "sat",
}
FAULTS = {"expectedSuccessor": "sat", "guarantee:ExactAllocation": "sat", "path:Odd,Odd": "unsat"}


def validate(data, expected_failures):
    """Require every obligation exactly once, including successful controls."""
    rows = {r["name"]: r for r in data["results"]}
    if len(rows) != len(data["results"]) or rows.keys() != OBLIGATIONS.keys():
        raise ValueError(f"Duplicate or changed obligations. Changes: {rows.keys() ^ OBLIGATIONS.keys()}")
    if data["status"] != ("refuted" if expected_failures else "inductive"):
        raise ValueError(f"Unexpected settlement status {data['status']}")
    for name, expected in OBLIGATIONS.items():
        result = rows[name]
        actual = expected_failures.get(name, expected)
        if (result["expected"] != expected or result["actual"] != actual
                or result["passed"] is not (expected == actual)):
            raise ValueError(f"{name} must expect {expected} and return {actual}")


def run(output, module, expected_failures):
    command = [
        "cdk-rsx", "model", "induct", "--target", "portable",
        "--module", HERE / module, "--model", HERE / "Settlement.smt2",
        "--enabled", "Enabled", "--successor", "Expected",
        "--guarantee", "ExactAllocation", "--guarantee", "RefusalFrame",
        "--cover", "Worked", "--cover", "ShortByOne", "--cover", "SellTaker",
        "--path", "Odd,Odd", "--out-dir", output,
    ]
    process = subprocess.run(command, capture_output=True, text=True)
    report = output / "result.json"
    if not report.is_file():
        raise SystemExit(process.stdout + process.stderr)
    data = json.loads(report.read_text())
    try:
        validate(data, expected_failures)
        if process.returncode != (1 if expected_failures else 0):
            raise ValueError(f"Unexpected exit code {process.returncode}")
    except (KeyError, ValueError) as error:
        raise SystemExit(f"{module}: {error}. See {report}\n{process.stdout}{process.stderr}") from error
    print(f"{module} matched the expected {data['status']} result. See {report}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="New directory for both solver reports")
    destination = parser.parse_args().out.resolve()
    destination.mkdir(parents=True)
    run(destination / "settlement", "VaultFloor.smt2", {})
    run(destination / "control", "VaultCeiling.smt2", FAULTS)

"""Run the independent integer proof suites and preserve replayable solver queries."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess


def run(model_file, scope, proofs, witnesses, controls):
    parser = argparse.ArgumentParser(description=scope)
    parser.add_argument("out", type=Path, help="Fresh report directory")
    out = parser.parse_args().out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    version = subprocess.check_output(["z3", "-version"], text=True).strip()
    if version.split()[:3] != ["Z3", "version", "4.15.4"]:
        raise SystemExit(f"Expected Z3 4.15.4, found {version}")
    model = model_file.read_text()
    results = []
    for kind, cases, expected in [
        ("proof", proofs, "unsat"),
        ("witness", witnesses, "sat"),
        ("control", controls, "sat"),
    ]:
        for name, assertion in cases.items():
            source = out / f"{name}.smt2"
            source.write_text(f"{model}\n(assert (and domain {assertion}))\n(check-sat)\n")
            run = subprocess.run(["z3", "-T:20", source], capture_output=True, text=True)
            actual = run.stdout.strip()
            (out / f"{name}.txt").write_text(run.stdout + run.stderr)
            passed = run.returncode == 0 and not run.stderr and actual == expected
            results.append(dict(name=name, kind=kind, expected=expected, actual=actual,
                                passed=passed, query=source.name))
    failed = [r["name"] for r in results if not r["passed"]]
    report = dict(solver=version, scope=scope, passed=not failed,
                  model_sha256=hashlib.sha256(model.encode()).hexdigest(), results=results)
    (out / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
    if failed:
        raise SystemExit(f"Unexpected result for {failed}. See {out / 'summary.json'}")
    print(f"Passed {len(proofs)} proofs, {len(witnesses)} witnesses and "
          f"{len(controls)} controls. See {out / 'summary.json'}")

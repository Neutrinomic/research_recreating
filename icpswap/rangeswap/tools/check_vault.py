"""Reproduce the two-owner custody induction and a reachable reservation fault."""

from hashlib import sha256
import json
from pathlib import Path
import subprocess
from tempfile import mkdtemp

ROOT = Path(__file__).resolve().parents[1]
CLI = "cdk-rsx-cli 0.1.5"
SOLVER = "Z3 version 4.15.4 - 64 bit"
PATHS = [
    "OldOnly,Blocked,Partial,Other,PaidA,Blocked,PaidB,ConfirmB,ConfirmA,Replay",
    "Partial,Blocked,Refuse,Blocked,Release,Replay,UseCredit",
    "AtFee,UseCredit",
    "FullRefund,PayAll",
    "FullFill",
]


def induct(model, out, fault=False):
    paths = ["Partial,Raid"] if fault else PATHS
    cmd = ["cdk-rsx", "model", "induct", "--target", "portable", "--model", model,
           "--enabled", "Enabled", "--guarantee", "Frame", "--out-dir", out]
    for path in paths:
        cmd.extend(["--path", path])
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if proc.returncode != int(fault) or not (out / "result.json").is_file():
        raise RuntimeError(f"Induction failed at {out}\n{proc.stdout}{proc.stderr}")
    report = json.loads((out / "result.json").read_text())
    rows = {row["name"]: row for row in report["results"]}
    expected = {"initial": "sat", "initialStep": "sat", "base": "unsat", "enabled": "sat",
                "inputCoverage": "unsat", "preservation": "sat" if fault else "unsat",
                "guarantee:Frame": "unsat", "consequence": "unsat"}
    expected.update({f"path:{path}": "sat" for path in paths})
    actual = {name: row["actual"] for name, row in rows.items()}
    failed = [name for name, row in rows.items() if not row["passed"]]
    digest = sha256(model.read_bytes()).hexdigest()
    if (report["status"] != ("refuted" if fault else "inductive") or actual != expected
            or failed != (["preservation"] if fault else []) or report["target"] != "portable"
            or report["inputs"][0]["sha256"] != digest or report["solver"]["version"] != SOLVER):
        raise RuntimeError(f"Unexpected result at {out}")
    summary = {"sourceSha256": digest, "status": report["status"], "checks": actual}
    if fault:
        example = json.loads((out / rows["preservation"]["counterexample"]["values"]).read_text())
        if example["actions"][0][2] != "Spend":
            raise RuntimeError("Preservation failed outside a competing spend")
        # A preservation counterexample need not be reachable. Use the separate
        # path from Initial that also requires balanced totals and failed Safety.
        trace = json.loads((out / rows["path:Partial,Raid"]["witness"]["values"]).read_text())
        summary["adaHold"] = [int(s[5][2]) for s in trace["states"]]
        if summary["adaHold"] != [0, 985, 984]:
            raise RuntimeError("Unexpected reservation fault")
    print(f"{model.name} {report['status']} ({len(rows)} obligations)")
    return summary


def main():
    for command, version in [(["cdk-rsx", "--version"], CLI), (["z3", "-version"], SOLVER)]:
        if subprocess.check_output(command, text=True, timeout=10).strip() != version:
            raise SystemExit(f"Expected {version}")
    model = ROOT / "math/Vault.smt2"
    source = model.read_text()
    guard = "(<= shortfall 0)"
    if source.count(guard) != 1:
        raise RuntimeError("Review the competing spend control")
    target = ROOT / "target"
    target.mkdir(exist_ok=True)
    run = Path(mkdtemp(prefix="vault-", dir=target))
    changed = run / "SpendReserved.smt2"
    changed.write_text(source.replace(guard, "(<= shortfall r)"))
    summary = {"cli": CLI, "target": "portable", "solver": SOLVER,
               "vault": induct(model, run / "vault"),
               "spendReserved": induct(changed, run / "fault", fault=True)}
    (run / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(run / "summary.json")


if __name__ == "__main__":
    main()

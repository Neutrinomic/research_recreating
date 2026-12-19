"""Replay the seven design examples from a Git checkout. No installed canisters."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1] / "rangeswap"
RUNS = {
    "S": (".", "pricestep", "pricestep-fault"),
    "D": ("services/journeys15", "delivery-OK", "delivery-Frame"),
    "H": ("services/protocol-claims", "claims", "claims-Credit"),
    "U": ("services/collector15", "collector", "collector-Resend"),
    "R": ("services/protocol-claims/registry", "rotate", "bad-Stale"),
}
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"


def require(condition, subject):
    if not condition:
        raise ValueError(f"Evidence check failed for {subject}")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def spend_trace(folder, report):
    """Keep the comparable fields only. Other unconstrained balances can differ."""
    row, = [r for r in report["results"] if r["name"].startswith("path:Partial,")]
    path = folder / row["witness"]["values"]
    require(sha(path) == row["witness"]["valuesSha256"] and row["actual"] == "sat", path)
    trace = read(path)
    require(trace["actions"][:2] == [["Do", "Ada", "Decide", "3015"], ["Do", "Ada", "Spend", "1"]], path)
    before, after = trace["states"][1:3]
    require(before[5][1:4] == ["0", "985", "985"] and before[1][4] == "4000", path)
    return dict(funded=int(before[1][4]), filled=int(before[3]), available=int(before[5][1]),
                held=int(before[5][2]), remaining=int(after[5][2]), spent=int(after[5][4]),
                inventoryChange=int(after[4]) - int(before[4]))


def extract(root):
    """Keep semantics and source identities, discard host paths and timing noise."""
    results = {}
    for key, (folder, name, mutation) in RUNS.items():
        base = root / folder
        out = base / "target/r2"
        report = read(out / "report.json")
        require(report["status"] == "design-checked" and report["designOnly"] and
                report["qualified"] is False and report["implementation"] == "unresolved", name)
        plan = base / "proof/verification.toml"
        wanted = [r for r in tomllib.loads(plan.read_text())["check"] if r["kind"] in ("control", "model")]
        checks = report["checks"]
        require([r["name"] for r in wanted] == [r["name"] for r in checks], plan)
        for row in checks:
            require(row["status"] == {"control": "fault-detected", "model": "bounded"}[row["kind"]], row["name"])
        passed = next(r for r in checks if r["name"] == name)
        rules = [r for r in checks if r["kind"] == "control" and r["operator"] == passed["operator"]]
        fault = next(r for r in rules if r["name"] == mutation)
        source = base / "proof" / (passed["module"] + ".tla")
        summary = out / name / "summary.json"
        result = read(summary)
        require(sha(summary) == passed["sha256"] and result["sourceSha256"][source.name] == sha(source)
                and result["jarSha256"] == TLC, name)
        require(result["results"][0]["outcome"] == "bounded" and
                result["results"][0]["queuedAtExit"] == 0, name)
        witnesses = {r["case"]: r["actions"] for r in result["results"] if r["outcome"] == "witness"}
        require(set(passed["witnesses"]) == witnesses.keys() and witnesses, name)
        controls = {}
        for row in rules:
            example = row["counterexample"]
            require(example["invariant"] == passed["operator"] and
                    sha(out / row["name"] / "summary.json") == row["sha256"], row["name"])
            controls[row["name"]] = example["actions"]
        results[key] = dict(source=str(source.relative_to(root)), sha256=sha(source),
                            invariant=passed["operator"], states=passed["distinctStates"],
                            witnesses=witnesses, controls=controls, example=fault["name"],
                            plan=sha(plan), qualified=False, implementation=report["implementation"])
    for key, name, out in [("P", "Payout", root / "target/induct"),
                           ("V", "Vault", next((root / "target").glob("vault-*/summary.json")).parent)]:
        source = root / "math" / (name + ".smt2")
        good = read(out / name.lower() / "result.json")
        bad = read(out / "fault/result.json")
        checks = {r["name"]: r["actual"] for r in good["results"]}
        require(good["inputs"][0]["sha256"] == sha(source) and good["status"] == "inductive"
                and good["target"] == "portable" and all(r["passed"] for r in good["results"])
                and checks["base"] == checks["preservation"] == "unsat"
                and checks["initial"] == "sat", source)
        failures = [r for r in bad["results"] if not r["passed"]]
        require(bad["status"] == "refuted" and [(r["name"], r["actual"]) for r in failures]
                == [("preservation", "sat")], source)
        if key == "V":
            require(read(out / "summary.json") == read(root / "evidence/vault.json"), name)
        else:
            require(sha(source) == read(root / "evidence/arithmetic.json")["payout"]["source"], name)
        results[key] = dict(source=str(source.relative_to(root)), sha256=sha(source), checks=checks,
                            solver=good["solver"]["version"], control="preservation", result="sat",
                            controlSHA256=bad["inputs"][0]["sha256"])
        if key == "V":
            results[key]["spend"] = dict(guarded=spend_trace(out / "vault", good),
                                         altered=spend_trace(out / "fault", bad))
    return results


def rerun(root):
    require(sha(Path(os.environ["TLC_JAR"])) == TLC, "TLC JAR")

    def run_plan(folder):
        base = root / folder
        inputs = tomllib.loads((APP / folder / "proof/verification.toml").read_text())["inputs"]
        base.mkdir(parents=True, exist_ok=True)
        for item in inputs:
            require(item == "proof" or (folder == "services/journeys15" and Path(item).name == item), item)
            src = APP / folder / item
            if item == "proof":
                shutil.copytree(src, base / item)
            else:
                shutil.copyfile(src, base / item)
        for args in (["doctor"], ["check", "--offline", "--out-dir", "target/r2"]):
            subprocess.run(["cdk-rsx", "proof", *args, "--design-only"], cwd=base, check=True)

    with ThreadPoolExecutor(max_workers=3) as executor:
        list(executor.map(run_plan, (folder for folder, _, _ in RUNS.values())))
    (root / "tools").mkdir()
    (root / "evidence").mkdir()
    for path in ["tools/check_arithmetic.py", "tools/check_vault.py", "evidence/arithmetic.json",
                 "evidence/vault.json"]:
        shutil.copyfile(APP / path, root / path)
    shutil.copytree(APP / "math", root / "math")
    subprocess.run([sys.executable, "-IB", "tools/check_vault.py"], cwd=root, check=True)
    out = root / "target/induct"
    out.mkdir()
    payout = runpy.run_path(str(root / "tools/check_arithmetic.py"))["payout"]
    require(payout(out) == read(root / "evidence/arithmetic.json")["payout"], "payout")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="rangeswap-proof-") as temp:
        workspace = Path(temp)
        rerun(workspace)
        require(extract(workspace) == read(HERE / "results.json"), "recorded model results")
        print("Five design plans and two inductions matched, including the deliberate faults.")

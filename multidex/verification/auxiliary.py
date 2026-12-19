"""Reproduce the standalone IC capacity and recovery checks from the exchange directory."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
EXCHANGE = ROOT / "exchange"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
CASES = {
    "Rescue": ("RescueSafety", ("NeverPaid","NeverAbsent","NeverRevoked","NeverRace","NeverOwner"),
               ("caller","early","revoked","race","key","retry","guess")),
    "Journal": ("JournalSafety", ("NeverDrained", "NeverRetry", "NeverExtra", "NeverLastLease"),
                ("legacy", "reply", "unbounded", "lease")),
    "Lanes": ("Isolation", ("NeverOwnerBlocked", "NeverHealthyExit",
                             "NeverFullRetry", "NeverDrain"),
              ("owner", "asset", "pull", "total", "retry")),
}
GENERATED = {("Journal", "lease")}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def inventory():
    files = [Path(__file__).resolve()]
    for name, (_, witnesses, controls) in CASES.items():
        directory = HERE / name.lower()
        model = directory / f"{name}.tla"
        cfgs = {directory / f"{case}.cfg" for case in (name, *controls)
                if (name, case) not in GENERATED}
        require(set(directory.glob("*.cfg")) == cfgs and set(directory.glob("*.tla")) == {model},
                f"Changed model or configuration inventory in {directory}")
        require(tuple(re.findall(r"^(Never\w+) ==", model.read_text(), re.M)) == witnesses,
                f"Changed witness inventory in {model}")
        files.extend([model, *sorted(cfgs)])
    return {path.relative_to(ROOT).as_posix(): digest(path) for path in files}


def run(out, jar, name, fault):
    invariant, witnesses, _ = CASES[name]
    case = fault or "safety"
    directory = out / name.lower()
    run_dir = directory / case
    model = Path("../verification") / name.lower() / f"{name}.tla"
    config = model.with_name(f"{fault or name}.cfg")
    if (name, fault) in GENERATED:
        template = (EXCHANGE / model.with_suffix(".cfg")).read_text()
        require(template.count('Fault = "none"') == 1, f"Unexpected template for {name}")
        config = directory / f"{fault}.cfg"
        config.write_text(template.replace('Fault = "none"', f'Fault = "{fault}"'))
    command = ["cdk-rsx", "model", "check", "--target", "ic",
               "--model", str(model), "--config", str(config),
               "--tlc-jar", str(jar), "--out-dir", str(run_dir)]
    if not fault:
        for witness in witnesses:
            command.extend(["--witness", witness])
    result = subprocess.run(command, cwd=EXCHANGE, capture_output=True, text=True, timeout=300)
    log = directory / f"{case}.log"
    log.write_text(result.stdout + result.stderr)
    report = run_dir / "summary.json"
    require(report.is_file(), f"Missing result. See {log}")
    data = json.loads(report.read_bytes())
    require(data["jarSha256"] == TLC and data["target"] == "ic" and not data["standards"]
            and data["module"] == name and data["invariants"] == [invariant]
            and not data["properties"] and {name, "ICRules"} <= set(data["loadedModules"])
            and data["sourceSha256"][model.name] == digest(EXCHANGE / model)
            and data["configSha256"] == digest(EXCHANGE / config),
            f"Unexpected configuration in {report}")
    if fault:
        trace = data.get("counterexample", {})
        require(result.returncode == 1 and data["status"] == "refuted"
                and trace.get("invariant") == invariant and trace["initial"] is False
                and trace["actions"] and not data["results"],
                f"Expected a noninitial {invariant} violation. See {log}")
        control = {"outcome": "refuted", "invariant": invariant, "initial": False}
        if (name, fault) in GENERATED:
            control["configSha256"] = data["configSha256"]
        return control
    require(result.returncode == 0 and data["status"] == "bounded", f"Check failed. See {log}")
    safety, *rows = data["results"]
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded"
            and safety["exitCode"] == 0 and safety["queuedAtExit"] == 0
            and safety["distinctStates"] > 0 and safety["configSha256"] == data["configSha256"],
            f"Incomplete state search in {report}")
    require(tuple(row["case"] for row in rows) == witnesses
            and all(row["outcome"] == "witness" and row["actions"]
                    and row["expectedViolation"] == row["case"] for row in rows),
            f"Unconfirmed witness in {report}")
    return {"invariant": invariant, "outcome": "bounded", "distinctStates": safety["distinctStates"],
            "loadedModules": data["loadedModules"], "icRulesSha256": data["sourceSha256"]["ICRules.tla"],
            "witnesses": {row["case"]: row["outcome"] for row in rows}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="New directory for TLC logs and summary.json")
    parser.add_argument("--check", action="store_true", help="Compare the reviewed auxiliary.json")
    parser.add_argument("--jobs", type=int, default=3, choices=range(1, 9))
    args = parser.parse_args()
    jar = Path(os.environ.get("TLC_JAR") or ROOT / "multidex/target/tools/tla2tools.jar").resolve()
    require(jar.is_file() and digest(jar) == TLC, "Set TLC_JAR to the pinned TLA+ 1.7.4 JAR")
    cli = subprocess.check_output(["cdk-rsx", "--version"], cwd=EXCHANGE, text=True).strip()
    require(cli == "cdk-rsx-cli 0.1.5", f"Unexpected CLI {cli}")
    inputs = inventory()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(args.jobs) as pool:
        for name in CASES:
            (out / name.lower()).mkdir()
        positives = {name: pool.submit(run, out, jar, name, None) for name in CASES}
        controls = {name: {fault: pool.submit(run, out, jar, name, fault) for fault in faults}
                    for name, (_, _, faults) in CASES.items()}
        models = {}
        for name in CASES:
            cases = {key: task.result() for key, task in controls[name].items()}
            models[name] = {**positives[name].result(), "controls": cases}
    require(inputs == inventory() and digest(jar) == TLC, "Inputs changed during verification")
    summary = {"cli": cli, "jarSha256": TLC, "target": "ic", "inputs": inputs, "models": models}
    (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    if args.check:
        require(json.loads((HERE / "auxiliary.json").read_bytes()) == summary,
                f"Review evidence changes in {out / 'summary.json'}")
    for name, data in models.items():
        print(f"{name} passed, {data['distinctStates']} states, "
              f"{len(data['witnesses'])} witnesses and {len(data['controls'])} faults detected")
    print(f"Evidence in {out}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(f"Auxiliary checks failed. {error}") from error

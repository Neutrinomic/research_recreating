#!/usr/bin/env python3
"""Verify one local cdk-rsx design run and compare the retained control traces."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

import grid

HERE = Path(__file__).resolve().parent
CLAIM = "MarketConsentSafety"
MODULE = "MarketConsent"
JAR = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
SDK = {
    "ICClock": "1400ec8010e91107c1378329c50d90fc2f5e7ac74e982685009eeb856a52c2e6",
    "ICIngress": "694fb34607ca74bc32fbe53599d5cee541c554ff80bd89b529f9ebf95aa12e70",
    "ICRules": "2b8090213f117bb221b7a38b77ba0121ed3b21c6553f09376052a94f74664fd5",
    "Rechain": "d49c8efcb0de4b99d12b321a35366c25c93500c54eb03997aba505e4c78f7b1f",
}


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_log(folder, name, model, trace, violation=None):
    text = (folder / f"{name}.log").read_text()
    modules = re.findall(r"^Semantic processing of module (\w+)$", text, re.M)
    actions = re.findall(r"^State \d+: <(\w+) line ", text, re.M)
    require(sorted(modules) == sorted(model["loadedModules"])
            and actions == trace and "with 1 worker on " in text, f"Inconsistent log for {folder}/{name}")
    if violation:
        require(trace and f"Error: Invariant {violation} is violated." in text,
                f"Expected a {violation} trace in {folder}/{name}")
    else:
        require("No error has been found." in text
                and "224 states generated, 112 distinct states found, 0 states left on queue." in text,
                "Incomplete search")


def verify(out):
    files = {f"proof/{name}": (HERE / name).read_bytes()
             for name in ("MarketConsent.cfg", "MarketConsent.tla", "verification.toml")}
    source = files["proof/MarketConsent.tla"].decode()
    witnesses = re.findall(r"^(Never\w+) ==", source, re.M)
    faults = sorted(set(re.findall(r'Fault [=#] "(\w+)"', source)))
    names = {"market": "MarketConsent"}
    for fault in faults:
        names["market-" + fault] = fault
        files[f"proof/{fault}.cfg"] = files["proof/MarketConsent.cfg"].replace(
            b'"none"', f'"{fault}"'.encode())
    inputs = {path: digest(data) for path, data in files.items()}
    for path, data in files.items():
        require((out / path).read_bytes() == data, f"Unexpected configuration in {path}")
    checked = out / "checked"
    report = json.loads((checked / "report.json").read_bytes())
    checks = report["checks"]
    require(report["status"] == "design-checked" and report["implementation"] == "unresolved"
            and report["designOnly"] and not report["skipped"] and not report["qualified"]
            and report["inputs"] == inputs and sorted(c["name"] for c in checks) == sorted(names),
            "Wrong scope, inputs or checks in report")
    modules = {**SDK, MODULE: inputs["proof/MarketConsent.tla"]}
    results, controls = {}, {}
    for check in checks:
        name = check["name"]
        case = names[name]
        path = checked / name
        raw = (path / "summary.json").read_bytes()
        model = json.loads(raw)
        cfg = files[f"proof/{case}.cfg"]
        require(digest(raw) == check["sha256"] and check["claims"] == [CLAIM]
                and check["operator"] == CLAIM and model["target"] == "ic"
                and model["invariants"] == [CLAIM] and not model["properties"]
                and not model["standards"] and model["module"] == MODULE
                and model["jarSha256"] == JAR and model["configSha256"] == digest(cfg)
                and (path / "Safety.cfg").read_bytes() == cfg
                and set(modules) <= set(model["loadedModules"])
                and all(model["sourceSha256"][k + ".tla"] == v for k, v in modules.items()),
                f"Unexpected model or SDK for {name}")
        if name != "market":
            trace = model["counterexample"]
            require(check["kind"] == "control" and check["status"] == "fault-detected"
                    and check["exitCode"] == 1 and model["status"] == "refuted"
                    and trace == check["counterexample"] and trace["invariant"] == CLAIM
                    and trace["initial"] is False, f"Wrong control result for {case}")
            check_log(path, "Safety", model, trace["actions"], CLAIM)
            controls[case] = trace["actions"]
            continue
        safety, *rows = model["results"]
        require(check["kind"] == "model" and check["status"] == model["status"] == "bounded"
                and safety["case"] == "Safety" and safety["outcome"] == "bounded"
                and check["exitCode"] == safety["exitCode"] == safety["queuedAtExit"] == 0
                and safety["statesGenerated"] == 224
                and safety["distinctStates"] == check["distinctStates"] == 112
                and check["witnesses"] == witnesses == [row["case"] for row in rows],
                "Incomplete model run")
        check_log(path, "Safety", model, [])
        for row in rows:
            key = row["case"]
            probe = cfg + f"\nINVARIANT {key}\n".encode()
            require(row["outcome"] == "witness" and row["exitCode"] == 12
                    and row["expectedViolation"] == key and digest(probe) == row["configSha256"]
                    and (path / f"{key}.cfg").read_bytes() == probe, f"Wrong witness for {key}")
            check_log(path, key, model, row["actions"], key)
            results[key] = row["actions"]
    require(len(results) == 32 and len(controls) == 24, "Incomplete trace set")
    return {"property": CLAIM, "target": "ic", "status": "design-checked", "implementation": "unresolved",
            "cli": "cdk-rsx-cli 0.1.5", "jar": JAR, "modules": modules, "inputs": inputs,
            "runner": {p: digest((HERE / p).read_bytes()) for p in ("check.py", "rehearse.sh", "grid.py")},
            "arithmetic": grid.check(), "distinctStates": 112, "generatedStates": 224, "witnesses": results, "controls": controls}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="Local RSX run directory")
    args = parser.parse_args()
    summary = verify(args.out.resolve())
    require(subprocess.check_output(["cdk-rsx", "--version"], text=True).strip() == summary["cli"],
            "Expected the pinned CLI")
    text = json.dumps(summary, indent=2, sort_keys=True) + "\n"
    (args.out / "summary.json").write_text(text)
    require((HERE / "summary.json").read_text() == text, "Review the changed result")
    print("MarketConsentSafety passed locally, 112 states, 32 witnesses and 24 faults detected.")
    arithmetic = summary["arithmetic"]
    print(f"{arithmetic['cases']} arithmetic cases, {arithmetic['fills']} fills, "
          f"{arithmetic['kills']} kills and {len(arithmetic['controls'])} altered rules distinguished.")
    print("Design checked only. Implementation remains unresolved.")

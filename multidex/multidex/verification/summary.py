#!/usr/bin/env python3
"""Validate a completed design run and write review snapshots under RUN/summary."""
import argparse
from collections import Counter
import copy
import hashlib
import json
from pathlib import Path
import sys
import tomllib

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
# Import the same obligation inventory as the runner without changing proof inputs.
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))
from proof.arithmetic import check as settlement
from proof.vault import check as vault
from proof.insurance import check as insurance
from proof.reserves import check as reserves
from proof.incentives.check import analyze


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def indexed(rows, key):
    index = {row[key]: row for row in rows}
    require(len(index) == len(rows), f"Duplicate {key} in evidence")
    return index


def examples(directory, spec, check, inputs, jar):
    name = spec["name"]
    path = directory / name / "summary.json"
    require(digest(path) == check["sha256"], f"{name} report digest changed")
    result = read(path)
    require(check["claims"] == spec["claims"] and check["kind"] == spec["kind"],
            f"{name} claim mapping changed")
    args = spec["command"]
    model = Path(args[args.index("--model") + 1])
    cfg = args[args.index("--config") + 1] if "--config" in args else str(model.with_suffix(".cfg"))
    require(result["configSha256"] == inputs[cfg] and result["jarSha256"] == jar,
            f"{name} used a different configuration or TLC jar")
    for flag, source in zip(args, args[1:]):
        if flag in ("--model", "--module"):
            require(result["sourceSha256"][Path(source).name] == inputs[source],
                    f"{name} used different bytes for {source}")

    if spec["kind"] == "control":
        trace = result["counterexample"]
        violated = trace.get("properties", [trace.get("invariant")])
        require(result["status"] == "refuted" and check["status"] == "fault-detected"
                and violated == [spec["violation"]] and trace == check["counterexample"],
                f"{name} failed to demonstrate the planned violation")
        return {key: value for key, value in trace.items() if key != "log"}

    rows = indexed(result["results"], "case")
    safety = rows.pop("Safety")
    require(result["status"] == check["status"] == safety["outcome"] == "bounded"
            and safety["distinctStates"] == check["distinctStates"] > 0
            and safety["queuedAtExit"] == 0 and result["loadedModules"] == check["loadedModules"]
            and check["operator"] in result["invariants"] + result["properties"],
            f"{name} has inconsistent model results")
    planned = [arg for flag, arg in zip(args, args[1:]) if flag == "--witness"]
    require(check["witnesses"] == planned and rows.keys() == set(planned)
            and all(row["outcome"] == "witness" and row["expectedViolation"] == case
                    for case, row in rows.items()), f"{name} has inconsistent witnesses")
    return {case: row["actions"] for case, row in rows.items()}


def arithmetic(directory, inputs):
    results = {}
    for case, module, faults in (("settlement", "VaultFloor.smt2", {}),
                                 ("control", "VaultCeiling.smt2", settlement.FAULTS)):
        data = read(directory / case / "result.json")
        settlement.validate(data, faults)
        files = {module, "Settlement.smt2"}
        require({Path(item["path"]).name: item["sha256"] for item in data["inputs"]}
                == {f: inputs["proof/arithmetic/" + f] for f in files},
                f"{case} arithmetic inputs changed")
        fields = ("name", "expected", "actual", "passed")
        results[case] = {"status": data["status"],
                         "results": [{k: row[k] for k in fields} for row in data["results"]]}
    return results


def equations(path, inputs, check):
    data = read(path)
    require(data["passed"] and data["model_sha256"] == inputs[check.MODEL.relative_to(ROOT).as_posix()],
            f"Model or result changed for {path}")
    rows = indexed(data["results"], "name")
    for kind, cases, answer in (("proof", check.PROOFS, "unsat"), ("witness", check.WITNESSES, "sat"),
                                ("control", check.CONTROLS, "sat")):
        for name in cases:
            row = rows.pop(name)
            require(row["kind"] == kind and row["passed"] and row["expected"] == row["actual"] == answer,
                    f"Unexpected solver result for {name}")
    require(not rows, f"Unexpected solver cases {sorted(rows)}")
    return data


def application(run, jar):
    directory = run / "application"
    report = read(directory / "report.json")
    require(report["status"] == "design-checked" and report["designOnly"] and not report["skipped"]
            and not report["qualified"] and report["implementation"] == "unresolved",
            "Expected a complete design-only run")
    inputs = report["inputs"]
    current = {p.relative_to(ROOT).as_posix(): digest(p) for p in (ROOT / "proof").rglob("*") if p.is_file()}
    changed = sorted(k for k in inputs.keys() | current.keys() if inputs.get(k) != current.get(k))
    require(not changed, f"Rerun the proof checks after changes to {changed}")

    plan = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    checks = indexed(report["checks"], "name")
    specs = indexed(plan["check"], "name")
    claims = indexed(report["claims"], "id")
    require(checks.keys() == specs.keys() and claims.keys() == indexed(plan["claim"], "id").keys(),
            "Evidence omits or adds planned checks or claims")
    for claim in plan["claim"]:
        saved = claims[claim["id"]]
        model = saved["model"]
        require(all(saved[k] == v for k, v in claim.items())
                and all(checks[model["name"]][k] == v for k, v in model.items())
                and set(saved["checks"]) == {k for k, v in specs.items() if claim["id"] in v["claims"]},
                f"Inconsistent evidence for {claim['id']}")

    fields = ("status", "implementation", "designOnly", "qualified", "cliSha256", "inputs", "claims")
    out = {k: report[k] for k in fields}
    out["examples"] = {name: examples(directory, spec, checks[name], inputs, jar)
                       for name, spec in specs.items()}
    out["arithmetic"] = arithmetic(run / "arithmetic", inputs)
    for folder, check in (("vault", vault), ("insurance", insurance), ("reserves", reserves)):
        out[folder] = equations(run / folder / "summary.json", inputs, check)
    game = read(run / "incentives/summary.json")
    require(game == json.loads(json.dumps(analyze())), "Incentive outcomes changed")
    out["incentives"] = game
    return out


def comparable(snapshot):
    """TLC can discover different valid traces or stop a negative run at a different depth."""
    data = copy.deepcopy(snapshot)
    for name, trace in data.get("examples", {}).items():
        if "actions" in trace:
            for field in ("actions", "cycleStart", "stutter"):
                trace.pop(field, None)
        else:
            data["examples"][name] = sorted(trace)
    for row in data.get("runs", []):
        if row["outcome"] != "checked":
            row.pop("distinctStates", None)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    parser.add_argument("--check", action="store_true", help="Compare with the reviewed snapshots")
    args = parser.parse_args()
    tla = read(args.run / "sdk-tla/summary.json")
    smt = read(args.run / "sdk-smt/summary.json")
    runs = indexed(tla["runs"], "case")
    require(Counter(row["outcome"] for row in runs.values())
            == {kind: tla[kind] for kind in ("checked", "control", "witness")}
            and len({m for row in runs.values() if row["outcome"] == "checked" for m in row["loaded"]})
            == tla["modules"], "Inconsistent SDK coverage")
    require(tla["cli"] == smt["cli"] and smt["index"] == smt["notices"] == "inductive",
            "Inconsistent SDK version or solver outcome")
    snapshots = {"application.json": application(args.run, tla["tlcSha256"]),
                 "sdk-tla.json": tla, "sdk-smt.json": smt}
    out = args.run / "summary"
    out.mkdir(exist_ok=True)
    for name, data in snapshots.items():
        (out / name).write_text(json.dumps(data, indent=2) + "\n")
    print(f"Wrote review snapshots to {out}")
    if args.check:
        changed = [name for name, data in snapshots.items() if comparable(data) != comparable(read(HERE / name))]
        require(not changed, f"Review differences in {out} for {changed}")
        print("Evidence matches the reviewed snapshots")


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError) as error:
        raise SystemExit(f"Evidence check failed: {error}") from error

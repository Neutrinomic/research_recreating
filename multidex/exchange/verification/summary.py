#!/usr/bin/env python3
"""Verify a CDK RSX design run and write RUN/summary/ic-models.json."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import re
import tomllib

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SNAPSHOT = "ic-models.json"
# The six-claim snapshot predates the desk. Only the explicit, read-only
# archive command may use this pin. Fresh runs always require every claim.
SIX_SNAPSHOT = "1d03f56a1710d5a9504ec62d9246dc11981b44b27d6e5e2965572f8c39f209dd"

# Independently pinned from the CDK RSX 0.1.5 IC export and TLC 1.7.4.
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
SDK = {
    "ICRules": "2b8090213f117bb221b7a38b77ba0121ed3b21c6553f09376052a94f74664fd5",
    "ICCall": "0e98d3359e1e7191dc5d9b3ed59c39fd74c8e486e015356fb557075e75dcc3f7",
    "ICRCLedger": "d49bc9dcaf26b6b8de81e19e82ab838f450bc1fbe44d44abf9ebae5a2a0c8195",
    "ICRCHistory": "c04148392169037ffd2a0b5e0f71d78df9cd22083baf61bc8ef8fce6da439815",
    "TaktRemote": "399d3ff3885e8745c3249c0dde5efdc099ef794a8fddd999ada2f4912a25f975",
}
REQUIRED = {
    "SchedulerSafety": ("ExchangeScheduler", "invariant", "ICCall"),
    "DrainsReady": ("ExchangeScheduler", "temporal", "ICCall"),
    "PushSafety": ("PreparedPush", "invariant", "ICRCLedger"),
    "ExitRolloverSafety": ("ExitRollover", "invariant", "ICRCLedger"),
    "ExitRecoverySafety": ("ExitRecovery", "invariant", "ICRCLedger", "ICRCHistory",
                           "ICCall", "TaktRemote"),
    "ReserveSafety": ("ReserveAudit", "invariant", "ICRCLedger"),
    "DeskSafety": ("Desk", "invariant", "ICCall"),
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def indexed(rows, key):
    index = {row[key]: row for row in rows}
    require(len(index) == len(rows), f"Duplicate {key} in evidence")
    return index


def log_for(folder, result, case, actions):
    """Match the actual loaded modules and non-initial transitions, including controls."""
    path = folder / f"{case}.log"
    log = path.read_text()
    loaded = re.findall(r"^Semantic processing of module (\w+)$", log, re.M)
    steps = re.findall(r"^State \d+: <(\w+) line ", log, re.M)
    require(sorted(loaded) == sorted(result["loadedModules"]) and steps == actions,
            f"Loaded modules or actions differ in {path}")
    return log


def verify_check(run, spec, check, inputs):
    name = spec["name"]
    folder = run / name
    raw = (folder / "summary.json").read_bytes()
    require(sha(raw) == check["sha256"], f"{name} summary SHA-256 mismatch")
    data = json.loads(raw)
    claim, = spec["claims"]
    module, kind, *dependencies = REQUIRED[claim]
    dependencies.append("ICRules")
    args = spec["command"]
    actual = check["command"].copy()
    # Ignore machine paths so the run directory may be moved.
    require(Path(actual[actual.index("--out-dir") + 1]).name == name
            and Path(check["report"]).parts[-2:] == (name, "summary.json"),
            f"{name} output mapping changed")
    actual[0] = "{cli}"
    actual[actual.index("--tlc-jar") + 1] = "{tlc}"
    actual[actual.index("--out-dir") + 1] = "{out}"
    require(actual == args and check["kind"] == spec["kind"]
            and check["claims"] == [claim] and check["operator"] == claim,
            f"{name} command or claim mapping changed")

    model = Path(args[args.index("--model") + 1])
    cfg = args[args.index("--config") + 1] if "--config" in args else str(model.with_suffix(".cfg"))
    base = (folder / "Safety.cfg").read_bytes()
    standards = [a for flag, a in zip(args, args[1:]) if flag == "--standard"]
    require(data["schema"] == 1 and data["target"] == args[args.index("--target") + 1] == "ic"
            and data["module"] == model.stem == module and data["jarSha256"] == TLC
            and data["standards"] == standards == (["icrc"] if "ICRCLedger" in dependencies else [])
            and sha(base) == data["configSha256"] == inputs[cfg]
            and data["sourceSha256"][model.name] == inputs[model.as_posix()],
            f"{name} target, model, configuration or TLC mismatch")
    require({module, *dependencies} <= set(data["loadedModules"])
            and all(data["sourceSha256"][m + ".tla"] == SDK[m] for m in dependencies),
            f"{name} missing or changed IC, ICRC or Takt modules")
    for keyword, field in (("INVARIANT", "invariants"), ("PROPERTY", "properties")):
        require(re.findall(rf"^{keyword}\s+(\w+)$", base.decode(), re.M) == data[field],
                f"{name} {field} differ from configuration")
    require(claim in data["properties" if kind == "temporal" else "invariants"],
            f"{name} omits {claim}")

    if spec["kind"] == "control":
        trace = data["counterexample"]
        require(check["exitCode"] == 1 and check["status"] == "fault-detected"
                and data["status"] == "refuted" and not data["results"]
                and trace == check["counterexample"] and trace["log"] == "Safety.log"
                and trace["actions"] and spec["violation"] == claim,
                f"{name} incomplete control")
        log = log_for(folder, data, "Safety", trace["actions"])
        if kind == "temporal":
            require(trace["properties"] == [claim] and "Temporal properties were violated" in log
                    and 1 <= trace["cycleStart"] <= len(trace["actions"]) + 1
                    and ("Stuttering" if trace["stutter"] else "Back to state") in log,
                    f"{name} missing temporal counterexample")
        else:
            require(trace["invariant"] == claim and not trace["initial"]
                    and f"Error: Invariant {claim} is violated." in log,
                    f"{name} wrong invariant or initial failure")
        return {k: v for k, v in trace.items() if k != "log"}

    cases = indexed(data["results"], "case")
    safety = cases.pop("Safety")
    log = log_for(folder, data, "Safety", [])
    require(data["status"] == check["status"] == safety["outcome"] == "bounded"
            and safety["exitCode"] == check["exitCode"] == safety["queuedAtExit"] == 0
            and safety["distinctStates"] == check["distinctStates"] > 0
            and f" {safety['distinctStates']} distinct states found, 0 states left on queue." in log
            and "No error has been found." in log
            and safety["configSha256"] == data["configSha256"] and check["propertyKind"] == kind
            and all(data[k] == check[k] for k in ("module", "loadedModules", "target", "standards", "configSha256")),
            f"{name} incomplete bounded check")
    planned = [a for flag, a in zip(args, args[1:]) if flag == "--witness"]
    require(planned and check["witnesses"] == planned and len(planned) == len(cases)
            and cases.keys() == set(planned), f"{name} unexpected witness inventory")
    for case, row in cases.items():
        witness = (folder / f"{case}.cfg").read_bytes()
        log = log_for(folder, data, case, row["actions"])
        require(row["outcome"] == "witness" and row["expectedViolation"] == case
                and row["actions"] and row["exitCode"] == 12
                and f"Error: Invariant {case} is violated." in log
                and witness == base + f"\nINVARIANT {case}\n".encode()
                and sha(witness) == row["configSha256"], f"{name} invalid witness {case}")
    return {case: cases[case]["actions"] for case in planned}


def snapshot(run, *, review_six=False):
    report = json.loads((run / "report.json").read_bytes())
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] and not report["skipped"] and not report["qualified"]
            and report["implementation"] == "unresolved", "Expected a complete design-only run")
    inputs = report["inputs"]
    current = {p.relative_to(ROOT).as_posix(): sha(p.read_bytes())
               for p in (ROOT / "proof").rglob("*") if p.is_file()}
    plan = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    required = REQUIRED.keys()
    if review_six:
        raw = (run / "summary" / SNAPSHOT).read_bytes()
        require(sha(raw) == SIX_SNAPSHOT, "Expected the reviewed six-claim archive")
        archive = json.loads(raw)
        require(inputs == archive["inputs"], "Archived proof inputs differ")
        # Check the earlier sources against the workspace and the old plan
        # digest against the pinned archive. Recheck all six sets of commands.
        current = {k: current.get(k) for k in inputs}
        current["proof/verification.toml"] = archive["inputs"]["proof/verification.toml"]
        required = required - {"DeskSafety"}
        plan["claim"] = [c for c in plan["claim"] if c["id"] in required]
        plan["check"] = [c for c in plan["check"] if c["claims"] != ["DeskSafety"]]
    changed = sorted(k for k in inputs.keys() | current.keys() if inputs.get(k) != current.get(k))
    require(not changed, f"Rerun the proof checks after changes to {changed}")

    specs = indexed(plan["check"], "name")
    checks = indexed(report["checks"], "name")
    claims = indexed(report["claims"], "id")
    require(specs.keys() == checks.keys() and claims.keys() == required
            == indexed(plan["claim"], "id").keys(), "Plan and evidence inventories differ")
    for claim in plan["claim"]:
        saved = claims[claim["id"]]
        model = saved["model"]
        names = [name for name, spec in specs.items() if claim["id"] in spec["claims"]]
        require(all(saved[k] == v for k, v in claim.items()) and saved["checks"] == names
                and not saved["qualified"] and saved["implementation"] == "unresolved"
                and {specs[n]["kind"] for n in names} == {"model", "control"}
                and [n for n in names if specs[n]["kind"] == "model"] == [model["name"]]
                and all(checks[model["name"]][k] == v for k, v in model.items()),
                f"Inconsistent evidence for {claim['id']}")
    out = {k: report[k] for k in ("status", "implementation", "designOnly", "qualified",
                                  "cliSha256", "inputs", "claims")}
    out.update(jarSha256=TLC, sdkModules=SDK)
    out["examples"] = {name: verify_check(run, spec, checks[name], inputs)
                       for name, spec in specs.items()}
    if review_six:
        require(comparable(out) == comparable(archive), "Run differs from the six-claim archive")
    return out


def comparable(data):
    """Retain complete state counts, allow a different first valid TLC trace."""
    result = copy.deepcopy(data)
    for name, trace in result["examples"].items():
        if "actions" in trace:
            for field in ("actions", "cycleStart", "stutter"):
                trace.pop(field, None)
        else:
            result["examples"][name] = sorted(trace)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Compare with the reviewed snapshot")
    mode.add_argument("--review-six", action="store_true",
                      help="Read the pinned six-claim archive and recheck its logs without writing")
    args = parser.parse_args()
    if args.review_six:
        snapshot(args.run, review_six=True)
        print("Verified the historical six-claim archive. DeskSafety is outside its scope.")
        return
    data = snapshot(args.run)
    path = args.run / "summary" / SNAPSHOT
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n")
    print(f"Wrote {path}")
    if args.check:
        require(comparable(data) == comparable(json.loads((HERE / SNAPSHOT).read_bytes())),
                f"Evidence differs from the reviewed snapshot. Inspect {path}")
        print("Evidence matches the reviewed IC model snapshot")


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, TypeError, IndexError) as error:
        raise SystemExit(f"Evidence check failed: {error}") from error

"""Recheck the local J21 design evidence with Python 3.11+ and Z3 on PATH.

Use --report PATH for another RSX run with its sibling check directories.
Read the retained TLC evidence and replay only the reviewed revision SMT.
The result covers bounded design checks. Implementation remains unresolved.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tomllib


ROOT = Path(__file__).resolve().parent
DEFAULT = ROOT / "target/design-confirmed/report.json"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
JAR = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
SMT = "f3279e47e68c52fc5612e2177940946d5810dfe35f6c929fc91f9aa1ad789ecf"
# Pins for the reviewed proof tree, all summaries (including the staged RSX
# modules and tool hashes), and the deterministic parts of the 86 TLC logs.
INPUTS = "7031604bdbc2a8a1bb34e2fee405a63cc0a4779375fc05edf50aef2a5a063fd4"
SUMMARIES = "f4fd042ec73941cadffc278c0d2acb3ab31885b0990bfbb293adb036e49bca36"
TRACES = "249d74f3aecdfc45331976b60b321c4a45d5dce9912b6c3ed877793b671523a4"
# Distinct safety states, positive witnesses, negative controls.
EXPECTED = {"plan": (1660, 11, 20), "mode": (1536, 6, 3),
            "serial": (519, 12, 7), "keep": (428, 9, 14)}


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch in {label}")


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def fingerprint(values):
    return digest(json.dumps(values, sort_keys=True, separators=(",", ":")).encode())


def trace(folder, case, violation, actions, result=None):
    path = folder / f"{case}.log"
    text = path.read_text(encoding="utf-8")
    # Omit timestamps, temporary directories and Java process details.
    blocks = re.findall(r"^((?:Error: Invariant|Model checking completed\.).*?"
                        r"^\d+ states generated, \d+ distinct states found, "
                        r"\d+ states left on queue\.)$", text, re.M | re.S)
    require(len(blocks) == 1 and text.splitlines()[-1].startswith("Finished in "), path)
    block = blocks[0]
    if result:
        counts = result["statesGenerated"], result["distinctStates"], result["queuedAtExit"]
        require(tuple(map(int, re.findall(r"\d+", block.splitlines()[-1]))) == counts, path)
    if violation:
        require(re.findall(r"^Error: .*", text, re.M) == [
            f"Error: Invariant {violation} is violated.",
            "Error: The behavior up to this point is:"], path)
        require("State 1: <Initial predicate>" in block and actions, path)
        require(re.findall(r"^State \d+: <(\w+) line", block, re.M) == actions, path)
    else:
        require(block.startswith("Model checking completed. No error has been found."), path)
        require("Error:" not in text and not actions and result["queuedAtExit"] == 0, path)
    return block


def check_run(folder, spec, row, inputs, traces, expected_counts=EXPECTED):
    name = spec["name"]
    cmd = spec["command"]
    model, cfg = cmd[6], cmd[8]
    operator, = spec["claims"]
    require(all(row[k] == spec[k] for k in ("name", "kind", "claims")), name)
    require(row["operator"] == operator, name)
    raw = (folder / "summary.json").read_bytes()
    require(digest(raw) == row["sha256"], name)
    summary = json.loads(raw)
    require(summary["module"] == Path(model).stem and summary["target"] == "ic", name)
    require(summary["invariants"] == [operator] and summary["jarSha256"] == JAR, name)
    require(summary["sourceSha256"][Path(model).name] == inputs[model], model)
    config = (folder / "Safety.cfg").read_bytes()
    require(digest(config) == summary["configSha256"] == inputs[cfg], cfg)
    if spec["kind"] == "control":
        require(row["status"] == "fault-detected" and row["exitCode"] == 1, name)
        require(summary["status"] == "refuted" and summary["results"] == [], name)
        fault = summary["counterexample"]
        require(fault == row["counterexample"] and fault["initial"] is False, name)
        require(fault["invariant"] == spec["violation"] == operator, name)
        traces[f"{name}/Safety.log"] = trace(folder, "Safety", operator, fault["actions"])
        return summary

    require(row["status"] == summary["status"] == "bounded" and row["exitCode"] == 0, name)
    require(row["propertyKind"] == "invariant" and all(row[k] == summary[k] for k in
            ("module", "target", "standards", "loadedModules", "configSha256", "scope")), name)
    states, witnesses, _ = expected_counts[name]
    cases = cmd[14::2]
    require(row["witnesses"] == cases and len(set(cases)) == witnesses, name)
    require(summary["results"][0]["distinctStates"] == row["distinctStates"] == states, name)
    for case, result in zip(["Safety", *cases], summary["results"], strict=True):
        require(result["case"] == case, case)
        error = None if case == "Safety" else case
        outcome = ("witness", 12) if error else ("bounded", 0)
        require((result["outcome"], result["exitCode"]) == outcome, case)
        require(result["expectedViolation"] == error, case)
        expected = config + (f"\nINVARIANT {case}\n".encode() if error else b"")
        require((folder / f"{case}.cfg").read_bytes() == expected, case)
        require(result["configSha256"] == digest(expected), case)
        traces[f"{name}/{case}.log"] = trace(folder, case, error, result["actions"], result)
    return summary


def check_design(path):
    raw = path.read_bytes()
    report = json.loads(raw)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1", "RSX schema")
    require(report["status"] == "design-checked" and report["designOnly"] is True, "scope")
    require(report["implementation"] == "unresolved" and report["qualified"] is False
            and report["qualificationRequested"] is False and report["skipped"] == [], "gate")
    require(report["cliSha256"] == CLI, "CLI")
    files = {str(p.relative_to(ROOT)): p.read_bytes()
             for p in (ROOT / "proof").rglob("*") if p.is_file()}
    inputs = {k: digest(v) for k, v in files.items()}
    require(len(inputs) == 54 and fingerprint(inputs) == INPUTS, "reviewed proof files")
    require(inputs == report["inputs"], "RSX input digests")
    plan = tomllib.loads(files["proof/verification.toml"].decode())
    checks = report["checks"]
    require(len(checks) == 48, "check count")
    # Never execute commands in reports or follow their absolute paths. Read
    # every result from the supplied directory under its reviewed check name.
    original = Path(checks[0]["report"]).parents[1]
    command = checks[0]["command"]
    summaries, traces = {}, {}
    for spec, row in zip(plan["check"], checks, strict=True):
        name = spec["name"]
        substitutions = {"{cli}": command[0], "{tlc}": command[10], "{out}": str(original / name)}
        require(row["command"] == [substitutions.get(x, x) for x in spec["command"]], name)
        require(row["report"] == str(original / name / "summary.json"), name)
        summaries[name] = check_run(path.parent / name, spec, row, inputs, traces)
    require(len(summaries) == 48 and fingerprint(summaries) == SUMMARIES, "RSX summaries")
    require(len(traces) == 86 and fingerprint(traces) == TRACES, "TLC state traces")
    for claim, actual in zip(plan["claim"], report["claims"], strict=True):
        rows = [r for r in checks if r["operator"] == claim["id"]]
        model, *controls = rows
        name = model["name"]
        require(len(controls) == EXPECTED[name][2], name)
        detail = {k: v for k, v in model.items() if k not in
                  ("kind", "command", "claims", "exitCode", "report", "sha256")}
        require(actual == dict(claim, model=detail, checks=[r["name"] for r in rows],
                               qualified=False, qualifiedEvidence=[], implementation="unresolved",
                               evidenceKinds=["control", "model"]), claim["id"])
    return digest(raw)


def check_revisions():
    smt = (ROOT / "Revisions.smt2").read_bytes()
    require(digest(smt) == SMT, "Revisions.smt2")
    labels = re.findall(rb'^\(echo "([^"]+)"\)$', smt, re.M)
    answers = [b"unsat"] * 8 + [b"sat"] * 6
    expected = b"".join(k + b"\n" + v + b"\n" for k, v in zip(labels, answers, strict=True))
    require((ROOT / "revisions.log").read_bytes() == expected, "revisions.log")
    run = subprocess.run(["z3", "-in", "-smt2"], input=smt, capture_output=True,
                         timeout=30, check=True)
    require(run.stdout == expected and not run.stderr, "local Z3 replay")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=DEFAULT)
    args = parser.parse_args()
    try:
        report = check_design(args.report)
        check_revisions()
    except (OSError, ValueError, LookupError, TypeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"J21 audit failed. {error}\n")
    print(f"J21 design evidence verified for report {report}")
    print("54 inputs, 48 checks, 4 models, 4143 safety states, 38 witnesses, 44 fault controls")
    print("Z3 matched revisions.log across 8 unsat obligations, 3 sat cases and 3 sat fault controls.")
    print("Implementation correspondence remains unresolved.")


if __name__ == "__main__":
    main()

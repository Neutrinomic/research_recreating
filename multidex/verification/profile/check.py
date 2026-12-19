#!/usr/bin/env python3
"""Check bounded private profile, eviction, Reactor scheduling and credit promotion under the RSX IC model."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "Profile.tla"
CONFIG = HERE / "Profile.cfg"
PROGRESS = HERE / "Progress.cfg"
JAR = Path(os.environ.get("TLC_JAR") or HERE.parents[1] / "multidex/target/tools/tla2tools.jar").resolve()
JAR_HASH = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
SDK = {
    "ICQuery": "132590cc749dec62b87a4c294f1777606440041f2f50ef34ff768ef336dae669",
    "ICCycles": "b4dacc7574c9d7b74a6e35f6f6f1103976b1186d85ea6dedc05d68e02c65b133",
    "ICClock": "1400ec8010e91107c1378329c50d90fc2f5e7ac74e982685009eeb856a52c2e6",
    "ICIngress": "694fb34607ca74bc32fbe53599d5cee541c554ff80bd89b529f9ebf95aa12e70",
    "ICRules": "2b8090213f117bb221b7a38b77ba0121ed3b21c6553f09376052a94f74664fd5",
    "Rechain": "d49c8efcb0de4b99d12b321a35366c25c93500c54eb03997aba505e4c78f7b1f",
}
WITNESSES = (
    "NeverDirty", "NeverEqual", "NeverLater", "NeverCredited", "NeverLastCredit",
    "NeverRebound", "NeverBackoff", "NeverRepublished", "NeverDrained", "NeverAnonymous",
    "NeverFirstLocal", "NeverEmptyLocal", "NeverServer", "NeverPrivate", "NeverInvisible",
    "NeverDraft", "NeverForeign", "NeverEditTrap", "NeverLost", "NeverQuota",
    "NeverMaximum", "NeverBadLast", "NeverBadRecent", "NeverTooMany", "NeverStale",
    "NeverEvicted", "NeverRetouch", "NeverRecreated", "NeverBefore", "NeverOne",
    "NeverBoth", "NeverRenewed", "NeverSpared", "NeverPrepared", "NeverUncertain",
    "NeverBusy", "NeverCreditTrap", "NeverBare", "NeverExpiredCredit", "NeverDuplicate",
    "NeverDirect", "NeverPull", "NeverPush", "NeverLateOpen", "NeverEdited",
)
FAULTS = (
    "boundary", "unbounded", "resurrect", "reset", "lru",
    "cap", "clobber", "ignore", "touch", "reuse",
    "avatar", "scope", "guest", "lazy", "cas",
    "quota", "size", "proof", "twice", "push",
    "early", "grant", "initialWake", "earlier", "equalWake",
    "lateWake", "rollback", "creditWake", "leak", "visible",
    "cached", "forgetAlarm", "premature", "stall",
)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def verify_log(path, case, report, actions):
    log = (path / f"{case}.log").read_text()
    loaded = re.findall(r"^Semantic processing of module (\w+)$", log, re.M)
    steps = re.findall(r"^State \d+: <(\w+) line ", log, re.M)
    require(sorted(loaded) == sorted(report["loadedModules"]) and steps == actions,
            f"Module or trace mismatch in {path}/{case}.log")
    return log


def run(root, fault):
    path = root / fault
    temporal = fault in {"progress", "stall"}
    cfg = PROGRESS if temporal else CONFIG
    witnesses = WITNESSES if fault == "none" else ()
    command = ["cdk-rsx", "model", "check", "--target", "ic",
               "--model", str(MODEL), "--tlc-jar", str(JAR), "--out-dir", str(path)]
    if fault in FAULTS:
        content = cfg.read_text().replace('"none"', f'"{fault}"')
        cfg = root / f"{fault}.cfg"
        cfg.write_text(content)
    command += ["--config", str(cfg)]
    for name in witnesses:
        command += ["--witness", name]
    completed = subprocess.run(command, capture_output=True, text=True, timeout=300)
    (root / f"{fault}.log").write_text(completed.stdout + completed.stderr)
    require((path / "summary.json").is_file(), f"Model runner failed. See {root / (fault + '.log')}")
    report = json.loads((path / "summary.json").read_text())
    require(report["target"] == "ic" and report["standards"] == []
            and report["module"] == "Profile" and report["invariants"] == ["ProfileSafety"]
            and report["properties"] == (["AlarmProgress"] if temporal else [])
            and sha(path / "Safety.cfg") == report["configSha256"] == sha(cfg)
            and report["jarSha256"] == JAR_HASH and report["sourceSha256"]["Profile.tla"] == sha(MODEL)
            and {"Profile", *SDK} <= set(report["loadedModules"])
            and all(report["sourceSha256"][f"{name}.tla"] == digest for name, digest in SDK.items()),
            f"Wrong target, source or module for {path}")
    if fault in FAULTS:
        trace = report.get("counterexample", {})
        require(completed.returncode == 1 and report["status"] == "refuted"
                and trace.get("actions"), f"Missing fault detection in {path}")
        log = verify_log(path, "Safety", report, trace["actions"])
        if temporal:
            require(trace.get("properties") == ["AlarmProgress"]
                    and trace.get("stutter") and trace.get("cycleStart") is not None
                    and "Error: Temporal properties were violated." in log
                    and "Stuttering" in log, f"Missing stalled alarm in {path}")
            return {"config": sha(cfg), "refuted": "AlarmProgress"}
        require(trace.get("invariant") == "ProfileSafety" and trace["initial"] is False
                and "Error: Invariant ProfileSafety is violated." in log,
                f"Missing safety violation in {path}")
        return {"config": sha(cfg), "refuted": trace["invariant"]}
    require(completed.returncode == 0 and report["status"] == "bounded", f"Model failed in {path}")
    safety, *rows = report["results"]
    log = verify_log(path, "Safety", report, [])
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded"
            and safety["exitCode"] == safety["queuedAtExit"] == 0 and safety["distinctStates"] > 0
            and f" {safety['distinctStates']} distinct states found, 0 states left on queue." in log
            and "No error has been found." in log, f"Incomplete state search in {path}")
    if temporal:
        require("Checking temporal properties for the complete state space" in log
                and "Finished checking temporal properties" in log, f"No progress check in {path}")
    require([row["case"] for row in rows] == list(witnesses), "Unexpected witness inventory")
    for row in rows:
        case = row["case"]
        witness = path / f"{case}.cfg"
        log = verify_log(path, case, report, row["actions"])
        require(row["outcome"] == "witness" and row["actions"] and row["exitCode"] == 12
                and row["expectedViolation"] == case and f"Error: Invariant {case} is violated." in log
                and witness.read_bytes() == cfg.read_bytes() + f"\nINVARIANT {case}\n".encode()
                and sha(witness) == row["configSha256"], f"Missing witness {case}")
    return {"config": sha(cfg), "distinctStates": safety["distinctStates"],
            "outcome": "bounded", "witnesses": list(witnesses), "modules": {"Profile": sha(MODEL), **SDK}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="Fresh evidence directory")
    parser.add_argument("--check", action="store_true", help="Compare with the reviewed summary")
    parser.add_argument("--jobs", type=int, default=3, choices=range(1, 9))
    args = parser.parse_args()
    require(JAR.is_file() and sha(JAR) == JAR_HASH, "Set TLC_JAR to the pinned TLA+ tools 1.7.4 JAR")
    cli = subprocess.check_output(["cdk-rsx", "--version"], text=True).strip()
    require(cli == "cdk-rsx-cli 0.1.5", f"Unexpected CLI {cli}")
    source = MODEL.read_text()
    require(tuple(re.findall(r"^(Never\w+) ==", source, re.M)) == WITNESSES
            and set(re.findall(r'Fault [=#] "(\w+)"', source)) == set(FAULTS),
            "The reviewed inventory differs from the model")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(args.jobs) as pool:
        positive, progress, *controls = pool.map(lambda fault: run(out, fault),
                                                ["none", "progress", *FAULTS])
    require(progress["modules"] == positive["modules"]
            and progress["distinctStates"] == positive["distinctStates"],
            "Alarm progress and profile safety used different inputs or state spaces")
    summary = {"cli": cli, "jar": JAR_HASH, "target": "ic", "property": "ProfileSafety",
               "runner": sha(Path(__file__)), "model": positive, "progress": progress,
               "controls": dict(zip(FAULTS, controls))}
    result = json.dumps(summary, indent=2) + "\n"
    (out / "summary.json").write_text(result)
    if args.check:
        require((HERE / "summary.json").read_text() == result, "Review the changed result")
    print(f"ProfileSafety and AlarmProgress passed, {positive['distinctStates']} states, "
          f"{len(WITNESSES)} witnesses, {len(controls)} faults detected. Evidence in {out}")


if __name__ == "__main__":
    main()

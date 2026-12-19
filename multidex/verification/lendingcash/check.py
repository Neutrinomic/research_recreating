#!/usr/bin/env python3
"""Check a fully backed cash-only LP vault against the SDK IC and Rechain models."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "LendingCash.tla"
CONFIG = HERE / "LendingCash.cfg"
JAR = Path(os.environ.get("TLC_JAR") or HERE.parents[1] / "multidex/target/tools/tla2tools.jar").resolve()
JAR_HASH = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
SDK = {
    "ICIngress": "694fb34607ca74bc32fbe53599d5cee541c554ff80bd89b529f9ebf95aa12e70",
    "ICRules": "2b8090213f117bb221b7a38b77ba0121ed3b21c6553f09376052a94f74664fd5",
    "Rechain": "d49c8efcb0de4b99d12b321a35366c25c93500c54eb03997aba505e4c78f7b1f",
}
ORDERED = {
    "NeverMinimum": ('Reserve', 'DecidePending'),
    "NeverSmall": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "NeverSpendAll": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "NeverDust": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "NeverZero": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "NeverProtected": ('Reserve', 'DecidePending', 'Redeem', 'Reserve', 'DecidePending'),
    "NeverOwnership": ('Reserve', 'DecidePending', 'Redeem', 'Reserve', 'Reserve', 'Redeem', 'Redeem'),
    "NeverFresh": ('Reserve', 'DecidePending', 'DecidePending', 'DecidePending'),
    "NeverExpired": ('Reserve', 'DecidePending'),
    "NeverCancel": ('Reserve', 'DecidePending', 'DecidePending'),
    "NeverPause": ('Reserve', 'DecidePending', 'Reserve', 'Halt', 'DecidePending', 'Reserve', 'Redeem'),
    "NeverCapacity": ('Reserve',),
    "NeverReserved": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending', 'Redeem'),
    "NeverSplit": ('Reserve', 'DecidePending', 'Redeem', 'Redeem'),
    "NeverLost": ('Reserve', 'DecidePending', 'Reserve', 'Reserve', 'Redeem', 'Redeem'),
    "NeverStageRollback": ('Reserve', 'Reserve', 'DecidePending'),
    "NeverMintRollback": ('Reserve', 'DecidePending', 'DecidePending'),
    "NeverExitRollback": ('Reserve', 'DecidePending', 'Redeem', 'Redeem'),
    "NeverContended": ('Reserve', 'Reserve', 'DecidePending', 'DecidePending'),
    "NeverOrdered": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending', 'Halt'),
    "NeverDepart": ('Reserve', 'DecidePending', 'Reserve', 'Redeem', 'DecidePending'),
    "NeverCollision": ('Reserve', 'Reserve', 'Reserve', 'Redeem', 'DecidePending'),
    "NeverMintQuote": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "NeverCashQuote": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "NeverBurnQuote": ('Reserve', 'DecidePending', 'Redeem'),
    "NeverRace": ('Request', 'Request', 'Resolve', 'StopRace', 'Resolve'),
    "NeverConcurrent": ('Request', 'Request', 'Resolve', 'Resolve'),
    "NeverReversed": ('Request', 'Request', 'Resolve', 'Resolve'),
}
WITNESSES = tuple(ORDERED)
TRACES = {
    "basket": ('Reserve', 'DecidePending', 'Redeem', 'Reserve', 'Reserve', 'Redeem'),
    "burnQuote": ('Reserve', 'DecidePending', 'Redeem'),
    "capacity": ('Reserve',),
    "cashQuote": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "conflict": ('Reserve', 'DecidePending', 'Reserve', 'Reserve'),
    "dilution": ('Reserve', 'DecidePending', 'Redeem', 'Reserve', 'DecidePending'),
    "discount": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "dispatch": ('Reserve', 'DecidePending'),
    "dust": ('Reserve', 'DecidePending', 'Redeem', 'Reserve', 'Reserve', 'Redeem', 'Redeem'),
    "early": ('Reserve', 'DecidePending'),
    "exit": ('Request', 'Resolve', 'StopRace'),
    "expiry": ('Reserve', 'DecidePending'),
    "fee": ('Reserve', 'DecidePending'),
    "first": ('Reserve', 'DecidePending'),
    "jump": ('Reserve', 'DecidePending', 'DecidePending'),
    "late": ('Request', 'StopRace', 'Resolve'),
    "locked": ('Reserve', 'DecidePending', 'Redeem', 'Reserve'),
    "minimum": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "mintQuote": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "ownership": ('Reserve', 'DecidePending', 'Redeem'),
    "paused": ('Reserve', 'DecidePending', 'Reserve', 'Halt', 'DecidePending', 'Reserve'),
    "peer": ('Reserve',),
    "pending": ('Reserve', 'Reserve', 'Reserve', 'Redeem'),
    "replay": ('Reserve', 'DecidePending'),
    "residual": ('Reserve', 'DecidePending'),
    "tiny": ('Reserve', 'DecidePending', 'Reserve', 'DecidePending'),
    "trap": ('Reserve',),
}
FAULTS = {fault: trace[-1] for fault, trace in TRACES.items()}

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
    cfg = CONFIG
    command = ["cdk-rsx", "model", "check", "--target", "ic",
               "--model", str(MODEL), "--tlc-jar", str(JAR), "--out-dir", str(path)]
    if fault == "none":
        for name in WITNESSES:
            command += ["--witness", name]
    else:
        cfg = root / f"{fault}.cfg"
        cfg.write_text(CONFIG.read_text().replace('"none"', f'"{fault}"'))
        command += ["--config", str(cfg)]
    completed = subprocess.run(command, capture_output=True, text=True, timeout=300)
    (root / f"{fault}.log").write_text(completed.stdout + completed.stderr)
    require((path / "summary.json").is_file(), f"Model runner failed. See {root / (fault + '.log')}")
    report = json.loads((path / "summary.json").read_text())
    require(report["target"] == "ic" and report["standards"] == []
            and report["module"] == "LendingCash" and report["invariants"] == ["LendingCashSafety"]
            and not report["properties"]
            and sha(path / "Safety.cfg") == report["configSha256"] == sha(cfg)
            and report["jarSha256"] == JAR_HASH and report["sourceSha256"]["LendingCash.tla"] == sha(MODEL)
            and {"LendingCash", *SDK} <= set(report["loadedModules"])
            and all(report["sourceSha256"][f"{name}.tla"] == digest for name, digest in SDK.items()),
            f"Wrong target, source or module for {path}")
    if fault != "none":
        trace = report.get("counterexample", {})
        require(completed.returncode == 1 and report["status"] == "refuted"
                and trace.get("invariant") == "LendingCashSafety" and trace["initial"] is False
                and trace["actions"] and "Error: Invariant LendingCashSafety is violated." in
                verify_log(path, "Safety", report, trace["actions"]), f"Missing fault detection in {path}")
        steps = trace["actions"]
        require(tuple(steps) == TRACES[fault], f"Wrong fault site in {path} at {steps[-1]}")
        return {"config": sha(cfg), "refuted": trace["invariant"], "at": steps[-1]}
    require(completed.returncode == 0 and report["status"] == "bounded", f"Model failed in {path}")
    safety, *rows = report["results"]
    log = verify_log(path, "Safety", report, [])
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded"
            and safety["exitCode"] == safety["queuedAtExit"] == 0 and safety["distinctStates"] == 269
            and f" {safety['distinctStates']} distinct states found, 0 states left on queue." in log
            and "No error has been found." in log, f"Incomplete state search in {path}")
    require([row["case"] for row in rows] == list(WITNESSES), "Unexpected witness inventory")
    for row in rows:
        case = row["case"]
        witness = path / f"{case}.cfg"
        log = verify_log(path, case, report, row["actions"])
        require(tuple(row["actions"]) == ORDERED[case], f"Out-of-order vault witness {case}")
        require(row["outcome"] == "witness" and row["actions"] and row["exitCode"] == 12
                and row["expectedViolation"] == case and f"Error: Invariant {case} is violated." in log
                and witness.read_bytes() == cfg.read_bytes() + f"\nINVARIANT {case}\n".encode()
                and sha(witness) == row["configSha256"], f"Missing witness {case}")
    return {"config": sha(cfg), "distinctStates": safety["distinctStates"],
            "outcome": "bounded", "witnesses": list(WITNESSES), "modules": {"LendingCash": sha(MODEL), **SDK}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="Fresh evidence directory")
    parser.add_argument("--check", action="store_true", help="Compare with the reviewed summary")
    parser.add_argument("--jobs", type=int, default=2, choices=(1, 2, 4))
    args = parser.parse_args()
    require(JAR.is_file() and sha(JAR) == JAR_HASH, "Set TLC_JAR to the pinned TLA+ tools 1.7.4 JAR")
    cli = subprocess.check_output(["cdk-rsx", "--version"], text=True).strip()
    require(cli == "cdk-rsx-cli 0.1.5", f"Unexpected CLI {cli}")
    source = MODEL.read_text()
    require(all(ORDERED.values()), "Missing witness trace contract")
    require(tuple(re.findall(r"^(Never\w+) ==", source, re.M)) == WITNESSES
            and set(re.findall(r'Fault [=#] "(\w+)"', source)) == set(FAULTS),
            "The reviewed inventory differs from the model")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(args.jobs) as pool:
        positive, *controls = pool.map(lambda fault: run(out, fault), ["none", *FAULTS])
    summary = {"cli": cli, "jar": JAR_HASH, "target": "ic", "property": "LendingCashSafety",
               "runner": sha(Path(__file__)), "model": positive, "controls": dict(zip(FAULTS, controls))}
    result = json.dumps(summary, indent=2) + "\n"
    (out / "summary.json").write_text(result)
    if args.check:
        require((HERE / "summary.json").read_text() == result, "Review the changed result")
    print(f"LendingCashSafety passed, {positive['distinctStates']} states, "
          f"{len(WITNESSES)} witnesses, {len(controls)} faults detected. Evidence in {out}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Check debt-free pool creation, funding and returns against the SDK IC and Rechain models."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "PoolFunding.tla"
CONFIG = HERE / "PoolFunding.cfg"
JAR = Path(os.environ.get("TLC_JAR") or HERE.parents[1] / "multidex/target/tools/tla2tools.jar").resolve()
JAR_HASH = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
SDK = {
    "ICIngress": "694fb34607ca74bc32fbe53599d5cee541c554ff80bd89b529f9ebf95aa12e70",
    "ICRules": "2b8090213f117bb221b7a38b77ba0121ed3b21c6553f09376052a94f74664fd5",
    "Rechain": "d49c8efcb0de4b99d12b321a35366c25c93500c54eb03997aba505e4c78f7b1f",
}
ORDERED = {
    "NeverRecovered": ("Register", "Register", "Review", "TopUp", "Lookup"),
    "NeverChangedOwner": ("TopUp", "Switch", "ReturnToDesk", "Lookup", "ConfirmOpen", "EntryRefused"),
    "NeverChangedAsset": ("TopUp", "Switch", "ReturnToDesk", "Lookup", "ConfirmOpen", "EntryRefused"),
    "NeverCacheMiss": ("TopUp", "Switch", "ReturnToDesk", "Lookup", "ConfirmOpen", "EntryRefused"),
    "NeverStale": ("Early", "TopUp", "Switch", "ReturnToDesk", "Lookup", "Late", "ConfirmOpen", "EntryRefused"),
    "NeverTrap": ("Review", "Trap"),
    "NeverDust": ("EntryRefused", "Drain", "Ordinary", "AtLimit", "FullReturn", "Recover"),
    "NeverAliceFirst": ("EntryRefused", "BoFunds", "AtLimit", "FullReturn", "FullReturn", "Recover"),
    "NeverBoFirst": ("EntryRefused", "BoFunds", "AtLimit", "FullReturn", "FullReturn", "Recover"),
}
WITNESSES = tuple(ORDERED)
FAULTS = {
    "repeat": "Lookup", "terms": "Review", "reuse": "Register", "foreign": "EntryRefused",
    "holds": "EntryRefused", "all": "BoFunds", "floor": "EntryRefused", "credit": "TopUp",
    "payout": "TopUp", "dust": "Drain", "recipient": "TopUp", "maker": "Register",
    "spend": "AtLimit", "reserve": "Ordinary", "trap": "Trap", "retry": "Early",
    "exitTrap": "TopUp", "freeze": "TopUp",
    "cache": "Switch", "leak": "Switch", "asset": "Switch", "restart": "ReturnToDesk",
    "stale": "Late", "symbol": "ConfirmOpen", "generation": "ConfirmOpen", "again": "EntryRefused",
}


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
            and report["module"] == "PoolFunding" and report["invariants"] == ["PoolSafety"]
            and not report["properties"]
            and sha(path / "Safety.cfg") == report["configSha256"] == sha(cfg)
            and report["jarSha256"] == JAR_HASH and report["sourceSha256"]["PoolFunding.tla"] == sha(MODEL)
            and {"PoolFunding", *SDK} <= set(report["loadedModules"])
            and all(report["sourceSha256"][f"{name}.tla"] == digest for name, digest in SDK.items()),
            f"Wrong target, source or module for {path}")
    if fault != "none":
        trace = report.get("counterexample", {})
        require(completed.returncode == 1 and report["status"] == "refuted"
                and trace.get("invariant") == "PoolSafety" and trace["initial"] is False
                and trace["actions"] and "Error: Invariant PoolSafety is violated." in
                verify_log(path, "Safety", report, trace["actions"]), f"Missing fault detection in {path}")
        steps = trace["actions"]
        require(steps[-1] == FAULTS[fault], f"Wrong fault site in {path} at {steps[-1]}")
        return {"config": sha(cfg), "refuted": trace["invariant"], "at": steps[-1]}
    require(completed.returncode == 0 and report["status"] == "bounded", f"Model failed in {path}")
    safety, *rows = report["results"]
    log = verify_log(path, "Safety", report, [])
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded"
            and safety["exitCode"] == safety["queuedAtExit"] == 0 and safety["distinctStates"] == 305
            and f" {safety['distinctStates']} distinct states found, 0 states left on queue." in log
            and "No error has been found." in log, f"Incomplete state search in {path}")
    require([row["case"] for row in rows] == list(WITNESSES), "Unexpected witness inventory")
    for row in rows:
        case = row["case"]
        witness = path / f"{case}.cfg"
        log = verify_log(path, case, report, row["actions"])
        actions = iter(row["actions"])
        require(all(step in actions for step in ORDERED[case]), f"Out-of-order funding witness {case}")
        require(row["outcome"] == "witness" and row["actions"] and row["exitCode"] == 12
                and row["expectedViolation"] == case and f"Error: Invariant {case} is violated." in log
                and witness.read_bytes() == cfg.read_bytes() + f"\nINVARIANT {case}\n".encode()
                and sha(witness) == row["configSha256"], f"Missing witness {case}")
    return {"config": sha(cfg), "distinctStates": safety["distinctStates"],
            "outcome": "bounded", "witnesses": list(WITNESSES), "modules": {"PoolFunding": sha(MODEL), **SDK}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="Fresh evidence directory")
    parser.add_argument("--check", action="store_true", help="Compare with the reviewed summary")
    parser.add_argument("--jobs", type=int, default=2, choices=(1, 2))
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
    summary = {"cli": cli, "jar": JAR_HASH, "target": "ic", "property": "PoolSafety",
               "runner": sha(Path(__file__)), "model": positive, "controls": dict(zip(FAULTS, controls))}
    result = json.dumps(summary, indent=2) + "\n"
    (out / "summary.json").write_text(result)
    if args.check:
        require((HERE / "summary.json").read_text() == result, "Review the changed result")
    print(f"PoolSafety passed, {positive['distinctStates']} states, "
          f"{len(WITNESSES)} witnesses, {len(controls)} faults detected. Evidence in {out}")


if __name__ == "__main__":
    main()

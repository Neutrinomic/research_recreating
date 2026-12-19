"""Check the per-ledger freeze design with the IC and ICRC proof libraries."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "Freeze.tla"
CONFIG = HERE / "Freeze.cfg"
JAR = Path(os.environ.get("TLC_JAR") or HERE.parents[1] / "multidex/target/tools/tla2tools.jar").resolve()
JAR_HASH = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
WITNESSES = (
    "NeverManual", "NeverOther", "NeverCancel", "NeverPrimary", "NeverUnknown",
    "NeverRetry", "NeverRecovered", "NeverBoth", "NeverSeparate", "NeverResume",
    "NeverPendingPush", "NeverStale", "NeverExactFloor", "NeverPendingPaid",
    "NeverFunded", "NeverStillPrepared", "NeverPendingPull", "NeverSurplus",
    "NeverRevoked", "NeverMisbound", "NeverSameMovement", "NeverOtherMovement", "NeverCross",
)
FAULTS = (
    "prepare", "send", "retry", "all", "global", "payout", "prepared", "unlock",
    "resume", "automatic", "both", "authority", "revision", "ledger", "unresolved",
    "push", "fees", "record", "skipMovement", "allRevisions",
)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def run(root, fault):
    path = root / fault
    cfg = CONFIG
    command = ["cdk-rsx", "model", "check", "--target", "ic", "--standard", "icrc",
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
    report = json.loads((path / "summary.json").read_text())
    require(report["target"] == "ic" and report["standards"] == ["icrc"]
            and report["module"] == "Freeze" and report["invariants"] == ["FreezeSafety"]
            and report["configSha256"] == sha(cfg) and report["jarSha256"] == JAR_HASH
            and report["sourceSha256"]["Freeze.tla"] == sha(MODEL)
            and {"ICRules", "ICRCLedger", "Rechain"} <= set(report["loadedModules"]),
            f"Wrong target, source or module for {path}")
    if fault != "none":
        trace = report.get("counterexample", {})
        require(completed.returncode == 1 and report["status"] == "refuted"
                and trace.get("invariant") == "FreezeSafety" and trace["initial"] is False
                and trace["actions"], f"Missing fault detection in {path}")
        return {"config": sha(cfg), "refuted": trace["invariant"]}
    require(completed.returncode == 0 and report["status"] == "bounded",
            f"Model failed in {path}")
    safety, *rows = report["results"]
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded"
            and safety["queuedAtExit"] == 0 and safety["distinctStates"] > 0,
            f"Incomplete state search in {path}")
    require([row["case"] for row in rows] == list(WITNESSES)
            and all(row["outcome"] == "witness" and row["actions"]
                    and row["expectedViolation"] == row["case"] for row in rows),
            f"Witness mismatch in {path}")
    return {"config": sha(cfg), "distinctStates": safety["distinctStates"],
            "witnesses": list(WITNESSES),
            "modules": {name: report["sourceSha256"][name + ".tla"]
                        for name in ("Freeze", "ICRules", "ICRCLedger", "Rechain")}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="Fresh evidence directory")
    parser.add_argument("--check", action="store_true", help="Compare reviewed summary")
    parser.add_argument("--jobs", type=int, default=3, choices=range(1, 9))
    args = parser.parse_args()
    require(JAR.is_file() and sha(JAR) == JAR_HASH, "Set TLC_JAR to the SDK-pinned TLA+ 1.7.4 JAR")
    cli = subprocess.check_output(["cdk-rsx", "--version"], text=True).strip()
    require(cli == "cdk-rsx-cli 0.1.5", f"Unexpected CLI {cli}")
    require(tuple(re.findall(r"^(Never\w+) ==", MODEL.read_text(), re.M)) == WITNESSES,
            "The reviewed witness inventory differs from the model")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(args.jobs) as pool:
        positive, *controls = pool.map(lambda fault: run(out, fault), ["none", *FAULTS])
    summary = {"cli": cli, "jar": JAR_HASH, "target": "ic", "standard": "icrc",
               "property": "FreezeSafety", "model": positive, "controls": dict(zip(FAULTS, controls))}
    (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    if args.check:
        require(json.loads((HERE / "summary.json").read_text()) == summary, "Review the changed result")
    print(f"FreezeSafety passed, {positive['distinctStates']} states, "
          f"{len(WITNESSES)} witnesses, {len(controls)} faults detected. Evidence in {out}")


if __name__ == "__main__":
    main()

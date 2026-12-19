"""Reproduce the two IC maker-disconnect properties and deliberate faults."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "Disconnect.tla"
JAR = Path(os.environ.get("TLC_JAR") or HERE.parents[1] / "multidex/target/tools/tla2tools.jar").resolve()
JAR_HASH = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
WITNESSES = (
    "NeverDefault", "NeverZero", "NeverExact", "NeverPartial", "NeverHard",
    "NeverDisarm", "NeverBeforeEntry", "NeverClamp", "NeverIntruder", "NeverCancel",
    "NeverOldDeadline", "NeverReplay", "NeverRejected", "NeverRebuilt",
    "NeverRenewed", "NeverPaused", "NeverStaleArm", "NeverPausedArm",
)
FAULTS = ("stall", "legacy", "late", "revive", "foreign", "partial", "hard",
          "replay", "reject", "disarm", "passive", "keep", "split", "generation", "rollback")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def run(root, case):
    path = root / case
    temporal = case in ("progress", "stall")
    cfg = HERE / ("Progress.cfg" if temporal else "Disconnect.cfg")
    witnesses = WITNESSES if case == "safety" else ()
    command = ["cdk-rsx", "model", "check", "--target", "ic", "--model", str(MODEL),
               "--tlc-jar", str(JAR), "--out-dir", str(path)]
    if case in FAULTS:
        content = cfg.read_text().replace('"none"', f'"{case}"')
        cfg = root / f"{case}.cfg"
        cfg.write_text(content)
    command += ["--config", str(cfg)]
    for name in witnesses:
        command += ["--witness", name]
    completed = subprocess.run(command, capture_output=True, text=True, timeout=360)
    log = root / f"{case}.log"
    log.write_text(completed.stdout + completed.stderr)
    require((path / "summary.json").is_file(), f"Missing result. See {log}")
    report = json.loads((path / "summary.json").read_text())
    require(report["target"] == "ic" and report["standards"] == []
            and report["module"] == "Disconnect" and report["invariants"] == ["WalletSafe"]
            and report["properties"] == (["Cleanup"] if temporal else [])
            and report["configSha256"] == sha(cfg) and report["jarSha256"] == JAR_HASH
            and report["sourceSha256"]["Disconnect.tla"] == sha(MODEL)
            and {"ICRules", "ICClock", "Rechain"} <= set(report["loadedModules"]),
            f"Wrong target, source or module for {path}")
    if case in FAULTS:
        trace = report.get("counterexample", {})
        valid = (trace.get("properties") == ["Cleanup"] and "cycleStart" in trace
                 if temporal else trace.get("invariant") == "WalletSafe" and trace["initial"] is False)
        require(completed.returncode == 1 and report["status"] == "refuted"
                and valid and trace["actions"], f"Missing fault detection in {path}")
        return {"config": sha(cfg), "refuted": "Cleanup" if temporal else "WalletSafe"}
    require(completed.returncode == 0 and report["status"] == "bounded", f"Check failed in {path}")
    safety, *rows = report["results"]
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded"
            and safety["queuedAtExit"] == 0 and safety["distinctStates"] > 0,
            f"Incomplete state search in {path}")
    require(tuple(row["case"] for row in rows) == witnesses
            and all(row["outcome"] == "witness" and row["actions"]
                    and row["expectedViolation"] == row["case"] for row in rows),
            f"Witness mismatch in {path}")
    return {"config": sha(cfg), "distinctStates": safety["distinctStates"],
            "witnesses": list(witnesses), "outcome": "bounded",
            "modules": {name: report["sourceSha256"][name + ".tla"]
                        for name in ("Disconnect", "ICRules", "ICClock", "Rechain")}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="Fresh evidence directory")
    parser.add_argument("--check", action="store_true", help="Compare reviewed summary")
    parser.add_argument("--jobs", type=int, default=4, choices=range(1, 9))
    args = parser.parse_args()
    require(JAR.is_file() and sha(JAR) == JAR_HASH, "Set TLC_JAR to the SDK-pinned TLA+ 1.7.4 JAR")
    cli = subprocess.check_output(["cdk-rsx", "--version"], text=True).strip()
    require(cli == "cdk-rsx-cli 0.1.5", f"Unexpected CLI {cli}")
    require(tuple(re.findall(r"^(Never\w+) ==", MODEL.read_text(), re.M)) == WITNESSES,
            "The reviewed witness inventory differs from the model")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(args.jobs) as pool:
        safety, progress, *controls = pool.map(lambda case: run(out, case), ["safety", "progress", *FAULTS])
    require(safety["modules"] == progress["modules"], "Design inputs changed during verification")
    summary = {"cli": cli, "jar": JAR_HASH, "target": "ic", "runner": sha(Path(__file__)),
               "WalletSafe": safety, "Cleanup": progress, "controls": dict(zip(FAULTS, controls))}
    (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    if args.check:
        require(json.loads((HERE / "summary.json").read_text()) == summary, "Review the changed result")
    print(f"WalletSafe passed, {safety['distinctStates']} states. Cleanup passed, "
          f"{progress['distinctStates']} states. {len(WITNESSES)} witnesses and "
          f"{len(controls)} faults detected. Evidence in {out}")


if __name__ == "__main__":
    main()

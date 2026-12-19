"""Run the private Rechain rehearsal in a fresh local snapshot.

Review this script and the proof plan before running. Requires the pinned
Rust targets, locked Node dependencies, TLC_JAR and POCKET_IC_BIN.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[2]
PLAN = ROOT / "tools/audit/proof"


def stage():
    inputs = tomllib.loads((PLAN / "verification.toml").read_text())["inputs"]
    (ROOT / "target").mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="audit-", dir=ROOT / "target"))
    print(work, flush=True)
    for name in [*inputs, "test/node_modules"]:
        if name.startswith("target/ledger/"):
            continue  # Rebuild the fixture from the same source snapshot.
        src = PLAN if name == "proof" else ROOT / name
        dst = work / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
    return work


def check(work):
    (work / "target").mkdir(exist_ok=True)
    env = dict(os.environ)
    env.pop("RANGESWAP_AUDIT_DIR", None)

    def run(label, *args):
        path = work / "target" / (label + ".log")
        with path.open("x") as log:
            result = subprocess.run(args, cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
        output = path.read_text()
        if result.returncode:
            raise SystemExit(f"{label} failed, see {path}\n{output[-1800:]}")
        print(f"{label} passed", flush=True)
        return output

    run("ledger", "cargo", "build", "--locked", "--offline", "--release",
        "--manifest-path", "peers/ledger/Cargo.toml", "--target-dir", "target/ledger",
        "--target", "wasm32-unknown-unknown")
    run("design-doctor", "cdk-rsx", "proof", "doctor", "--design-only")
    run("design", "cdk-rsx", "proof", "check", "--design-only", "--out-dir", "target/design")
    run("doctor", "cdk-rsx", "proof", "doctor")
    run("checks", "cdk-rsx", "proof", "check", "--offline", "--out-dir", "target/checks")
    manifest = "target/checks/build/rangeswap.manifest.json"
    run("artifact", "cdk-rsx", "verify", manifest)
    # Keep private action bytes off stdout and out of retained reports.
    with tempfile.TemporaryDirectory(dir=work / "target") as private:
        env["RANGESWAP_AUDIT_DIR"] = private
        run("keep", "cdk-rsx", "upgrade", "rehearse", "--baseline", manifest,
            "--candidate", manifest, "--scenario", "test/audit.mjs", "--output", "target/keep.json")
        report = json.loads((work / "target/keep.json").read_text())
        if report["status"] != "PASS" or not report["stages"][-1]["verified"]:
            raise SystemExit("The retained prefix was not verified")
        replay = run("replay", "cargo", "test", "--offline", "--locked", "--lib",
                     "book::audit::tests", "--", "--include-ignored", "--nocapture")
        if "test result: ok. 2 passed" not in replay or replay.count("Verified ") != 3:
            raise SystemExit("Expected both native checks and all three snapshots")
        print(replay)


if __name__ == "__main__":
    check(stage())

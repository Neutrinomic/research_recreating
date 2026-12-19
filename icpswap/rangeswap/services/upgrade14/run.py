"""Replay the J21 design and local application checks in one RSX plan.

Stage reviewed files in a private sibling so that relative dependencies stay
the same. Preserve the pre-implementation manifest and its evidence in place.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[1]
TARGET = APP / "target"
BUILD = "../../target/reg14-strict/final/build/registry.manifest.json"
sys.path.insert(0, str(ROOT))
import audit

PATHS = ("direct", "single", "linked", "series", "chain")
FAULTS = ("edit", "stopped", "lost", "custody")
CLAIMS = ["PlanBound", "SameAccess", "SerialPins", "GuardedKeep"]
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
ORDER_CASES = {"orders-before":"order-exit.mjs", "orders-interior":"order-exit.mjs",
               "orders-bounce":"order-bounce.mjs", "orders-dust":"order-dust.mjs",
               "orders-controls":"order-controls.mjs", "orders-capacity":"order-capacity.mjs"}
CONNECTED = {"connected":"connect-scene.mjs", "funded":"connect-funded.mjs", "drift":"connect-drift.mjs"}
RETURNS = {"returns":"return-scene.mjs", "return-drift":"return-drift.mjs"}
CASES = {**{k: "paths.mjs" for k in PATHS}, **{k: "interrupt.mjs" for k in FAULTS},
         "empty-inventory": "observe.test.mjs", **ORDER_CASES, **CONNECTED, **RETURNS}
TESTS = ["return-blocks.test.mjs", "return-rows.test.mjs", "return-pin.test.mjs",
         "connect-history.test.mjs", "order-inventory.test.mjs", "images.test.mjs", "plan.test.mjs", "journal.test.mjs", "interruption.test.mjs", "operator.test.mjs"]
FILES = ["returns/DESIGN.md", "return-blocks.mjs", "return-rows.mjs", "return-pin.mjs",
         "connected/DESIGN.md", "connect.mjs", "connect-history.mjs", "connect-catalog.mjs",
         "orders/DESIGN.md", "order-inventory.mjs", "audit.py", "run.py", "DESIGN.md", "Revisions.smt2", "revisions.log", "dependencies.sha256",
         "coordinator.mjs", "fixture.mjs", "images.mjs", "journal.mjs", "lineage.mjs",
         "local.mjs", "observe.mjs", "plan.mjs", "operator.mjs", *TESTS, *sorted(set(CASES.values()))]


def sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def expanded():
    base = (ROOT / "proof/verification.toml").read_text()
    header = 'version = 1\ninputs = ["proof"]'
    extensions = ["orders/proof", "connected/proof", "returns/proof"]
    for folder in extensions:
        plan = (ROOT / folder / "verification.toml").read_text()
        audit.require(plan.startswith(header), folder + " model header")
        base += plan[len(header):].replace('"proof/', '"' + folder + '/')
    tasks = [
        ("dependencies", ["sha256sum", "--check", "--strict", "dependencies.sha256"]),
        ("releases", ["env", "--chdir=../registry14/profile", "sha256sum",
                      "--check", "--strict", "--quiet", "inputs.sha256"]),
        ("artifacts", ["python3", "-IB", "../journeys14/exact/offline.py"]),
        ("native", ["node", "--test", *TESTS]),
    ]
    for key, scenario in CASES.items():
        env = []
        if key in PATHS:
            env = ["env", "RANGESWAP_PATH=" + key]
        if key in FAULTS:
            env = ["env", "RANGESWAP_INTERRUPT=" + key]
        if key in ("orders-before", "orders-interior"):
            env = ["env", "RANGESWAP_AT_INTERIOR=" + str(int(key == "orders-interior"))]
        tasks.append((key, [*env, "{cli}", "test", "--artifact", BUILD, "--scenario",
                            scenario, "--pocket-ic", "{pocketic}", "--output", "{out}.json"]))
    result = base.replace('inputs = ["proof"]', 'inputs = ' + json.dumps(["proof", *extensions, *FILES]))
    for name, cmd in tasks:
        result += '\n[[check]]\nname = "' + name + '"\nkind = "custom"\n'
        claims = CLAIMS.copy()
        if name in ORDER_CASES or name == "native":
            claims.append("SameInventory")
        if name in ORDER_CASES and name != "orders-controls":
            claims.append("UniqueExit")
        if name in CONNECTED:
            claims.extend(["SameInventory", "ContiguousDelivery", "IndependentCatalog"])
        if name in RETURNS:
            claims.append("ReturnContinuity")
        result += "claims = " + json.dumps(claims) + "\ncommand = " + json.dumps(cmd) + "\n"
    return result


def prepared():
    subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "dependencies.sha256"],
                   cwd=ROOT, check=True)
    subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "inputs.sha256"],
                   cwd=ROOT.parent / "registry14/profile", check=True)
    audit.require(sha(shutil.which("cdk-rsx")) == audit.CLI, "RSX CLI")
    audit.require(sha(os.environ["TLC_JAR"]) == audit.JAR, "TLC JAR")
    audit.require(sha(os.environ["POCKET_IC_BIN"]) == POCKET, "PocketIC")
    print("Original design", audit.check_design(audit.DEFAULT), flush=True)
    audit.check_revisions()


def run():
    prepared()
    output = Path(tempfile.mkdtemp(dir=ROOT / "target", prefix="batch-"))
    print(output, flush=True)
    paths = dict(POOL_DIR="candidate9", POOL_FRESH_DIR="candidate10", POOL_SUCCESSOR_DIR="upgrade910",
                 C11="candidate11", C12="candidate12", C13="candidate13")
    for suffix in ("1011", "911", "1112", "101112", "91112", "1213", "111213", "10111213", "9111213"):
        paths["U" + suffix] = "upgrade" + suffix
    env = {k: v for k, v in os.environ.items() if not k.startswith("RANGESWAP_")}
    env.update({"RANGESWAP_" + k: str(TARGET / name) for k, name in paths.items()})
    env.update(CARGO_NET_OFFLINE="true", npm_config_offline="true")
    with tempfile.TemporaryDirectory(dir=ROOT.parent, prefix=".verify-registered-") as work:
        stage = Path(work)
        shutil.copytree(ROOT / "proof", stage / "proof")
        shutil.copytree(ROOT / "orders/proof", stage / "orders/proof")
        shutil.copytree(ROOT / "connected/proof", stage / "connected/proof")
        shutil.copytree(ROOT / "returns/proof", stage / "returns/proof")
        for file in FILES:
            shutil.copyfile(ROOT / file, stage / file)
        (stage / "node_modules").symlink_to(APP / "test/node_modules", target_is_directory=True)
        for folder in (stage / "proof", output):
            (folder / "verification.toml").write_text(expanded())
        for name, args in [("doctor", []), ("check", ["--offline", "--out-dir", str(output / "checks")])]:
            with (output / (name + ".log")).open("xb") as log:
                subprocess.run(["cdk-rsx", "proof", name, *args], cwd=stage, env=env,
                               stdout=log, stderr=subprocess.STDOUT, check=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--print-plan", action="store_true")
    args = parser.parse_args()
    if args.print_plan:
        print(expanded(), end="")
    else:
        print("RSX output", run())

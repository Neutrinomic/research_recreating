"""Replay the bounded model, wallet tests and installed local ledger scenarios."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import models
from models import audit, require, digest

POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CASES = {
    "returns": ("../../../target/candidate14/rangeswap.manifest.json", "registered.mjs"),
    "renewal": ("../../../target/reg14-strict/final/build/registry.manifest.json", "renewal.mjs"),
}
FILES = ["DESIGN.md", "models.py", "run.py", "dependencies.sha256",
         "checkpoint.mjs", "finder.mjs", "observe.mjs", "select.mjs",
         "finder.test.mjs", "select.test.mjs", "registered.mjs", "renewal.mjs", "renewal/fixture.mjs"]


def sha(path):
    return digest(Path(path).read_bytes())


def expanded():
    source = (ROOT / "proof/verification.toml").read_text()
    require(source.startswith('version = 1\ninputs = ["proof"]'), "original design plan")
    plan = source.replace('inputs = ["proof"]', 'inputs = ' + json.dumps(["proof", *FILES]))
    tasks = {
        "dependencies": ["sha256sum", "--check", "--strict", "dependencies.sha256"],
        "releases": ["env", "--chdir=../../registry14/profile", "sha256sum", "--check",
                     "--strict", "--quiet", "inputs.sha256"],
        "artifacts": ["python3", "-IB", "../../journeys14/exact/offline.py"],
        "native": ["node", "--test", "finder.test.mjs", "select.test.mjs", "../value.test.mjs"],
    }
    for name, (artifact, scenario) in CASES.items():
        tasks[name] = ["{cli}", "test", "--artifact", artifact, "--scenario", scenario,
                       "--pocket-ic", "{pocketic}", "--output", "{out}.json"]
    for name, command in tasks.items():
        plan += '\n[[check]]\nname = "' + name + '"\nkind = "custom"\nclaims = ["LookupSafe"]\n'
        plan += "command = " + json.dumps(command) + "\n"
    return plan


def run():
    for path in [ROOT / "dependencies.sha256", ROOT.parents[1] / "registry14/profile/inputs.sha256"]:
        subprocess.run(["sha256sum", "--check", "--strict", "--quiet", path.name],
                       cwd=path.parent, check=True)
    require(sha(shutil.which("cdk-rsx")) == audit.CLI, "RSX CLI")
    require(sha(os.environ["TLC_JAR"]) == audit.JAR, "TLC JAR")
    require(sha(os.environ["POCKET_IC_BIN"]) == POCKET, "PocketIC")
    require(models.check() == json.loads((ROOT / "target/design-audit.json").read_bytes()),
            "design check")
    output = Path(tempfile.mkdtemp(dir=ROOT / "target", prefix="batch-"))
    print(output, flush=True)
    env = {k:v for k,v in os.environ.items() if not k.startswith("RANGESWAP_")}
    env.update(CARGO_NET_OFFLINE="true", npm_config_offline="true")
    with tempfile.TemporaryDirectory(dir=ROOT.parent, prefix=".verify-receipts-") as work:
        stage = Path(work)
        shutil.copytree(ROOT / "proof", stage / "proof")
        for file in FILES:
            (stage / file).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(ROOT / file, stage / file)
        plan = expanded()
        for folder in (stage / "proof", output):
            (folder / "verification.toml").write_text(plan)
        for name, args in [("doctor", []), ("check", ["--offline", "--out-dir", str(output / "checks")])]:
            with (output / (name + ".log")).open("xb") as log:
                subprocess.run(["cdk-rsx", "proof", name, *args], cwd=stage, env=env,
                               stdout=log, stderr=subprocess.STDOUT, check=True)
    return output


if __name__ == "__main__":
    print("RSX output", run())

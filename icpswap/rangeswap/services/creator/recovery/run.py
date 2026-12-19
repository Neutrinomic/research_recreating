"""Replay the creator wallet proofs and four local registry installations."""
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
Z3 = "83c45d593a796f35d053a2e6830e8f56f6068e2b9311ca933d423a05eb372037"
CASES = {route: ("../../../target/reg14-strict/final/build/registry.manifest.json", "registered.mjs")
         for route in ("stage","pull","withdraw","shared")}
FILES = ["DESIGN.md", "models.py", "run.py", "dependencies.sha256", "accounting/Creator.smt2",
         "controls.mjs", "fixture.mjs", "registered.mjs", "recovery.mjs", "journal.mjs", "select.mjs",
         "journal.test.mjs", "select.test.mjs"]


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
        "accounting": ["z3", "-smt2", "accounting/Creator.smt2"],
        "native": ["node", "--test", "journal.test.mjs", "select.test.mjs", "../pricing/client.test.mjs",
                   "../growth/client.test.mjs", "../client.test.mjs", "../../receipts/value.test.mjs"],
    }
    for name, (artifact, scenario) in CASES.items():
        tasks[name] = ["env", "RANGESWAP_CREATOR_ROUTE=" + name, "{cli}", "test",
                       "--artifact", artifact, "--scenario", scenario,
                       "--pocket-ic", "{pocketic}", "--output", "{out}.json"]
    for name, command in tasks.items():
        plan += '\n[[check]]\nname = "' + name + '"\nkind = "custom"\nclaims = ["CreatorSafe"]\n'
        plan += "command = " + json.dumps(command) + "\n"
    return plan


def run():
    for path in [ROOT / "dependencies.sha256", ROOT.parents[1] / "registry14/profile/inputs.sha256"]:
        subprocess.run(["sha256sum", "--check", "--strict", "--quiet", path.name],
                       cwd=path.parent, check=True)
    require(sha(shutil.which("z3")) == Z3, "Z3")
    require(sha(shutil.which("cdk-rsx")) == audit.CLI, "RSX CLI")
    require(sha(os.environ["TLC_JAR"]) == audit.JAR, "TLC JAR")
    require(sha(os.environ["POCKET_IC_BIN"]) == POCKET, "PocketIC")
    require(models.check() == json.loads((ROOT / "target/design-audit.json").read_bytes()),
            "design check")
    output = Path(tempfile.mkdtemp(dir=ROOT / "target", prefix="batch-"))
    print(output, flush=True)
    env = {k:v for k,v in os.environ.items() if not k.startswith("RANGESWAP_")}
    env.update(CARGO_NET_OFFLINE="true", npm_config_offline="true")
    with tempfile.TemporaryDirectory(dir=ROOT.parent, prefix=".verify-creator-") as work:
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

"""Run the pinned IC and ICRC example configurations independently of the app."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import mkdtemp

ROOT = Path(__file__).resolve().parents[1]
PIN = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
FAMILIES = {"targets/ic/examples": 28, "standards/icrc/examples": 4}
FLAGS = ["--target", "ic", "--standard", "icrc"]


def check(config, jar, run):
    model = config.with_suffix(".tla")
    dest = run / model.stem
    command = ["cdk-rsx", "model", "check", *FLAGS, "--tlc-jar", jar,
               "--model", model, "--config", config, "--out-dir", dest]
    log = run / (model.stem + ".txt")
    with log.open("x") as stream:
        result = subprocess.run(command, stdout=stream, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(f"Check failed for {model.stem}. See {log}")
    report = json.loads((dest / "summary.json").read_text())
    safety, = report["results"]
    if not (report["status"] == safety["outcome"] == "bounded"
            and report["target"] == "ic" and report["standards"] == ["icrc"]
            and report["module"] == model.stem and model.stem in report["loadedModules"]
            and report["jarSha256"] == PIN and report["invariants"]
            and report["sourceSha256"][model.name] == sha256(model.read_bytes()).hexdigest()
            and report["configSha256"] == sha256(config.read_bytes()).hexdigest()
            and safety["queuedAtExit"] == safety["exitCode"] == 0):
        raise RuntimeError(f"Unexpected evidence for {model.stem}. See {dest}")
    print(f'{model.stem} passed ({safety["distinctStates"]} states)', flush=True)
    return {key: report[key] for key in ("module", "invariants", "properties", "loadedModules")} | {
        "config": str(config.relative_to(run / "kit" / "verification")),
        "states": safety["distinctStates"],
    }


def main():
    jar = Path(os.environ["TLC_JAR"]).resolve(strict=True)
    if sha256(jar.read_bytes()).hexdigest() != PIN:
        raise SystemExit("Expected the pinned TLA+ tools 1.7.4 JAR")
    version = subprocess.check_output(["cdk-rsx", "--version"], text=True).strip()
    if version != "cdk-rsx-cli 0.1.5":
        raise SystemExit(f"Review the reference inventory before using {version}")
    target = ROOT / "target"
    target.mkdir(exist_ok=True)
    run = Path(mkdtemp(prefix="reference-", dir=target))
    print(run, flush=True)
    subprocess.run(["cdk-rsx", "model", "export", *FLAGS, run / "kit"], check=True)
    kit = run / "kit" / "verification"
    configs = []
    for family, expected in FAMILIES.items():
        found = sorted((kit / family).glob("*.cfg"))
        if len(found) != expected:
            raise RuntimeError(f"Expected {expected} configurations in {family}, got {len(found)}")
        configs.extend(found)
    with ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(executor.map(lambda c: check(c, jar, run), configs))
    required = {p.stem for family in FAMILIES for p in (kit / family).parent.glob("*.tla")}
    loaded = {name for row in rows for name in row["loadedModules"]}
    if required - loaded:
        raise RuntimeError(f"Unloaded IC or ICRC libraries: {sorted(required - loaded)}")
    output = run / "inventory.json"
    output.write_text(json.dumps(rows, indent=2) + "\n")
    print(f"Verified {len(rows)} examples. See {output}")


if __name__ == "__main__":
    main()

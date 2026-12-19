"""Rebuild one unseeded C14 image from the reviewed inputs at a new permanent path."""
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
REFERENCE = APP / "target/candidate14/rangeswap.manifest.json"
APPROVED = APP / "services/owner-activity/target/build-a663kpx2/candidate"
RECIPE = APP / "services/owner-activity/build_local.py"
OLD_LABEL = APP / "target/src-candidate13"
OUT = HERE / "target"
SOURCE = OUT / "source"
OUTPUT = OUT / "build"
INTERMEDIATE = OUT / "intermediate"
CARGO_TARGET = SOURCE / "target"
C14 = "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a"
BUILDER = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
EXTRAS = ["target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
          "target/trusted_cycles.wasm"]


def require(condition, label):
    if not condition:
        raise ValueError(f"mismatch or missing input for {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    return sha256(path.read_bytes()).hexdigest()


def sources():
    require(digest(REFERENCE) == C14 and digest(RECIPE) ==
            "0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05", "C14 reference")
    manifest = json.loads(REFERENCE.read_bytes())
    build = manifest["canonicalBuild"]
    require(build["manifest_path"] == str(OLD_LABEL / "Cargo.toml")
            and build["features"] == build["feature_options"] == [] and
            "upgrade_from" not in build["compatibility"], "unseeded fresh image")
    records = {}
    for entry in manifest["sources"]:
        p = Path(entry["path"])
        if p.is_relative_to(OLD_LABEL):
            rel = p.relative_to(OLD_LABEL)
            require(".." not in rel.parts and rel not in records, rel)
            records[rel] = entry["sha256"]
    require(len(records) == 584 and {str(k) for k in records if k.parts[0] == "target"} == set(EXTRAS),
            "complete 584-file source closure")
    return records


def build():
    records = sources()
    cli = Path(shutil.which("cdk-rsx")).resolve()
    require(digest(cli) == BUILDER, cli)
    require(not OUT.exists(), "choose a clean, unused directory")
    for rel, expected in records.items():
        require(digest(APPROVED / rel) == expected, rel)
    OUT.mkdir()
    temp = OUT / "tmp"
    temp.mkdir()
    INTERMEDIATE.mkdir()
    for rel, expected in records.items():
        dest = SOURCE / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(APPROVED / rel, dest)
        require(digest(dest) == expected, dest)
    require(not INTERMEDIATE.is_relative_to(CARGO_TARGET) and not SOURCE.is_relative_to(CARGO_TARGET),
            "separate Cargo build directory")
    env = {**os.environ, "CARGO_TARGET_DIR": str(CARGO_TARGET),
           "CARGO_BUILD_BUILD_DIR": str(INTERMEDIATE), "CARGO_NET_OFFLINE": "true",
           "TMPDIR": str(temp), "TEMP": str(temp), "TMP": str(temp)}
    for k in ("RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS"):
        env.pop(k, None)
    args = ["build", "--offline", "--locked", "--name", "rangeswap", "--archive-sources"]
    for entry in EXTRAS:
        args += ["--source-file", entry]
    args += ["--out-dir", str(OUTPUT)]
    def invoke(log, command):
        print(log, flush=True)
        with (OUT / log).open("x") as stream:
            subprocess.run([str(cli), *command], cwd=SOURCE, env=env, check=True,
                           stdout=stream, stderr=subprocess.STDOUT)
    invoke("build.log", args)
    invoke("verify.log", ["verify", str(OUTPUT / "rangeswap.manifest.json")])
    for rel, expected in records.items():
        require(digest(APPROVED / rel) == digest(SOURCE / rel) == expected, rel)
    print("verified fresh build", digest(OUTPUT / "rangeswap.wasm"), flush=True)


if __name__ == "__main__":
    build()

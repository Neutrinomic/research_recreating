"""Re-verify the frozen C14 builds. Optional clean rebuild in a private local mount."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
LABEL = APP / "target/src-candidate13"
SOURCE = APP / "services/owner-activity/target/build-a663kpx2/candidate"
ORIGINALS = SOURCE.parent
BASE = APP / "target/candidate13/rangeswap.manifest.json"
C14 = APP / "target/candidate14/rangeswap.manifest.json"
KEEP = APP / "target/upgrade1314/rangeswap.manifest.json"
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PINS = {
    BW: "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    BASE: "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
    C14: "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a",
    APP / "services/registry14/pool/archive.json": "8239b377d70386713246687f4b5535103e3b851b19dbd0fd59f8782724cb0f2e",
    KEEP: "7ea49e0c2b76cfed2071af6e40f0b7a09bb8a3026b20014fb143466a7ac2d78a",
}
EXTRAS = ["target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
          "target/trusted_cycles.wasm"]


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    with path.open("rb") as f:
        return sha256(f.read()).hexdigest()


def sources():
    for path, expected in PINS.items():
        require(digest(path) == expected, path)
    reviewed = {}
    manifest = json.loads(C14.read_bytes())
    for item in manifest["sources"]:
        full = Path(item["path"])
        if full.is_relative_to(LABEL):
            key = full.relative_to(LABEL)
            require(".." not in key.parts and key not in reviewed, key)
            require(digest(SOURCE / key) == item["sha256"], key)
            reviewed[key] = item["sha256"]
    require(len(reviewed) == 584 and {str(k) for k in reviewed if k.parts[0] == "target"} == set(EXTRAS),
            "archived pool source list")
    return reviewed


def invoke(bindings, args, log=None):
    cmd = [BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev",
           "--proc", "/proc", "--tmpfs", "/tmp", *bindings, "--chdir", LABEL, CLI, *args]
    env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               CARGO_TARGET_DIR=str(LABEL / "target"), LANG="C.UTF-8")
    if log is None:
        return subprocess.check_output(cmd, env=env)
    with log.open("xb") as f:
        result = subprocess.run(cmd, env=env, stdout=f, stderr=subprocess.STDOUT)
        require(result.returncode == 0, log)


def verify_originals():
    paths = ["--ro-bind", SOURCE, LABEL]
    checks = [
        ("verified-fresh", ["verify", C14]), ("verified-keep", ["verify", KEEP]),
        ("preflight", ["upgrade", "preflight", "--baseline", BASE, "--candidate", KEEP])
    ]
    fees = APP / "services/fees-v4/target"
    for manifest, receipt in [
        ("services/fees-v4/target/exact/build/fees", "verified.log"),
        ("target/reg14-strict/final/build/registry", "candidate.verify"),
        ("target/index/catalog-growth-v2/build/catalog", "candidate.verify"),
    ]:
        path = APP / (manifest + ".manifest.json")
        bindings = []
        if path.is_relative_to(fees):
            bindings = ["--ro-bind", fees / "rehearsal/service", APP / "services/fees"]
        require(invoke(bindings, ["verify", path]) == (path.parents[1] / receipt).read_bytes(), path)
    for name, args in checks:
        require(invoke(paths, args) == (ORIGINALS / (name + ".log")).read_bytes(), name)


def verify_older_paths():
    # The same archived C14 source set was built under four other compiler paths.
    pairs = json.loads((APP / "services/registry14/pool/archive.json").read_bytes())["pairs"]
    require(len(pairs) == 4, "four earlier lineages")
    for previous, record in pairs.items():
        baseline = APP / "target" / previous / C14.name
        candidate = APP / "target" / record["target"] / C14.name
        require(digest(baseline) == record["baseline"]["manifest"], previous)
        require(digest(candidate) == record["candidate"]["manifest"], record["target"])
        manifest = json.loads(candidate.read_bytes())
        label = Path(manifest["canonicalBuild"]["manifest_path"]).parent
        require(label.parent == LABEL.parent and label.name in {f"src-candidate{i}" for i in range(9, 13)}, label)
        outputs = APP / record["logs"]["directory"]
        for log, args in [
            ("verified-keep.log", ["verify", candidate]),
            ("preflight.log", ["upgrade", "preflight", "--baseline", baseline, "--candidate", candidate]),
        ]:
            require(digest(outputs / log) == record["logs"]["sha256"][log], log)
            actual = invoke(["--ro-bind", SOURCE, label], args)
            require(actual == (outputs / log).read_bytes(), outputs / log)


def rebuild(reviewed):
    target = HERE / "target"
    target.mkdir(exist_ok=True)
    require(target.resolve() == target, target)
    folder = Path(tempfile.mkdtemp(dir=target, prefix="run-"))
    print(folder, flush=True)
    work, build = folder / "source", folder / "build"
    build.mkdir()
    for key, expected in reviewed.items():
        dest = work / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(SOURCE / key, dest)
        require(digest(dest) == expected, dest)
    paths = ["--bind", work, LABEL, "--bind", build, C14.parent]
    args = ["build", "--offline", "--locked", "--name", "rangeswap", "--archive-sources"]
    for entry in EXTRAS:
        args += ["--source-file", entry]
    invoke(paths, [*args, "--out-dir", C14.parent], folder / "build.log")
    invoke(paths, ["verify", C14], folder / "verify.log")
    require((folder / "verify.log").read_bytes() == (ORIGINALS / "verified-fresh.log").read_bytes(),
            "fresh compiler or installed module")
    require(reviewed == sources(), "unchanged originals")
    for key, expected in reviewed.items():
        require(digest(work / key) == expected, key)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rebuild", action="store_true")
    options = parser.parse_args()
    files = sources()
    verify_originals()
    verify_older_paths()
    print("All four services, five C14 upgrade images and five preflights matched the CLI receipts.", flush=True)
    if options.rebuild:
        rebuild(files)

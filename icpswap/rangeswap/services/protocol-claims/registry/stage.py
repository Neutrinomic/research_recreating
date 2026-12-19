"""Build registry V7 offline at the V6 compiler paths, or repeat --verify-only.

Run from the prepared workspace. A build creates target/exact once. The only
writable project paths inside the build namespace are three new directories
there. Historical source, compiler cache and release receipts stay untouched.
"""
import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import shutil
import subprocess


HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
LABEL = APP / "services/registry"
CARGO = APP / "target/registry"
V6 = APP / "services/registry-v6/target/exact"
POOL = HERE.parent / "target/exact"
C15 = "6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069"
BASE = V6 / "build/registry.manifest.json"
OUT = HERE / "target/exact"
SOURCE = OUT / "service"
CANDIDATE = OUT / "build/registry.manifest.json"
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PINS = {
    POOL / "build/rangeswap.wasm": C15,
    POOL / "fresh/rangeswap.wasm": C15,
    POOL / "build/rangeswap.manifest.json": "a7a9583b81123f11fd754871b8d1fb73a80373c9e48bfe08e9f929a66416ce61",
    POOL / "fresh/rangeswap.manifest.json": "cd2d682dc9b8b460cdf2507dfe88cee02b3bad608d4d8ea1b095ad81cb2b9864",
    POOL / "preflight.log": "b2dc7ad3f0322fd126846634050767c4c1ddee99552537dfbd7550fc143d0338",
    POOL / "verified-fresh.log": "83413f0a7e5daa139791f87efaf84f8fa483796095aeac7be755452309599c9d",
    POOL / "verified-keep.log": "a0b5001d1d7e75913e0d50be1413f9d0cfcb8a043386ac3c251a9cc7247ee202",
    BW: "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    BASE: "151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a",
    BASE.with_name("registry.wasm"): "d90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2",
    V6 / "verified.log": "179bae3783bf7420add63c3cc917acc2a1fedc9424e6dd92b0f7a036a882483d",
}


def require(ok, label):
    if not ok:
        raise RuntimeError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def inputs():
    for path, expected in PINS.items():
        require(digest(path) == expected, path)
    policy = read(POOL / "preflight.log")
    require(policy["status"] == "compiler-policy-match" and policy["baseline"]["wasm_sha256"]
            == "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369", "C14 baseline")
    require(policy["candidate"] == read(POOL / "verified-keep.log")
            and policy["candidate"]["wasm_sha256"] == read(POOL / "verified-fresh.log")["wasm_sha256"]
            == C15, "C15 fresh and KEEP receipts")
    for folder in (LABEL, CARGO):
        require(folder.is_dir() and folder.resolve() == folder, folder)
    require(OUT.resolve() == OUT, OUT)
    baseline = read(BASE)
    prior = {Path(s["path"]): s["sha256"] for s in baseline["sources"]}
    # Keep every shared fixture from V6, including the 15 registry14 scenarios.
    shared = {p: h for p, h in prior.items() if p.is_relative_to(APP)
              and not p.is_relative_to(LABEL)
              and p.parent != APP / "target/reg14-strict/final/build"}
    require(len(shared) == 19, "V6 shared fixtures")
    for p, h in shared.items():
        require(digest(p) == h, p)
    # Preserve the reviewed V6 source archive. Replace only the policy and
    # regression tests. Stage historical and current proof inputs separately.
    files = {}
    for p, h in prior.items():
        if p.is_relative_to(LABEL):
            key = p.relative_to(LABEL)
            old = V6 / "service" / key
            require(digest(old) == h, old)
            files[key] = (old, h)
    for name in ("observation.rs", "rotation.rs", "book/rotation.rs", "book/governance.rs", "book/tests.rs"):
        key = Path("src") / name
        require(key in files, key)
        files[key] = (HERE / key, digest(HERE / key))
    files[Path("stage7.py")] = (HERE / "stage.py", digest(HERE / "stage.py"))
    for p in sorted((HERE / "proof").iterdir()):
        key = Path("proof/rotation15") / p.name
        require(key not in files, key)
        files[key] = (p, digest(p))
    return files, shared


def invoke(source, command, *, build=False):
    args = [BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    if build:
        args += ["--bind", source, LABEL, "--bind", OUT / "cargo", CARGO,
                 "--bind", CANDIDATE.parent, CANDIDATE.parent]
    elif source != LABEL:
        args += ["--ro-bind", source, LABEL]
    args += ["--chdir", LABEL, CLI, *command]
    env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               CARGO_TARGET_DIR=str(CARGO), LANG="C.UTF-8")
    if build:
        with (OUT / "build.log").open("xb") as log:
            subprocess.run(args, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    else:
        return subprocess.check_output(args, env=env)


def build(files, shared):
    OUT.mkdir(parents=True)
    cache = V6 / "cargo"
    if cache.is_dir() and not any(p.is_symlink() for p in cache.rglob("*")):
        shutil.copytree(cache, OUT / "cargo")
    else:
        (OUT / "cargo").mkdir()
    CANDIDATE.parent.mkdir()
    extras = [os.path.relpath(p, LABEL) for p in shared]
    for key, (src, h) in files.items():
        dest = SOURCE / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
        require(digest(dest) == h, key)
        if key.parts[0] in ("test", "proof", "stage.py", "stage7.py"):
            extras.append(key)
    cmd = ["build", "--offline", "--locked", "--name", "registry", "--archive-sources",
           "--upgrade-from", BASE, "--out-dir", CANDIDATE.parent]
    for extra in extras:
        cmd.extend(["--source-file", extra])
    print(OUT / "build.log", flush=True)
    invoke(SOURCE, cmd, build=True)


def wire(manifest):
    """Compare method contracts independently of generated DTO numbering."""
    w = read(manifest.with_name("registry.wire.json"))

    def expand(v):
        if isinstance(v, list):
            return [expand(x) for x in v]
        if isinstance(v, dict):
            if v.get("k") == "ref":
                require(set(v) == {"k", "name"}, "Wire reference")
                return expand(w["types"][v["name"]])
            return {k:expand(x) for k,x in v.items()}
        return v

    methods = {m["name"]: expand(m) for m in w["methods"]}
    require(len(methods) == len(w["methods"]), "duplicate Wire method")
    return (w["format"], w["encoding"], expand(w["constructor"])), methods


def boundary(files, shared):
    before, after = read(BASE), read(CANDIDATE)
    a, b = before["canonicalBuild"], after["canonicalBuild"]
    require(after["sourceUnchangedDuringBuild"] and b["source_unchanged_during_build"],
            "stable snapshot")
    require(b["compatibility"]["upgrade_from"] == dict(
        path=str(BASE), bytes=BASE.stat().st_size, sha256=PINS[BASE]), "V6 predecessor")
    for k in ("package", "library", "features", "feature_options", "target", "raw_wasm",
              "toolchain", "compiler_path", "manifest_path", "rustflags", "profile"):
        require(b[k] == a[k], k)
    inventory = {Path(row["path"]): row["sha256"] for row in after["sources"]}
    require(len(inventory) == len(after["sources"]), "unique input paths")
    for key, (_, h) in files.items():
        require(inventory.get(LABEL / key) == h == digest(SOURCE / key), key)
    for p, h in shared.items():
        require(inventory.get(p) == h, p)
    for p in BASE.parent.glob("registry.*"):
        require(inventory.get(p) == digest(p), p)
    old, supported = wire(BASE)
    new, current = wire(CANDIDATE)
    require(new == old and len(supported) == 60, "constructor and baseline")
    require(current == supported, "all V6 methods unchanged")


def stage(verify_only):
    files, shared = inputs()
    prior = invoke(V6 / "service", ["verify", BASE])
    require(prior == (V6 / "verified.log").read_bytes(), "V6 receipt")
    if not verify_only:
        build(files, shared)
    require(SOURCE.resolve() == SOURCE and CANDIDATE.resolve() == CANDIDATE, "candidate paths")
    verified = invoke(SOURCE, ["verify", CANDIDATE])
    preflight = invoke(SOURCE, ["upgrade", "preflight", "--baseline", BASE,
                                "--candidate", CANDIDATE])
    report = json.loads(preflight)
    require(report["status"] == "compiler-policy-match", "V6 to V7 compiler policy")
    require(report["baseline"] == json.loads(prior), "preflight baseline")
    require(report["candidate"] == json.loads(verified), "preflight candidate")
    require(report["candidate"]["compiler"] == report["baseline"]["compiler"], "compiler")
    boundary(files, shared)
    require(inputs() == (files, shared), "unchanged inputs")
    final = invoke(V6 / "service", ["verify", BASE])
    require(final == prior, "unchanged V6 receipt")
    for name, data in {"prior.verify": prior, "verified.log": verified,
                       "preflight.log": preflight, "prior.after": final}.items():
        if verify_only:
            require((OUT / name).read_bytes() == data, name)
        else:
            with (OUT / name).open("xb") as log:
                log.write(data)
    print(preflight.decode(), end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true")
    stage(parser.parse_args().verify_only)

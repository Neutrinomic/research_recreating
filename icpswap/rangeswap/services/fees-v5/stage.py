"""Build the V5 KEEP candidate offline, or recheck it with --verify-only.

The compiler sees the V4 source and Cargo paths only inside bubblewrap.
The host's historical directories never move. Use a fresh target/exact.
"""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess


HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
LABEL = APP / "services/fees"
CARGO = APP / "target/fees/cargo"
V4 = APP / "services/fees-v4/target"
BASE = V4 / "exact/build/fees.manifest.json"
OUT = HERE / "target/exact"
SOURCE = OUT / "service"
CANDIDATE = OUT / "build/fees.manifest.json"
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PINS = {
    BW: "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    BASE: "be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d",
    BASE.with_name("fees.wasm"): "dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89",
}
EXTRAS = [
    "../../src/ledger.rs", "../../test/chunked.mjs", "../../test/package.json",
    "../../test/package-lock.json", "../registry/test/package.json",
    "../registry/test/package-lock.json", "../registry/test/rehearse.mjs",
    "../registry/test/wallet.mjs", "../../peers/ledger/idl.mjs",
    "../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
]


def require(ok, label):
    if not ok:
        raise RuntimeError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    return sha256(path.read_bytes()).hexdigest()


def inputs():
    for path, expected in PINS.items():
        require(digest(path) == expected, path)
    for directory in (LABEL, CARGO, V4 / "rehearsal/service"):
        require(directory.is_dir() and directory.resolve() == directory, directory)
    require(OUT.resolve() == OUT, OUT)
    subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "proof/dependencies.sha256"],
                   cwd=HERE, check=True)
    files = [HERE / name for name in (
        "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", ".gitignore", "stage.py",
    )]
    for folder in ("src", "proof", "test", ".agents"):
        for path in sorted((HERE / folder).rglob("*")):
            if path == HERE / "test/node_modules":
                continue
            require(not path.is_symlink(), path)
            if not path.is_dir():
                files.append(path)
    return {path.relative_to(HERE): digest(path) for path in files}


def invoke(source, command, *, build=False):
    args = [BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    if build:
        args += ["--bind", source, LABEL, "--bind", OUT / "cargo", CARGO,
                 "--bind", OUT / "build", OUT / "build"]
    else:
        args += ["--ro-bind", source, LABEL]
    args += ["--chdir", LABEL, CLI, *command]
    env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               CARGO_TARGET_DIR=str(CARGO), LANG="C.UTF-8")
    if build:
        with (OUT / "build.log").open("xb") as log:
            subprocess.run(args, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    else:
        return subprocess.check_output(args, env=env)


def build(files):
    OUT.mkdir(parents=True)
    (OUT / "cargo").mkdir()
    (OUT / "build").mkdir()
    extras = list(EXTRAS)
    for key, expected in files.items():
        dest = SOURCE / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(HERE / key, dest)
        require(digest(dest) == expected, key)
        if key.parts[0] in ("test", "proof", "stage.py"):
            extras.append(key)
    args = ["build", "--offline", "--locked", "--name", "fees", "--archive-sources",
            "--upgrade-from", BASE]
    for extra in extras:
        args.extend(["--source-file", extra])
    print(OUT / "build.log", flush=True)
    invoke(SOURCE, [*args, "--out-dir", CANDIDATE.parent], build=True)


def verify(files, verify_only):
    baseline = invoke(V4 / "rehearsal/service", ["verify", BASE])
    require(baseline == (V4 / "exact/verified.log").read_bytes(), "V4 receipt")
    if not verify_only:
        build(files)
    receipts = {
        "verified.log": invoke(SOURCE, ["verify", CANDIDATE]),
        "preflight.log": invoke(SOURCE, ["upgrade", "preflight", "--baseline", BASE,
                                        "--candidate", CANDIDATE]),
    }
    report = json.loads(receipts["preflight.log"])
    require(report["status"] == "compiler-policy-match", "V4 to V5 compiler policy")
    require(report["baseline"] == json.loads(baseline), "preflight baseline")
    require(report["candidate"] == json.loads(receipts["verified.log"]), "preflight candidate")
    require(report["candidate"]["compiler"] == report["baseline"]["compiler"], "compiler")
    manifest = json.loads(CANDIDATE.read_bytes())
    inventory = {Path(row["path"]): row["sha256"] for row in manifest["sources"]}
    for key, expected in files.items():
        require(inventory.get(LABEL / key) == expected == digest(SOURCE / key), key)
    for extra in EXTRAS:
        path = (HERE / extra).resolve()
        require(inventory.get(path) == digest(path), path)
    require(inputs() == files, "unchanged V5 inputs")
    for name, result in receipts.items():
        if verify_only:
            require((OUT / name).read_bytes() == result, name)
        else:
            with (OUT / name).open("xb") as log:
                log.write(result)
    print(receipts["preflight.log"].decode(), end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true")
    verify(inputs(), parser.parse_args().verify_only)

"""Build registry V6 offline at the V5 compiler paths, or repeat --verify-only.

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
APP = HERE.parents[1]
LABEL = APP / "services/registry"
CARGO = APP / "target/registry"
V5 = APP / "target/reg14-strict/final"
BASE = V5 / "build/registry.manifest.json"
OUT = HERE / "target/exact"
SOURCE = OUT / "service"
CANDIDATE = OUT / "build/registry.manifest.json"
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PINS = {
    BW: "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    BASE: "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1",
    BASE.with_name("registry.wasm"): "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf",
    V5 / "candidate.verify": "3669590bc1f6223c40d1be7ebb1c5b4d66e4cf457be2a104a508467fac2851a9",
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
    for folder in (LABEL, CARGO):
        require(folder.is_dir() and folder.resolve() == folder, folder)
    require(OUT.resolve() == OUT, OUT)
    baseline = read(BASE)
    prior = {Path(s["path"]): s["sha256"] for s in baseline["sources"]}
    # Keep every shared fixture from V5, including the 15 registry14 scenarios.
    shared = {p: h for p, h in prior.items() if p.is_relative_to(APP)
              and not p.is_relative_to(LABEL)
              and p.parent != APP / "target/reg13-strict/final/build"}
    require(len(shared) == 19, "V5 shared fixtures")
    for p, h in shared.items():
        require(digest(p) == h, p)
    # The V6 tests import ../registry/test via the historic label. Mirror
    # only pinned files, never node_modules, into the private registry copy.
    files = {p.relative_to(LABEL): (p, h) for p,h in prior.items()
             if p.is_relative_to(LABEL / "test")}
    for p, h in files.values():
        require(digest(p) == h, p)
    paths = [HERE / name for name in (
        ".gitignore", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "stage.py",
    )]
    for folder in ("src", ".agents", "proof", "test"):
        root = HERE / folder
        require(root.is_dir() and not root.is_symlink(), root)
        for p in sorted(root.rglob("*")):
            if p == HERE / "test/node_modules":
                continue
            require(not p.is_symlink(), p)
            if not p.is_dir():
                paths.append(p)
    for p in paths:
        key = p.relative_to(HERE)
        h = digest(p)
        if key in files:
            require(h == files[key][1], f"V5 test collision {key}")
        files[key] = (p, h)
    for p, h in prior.items():
        if not p.is_relative_to(LABEL):
            continue
        key = p.relative_to(LABEL)
        if key.parts[0] in ("src", ".agents", "Cargo.lock", "Cargo.toml", "rust-toolchain.toml"):
            require(key in files, key)
            if key.parts[0] != "src" or key.is_relative_to("src/book/memory"):
                require(files[key][1] == h, key)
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
    (OUT / "cargo").mkdir()
    CANDIDATE.parent.mkdir()
    extras = [os.path.relpath(p, LABEL) for p in shared]
    for key, (src, h) in files.items():
        dest = SOURCE / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
        require(digest(dest) == h, key)
        if key.parts[0] in ("test", "proof", "stage.py"):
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
        path=str(BASE), bytes=BASE.stat().st_size, sha256=PINS[BASE]), "V5 predecessor")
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
    require(new == old and len(supported) == 59, "constructor and baseline")
    require(set(current) == set(supported) | {"manager_log"}
            and current["manager_log"]["mode"] == "query", "one added manager_log query")
    for name, method in supported.items():
        require(current[name] == method, name)


def stage(verify_only):
    files, shared = inputs()
    prior = invoke(LABEL, ["verify", BASE])
    require(prior == (V5 / "candidate.verify").read_bytes(), "V5 receipt")
    if not verify_only:
        build(files, shared)
    require(SOURCE.resolve() == SOURCE and CANDIDATE.resolve() == CANDIDATE, "candidate paths")
    verified = invoke(SOURCE, ["verify", CANDIDATE])
    preflight = invoke(SOURCE, ["upgrade", "preflight", "--baseline", BASE,
                                "--candidate", CANDIDATE])
    report = json.loads(preflight)
    require(report["status"] == "compiler-policy-match", "V5 to V6 compiler policy")
    require(report["baseline"] == json.loads(prior), "preflight baseline")
    require(report["candidate"] == json.loads(verified), "preflight candidate")
    require(report["candidate"]["compiler"] == report["baseline"]["compiler"], "compiler")
    boundary(files, shared)
    require(inputs() == (files, shared), "unchanged inputs")
    final = invoke(LABEL, ["verify", BASE])
    require(final == prior, "unchanged V5 receipt")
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

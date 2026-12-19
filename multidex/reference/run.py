#!/usr/bin/env python3
"""Replay the pinned upstream baseline in an isolated source export."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from vectors import generate

HERE = Path(__file__).resolve().parent
REVISION = "087d668bfece20ccdc0646e284c55848b8d407ec"
MOPS = "2.19.2"
# Synthetic build metadata. There is no replica or actor behind these IDs.
BUILD_IDS = {"backend": "z3ypp-kd7ae-aq", "bridge": "4xo2i-237ai-aq", "frontend": "7tdjk-kt7am-aq"}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def execute(cwd, *args, env=None):
    run = subprocess.run(args, cwd=cwd, env=env, text=True, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, timeout=300)
    if run.returncode != 0:
        print(run.stdout, file=sys.stderr)
        run.check_returncode()
    return run.stdout.strip()


def cli(work):
    system = shutil.which("mops")
    if system and f"CLI {MOPS}" in execute(work, system, "--version").splitlines():
        return system
    # Keep the host's default mops installation and shell settings untouched.
    print(f"Installing pinned Mops CLI {MOPS} in temporary directory", flush=True)
    execute(work, "npm", "install", "--prefix", "tools", "--ignore-scripts", "--no-audit",
            "--no-fund", f"ic-mops@{MOPS}")
    path = work / "tools/node_modules/.bin/mops"
    require(f"CLI {MOPS}" in execute(work, path, "--version").splitlines(), "Wrong Mops CLI")
    return path


def motoko(tree, mops):
    lock = (tree / "mops.lock").read_bytes()
    execute(tree, mops, "install", "--lock", "check")
    require((tree / "mops.lock").read_bytes() == lock, "Mops rewrote the upstream dependency lock")
    moc = execute(tree, mops, "toolchain", "bin", "moc")
    compiler = execute(tree, moc, "--version")
    require(compiler.startswith("Motoko compiler 1.9.0 "), compiler)
    files = sorted(str(f.relative_to(tree)) for f in (tree / "tests").glob("*.test.mo"))
    result = execute(tree, mops, "test", "--mode", "interpreter", "--reporter", "files")
    passed = sorted(re.findall(r"✓\s+(tests/[\w.]+\.test\.mo)", result))
    require(passed == files and len(passed) == 25 and "Tests passed" in result,
            f"Motoko result does not cover all files\n{result}")
    print(f"Passed all {len(files)} Motoko files using {compiler}", flush=True)
    args = [moc, *shlex.split(execute(tree, mops, "sources")), "--implicit-package=core",
            "--default-persistent-actors"]
    vectors = generate(tree, args, REVISION)
    print("Generated", *(f"{k}={len(v)}" for k, v in vectors.items() if isinstance(v, list)), flush=True)
    return vectors, {"compiler": compiler, "mops": MOPS, "files": files}


def cached_motoko(tree, cache):
    """Run the pinned interpreter directly without installing any packages."""
    data = json.loads((tree / "mops.lock").read_text())
    compiler = cache / "moc/1.9.0/moc"
    version = execute(tree, compiler, "--version")
    require(version.startswith("Motoko compiler 1.9.0 "), version)
    args = [compiler, "--implicit-package=core", "--default-persistent-actors"]
    packages = tree.parent / "locked"
    for package, num in data["deps"].items():
        name = f"{package}@{num}"
        # Stage only files covered by the pinned checkout's lockfile.
        for path, digest in data["hashes"][name].items():
            relative = Path(path)
            require(relative.parts[0] == name and ".." not in relative.parts, path)
            raw = (cache / "packages" / relative).read_bytes()
            require(hashlib.sha256(raw).hexdigest() == digest, f"Cached dependency differs at {path}")
            target = packages / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)
        args.extend(["--package", package, packages / name / "src"])
    files = sorted(str(f.relative_to(tree)) for f in (tree / "tests").glob("*.test.mo"))
    require(len(files) == 25, "Incomplete interpreter test set")
    for name in files:
        execute(tree, *args, "-r", name)
    print(f"Passed all {len(files)} Motoko files using cached {version}", flush=True)
    vectors = generate(tree, args, REVISION)
    return vectors, {"compiler": version, "files": files}


def client(tree):
    execute(tree, "npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund")
    tests = {}
    for script in sorted((tree / "tests").glob("*.test.mjs")):
        name = str(script.relative_to(tree))
        output = execute(tree, "node", name)
        passed = re.search(r"(?:PASS — |ALL GREEN: |PASS: verify_chain_client \()(\d+) (?:assertions|passed)", output)
        require(passed and int(passed[1]) > 0, f"Missing positive result for {name}\n{output}")
        tests[name] = int(passed[1])
        print(f"{name} passed {passed[1]} checks", flush=True)
    require(len(tests) == 8, f"Expected all eight Node files, got {len(tests)}")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("VITE_", "AI_CONNECT_"))}
    env.update({f"AI_CONNECT_{k.upper()}_ID": v for k, v in BUILD_IDS.items()})
    execute(tree, "npm", "run", "build", env=env)
    dist = tree / "dist"
    version = json.loads((dist / "version.json").read_text())["version"]
    require(version == "1.81.0", "Unexpected client version")
    roles = json.loads((dist / ".well-known/ic-app.json").read_text())["canisters"]
    require({x["role"]: x["id"] for x in roles} == BUILD_IDS, "App Connect manifest mismatch")
    require(BUILD_IDS["frontend"] in (dist / "index.html").read_text(), "Missing frontend stamp")
    require(BUILD_IDS["backend"] in (dist / "ai-connect.html").read_text(), "Missing backend stamp")
    print(f"Built upstream Vite {version} client with synthetic actor IDs", flush=True)
    return {"node": execute(tree, "node", "--version"), "npm": execute(tree, "npm", "--version"),
            "checks": tests, "build": {"version": version, "synthetic_ids": BUILD_IDS}}


def encoded(data):
    return (json.dumps(data, indent=2) + "\n").encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default="/tmp/public-multidex",
                        help="Git checkout containing the pinned public-multidex commit")
    parser.add_argument("--record", action="store_true", help="Refresh both checked-in evidence files")
    parser.add_argument("--offline", action="store_true",
                        help="Use cached moc and lockfile sources, with npm in offline mode")
    args = parser.parse_args()
    if args.offline and args.record:
        parser.error("--offline compares against the recorded Mops run and cannot replace it")
    with tempfile.TemporaryDirectory(prefix="multidex-reference-") as tmp:
        work = Path(tmp)
        tree = work / "tree"
        tree.mkdir()
        subprocess.run(["git", "--no-replace-objects", "-C", args.source, "archive", REVISION,
                        "--output", str(work / "source.tar")], check=True)
        subprocess.run(["tar", "-xf", str(work / "source.tar"), "-C", str(tree)], check=True)
        if args.offline:
            os.environ["npm_config_offline"] = "true"
            cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "mops"
            vectors, m = cached_motoko(tree, cache)
        else:
            vectors, m = motoko(tree, cli(work))
        frontend = client(tree)
    result = {"subject": "upstream-only", "revision": REVISION, "motoko": m, "frontend": frontend,
              "economics_sha256": hashlib.sha256(encoded(vectors)).hexdigest()}
    evidence = HERE / "results.json"
    fixtures = HERE / "economics.json"
    if args.record:
        fixtures.write_bytes(encoded(vectors))
        evidence.write_bytes(encoded(result))
        print("Recorded reference results and economic fixtures")
        return
    require(fixtures.read_bytes() == encoded(vectors), "Economic fixtures differ from pinned behavior")
    baseline = json.loads(evidence.read_text())
    if args.offline:
        # The cached mode used the exact compiler directly, without the Mops CLI.
        require(baseline["motoko"].pop("mops") == MOPS, "Unexpected reference Mops version")
    for key in ("node", "npm"):
        actual = frontend.pop(key)
        expected = baseline["frontend"].pop(key)
        if expected != actual:
            print(f"{key} version differs from recording ({actual} vs {expected})")
    require(result == baseline, "Upstream suite evidence differs from reference/results.json")
    print("Upstream baseline reproduced")


if __name__ == "__main__":
    main()

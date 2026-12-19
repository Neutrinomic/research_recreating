"""Replay or verify the 28 fresh C13 pool tests on the C14 fresh image."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
PREVIOUS = APP / "evidence/transactions13.json"
LOCK = HERE / "inputs.json"
HOST = Path("/home/devbox/.local/bin/pocket-ic")
CLI = HOST.with_name("cdk-rsx")
NODE = Path("/run/current-system/sw/bin/node")
HOST_HASH = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CLI_HASH = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
NODE_HASH = "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c"
IMAGES = {
    13: ("703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
         "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711"),
    14: ("98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a",
         "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"),
}
LONG = ["matrix-renewal", "lp-sweep", "lp-funded-refusal", "lp-edges", "lp-growth"]


def require(ok, label):
    if not ok:
        raise ValueError(f"Mismatch in {label}")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(path):
    return json.loads(path.read_bytes())


def tree_digest(directory):
    files = {}
    for path in sorted(directory.rglob("*")):
        require(not path.is_symlink(), path)
        if path.is_file():
            files[str(path.relative_to(directory))] = digest(path)
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def manifest(n):
    return APP / f"target/candidate{n}/rangeswap.manifest.json"


def verify_image(n, files):
    path = manifest(n)
    pin, wasm = IMAGES[n]
    require(digest(path) == pin, path)
    d = load(path)
    require(d["wasmSha256"] == digest(path.parent / "rangeswap.wasm") == wasm, n)
    require(not d["canonicalBuild"]["compatibility"].get("upgrade_from"), n)
    require(len(d["outputs"]) == 19, n)
    for item in d["outputs"]:
        file = Path(item["path"])
        require(file.resolve().parent == path.parent and item["bytes"] == file.stat().st_size
                and digest(file) == item["sha256"], file)
    # Read source identities from the manifest, not the restored compiler tree.
    base = Path(d["canonicalBuild"]["manifest_path"]).parent
    sources = {str(Path(x["path"]).relative_to(base)): x["sha256"]
               for x in d["sources"] if Path(x["path"]).is_relative_to(base)}
    for name, value in files.items():
        if not name.startswith("services/"):
            require(sources[name] == value, name)


def match(item, path, pin):
    require(item["path"] == str(path) and item["bytes"] == path.stat().st_size
            and item["sha256"] == pin, path)


def receipt(file, version, scenario, pin):
    data = load(file)
    require(data["status"] == "PASS" and data["assertionsPassed"] is True, file)
    match(data["pocketIc"], HOST, HOST_HASH)
    match(data["scenario"], scenario, pin)
    match(data["artifact"], manifest(version), IMAGES[version][0])
    require(data["installedWasmSha256"] == IMAGES[version][1], file)
    t = data["ticks"]
    require(set(t) == {"submitted", "asynchronous", "completed"}
            and all(type(v) is int and v >= 0 for v in t.values()) and t["submitted"] > 0, file)
    return t


def reviewed():
    require(digest(PREVIOUS) == "297ffa4d3e87ad98c8975273e6ecfc982cfd3c827c89de961a16b9e4c4cd7513", PREVIOUS)
    require(digest(LOCK) == "b0e793c618f5283277cde00ca5bea559e3fe7e144739cb6f74cc5815990c9b9f", LOCK)
    for binary, pin in [(HOST, HOST_HASH), (CLI, CLI_HASH), (NODE, NODE_HASH)]:
        require(digest(binary) == pin, binary)
    lock = load(LOCK)
    files = lock["files"]
    for path, pin in files.items():
        require(digest(APP / path) == pin, path)
    require(tree_digest(APP / "test/node_modules") == lock["modules"], "installed Node dependencies")
    for n in IMAGES:
        verify_image(n, files)
    previous = load(PREVIOUS)
    for path, pin in previous["modules"].items():
        if path in files:
            require(files[path] == pin, path)
    cases = {}
    for key, pin in previous["trials"].items():
        if not key.startswith("c13-"):
            continue
        path = APP / f"target/{key}.json"
        require(digest(path) == pin, path)
        script = Path(load(path)["scenario"]["path"])
        relative = str(script.relative_to(APP))
        ticks = receipt(path, 13, script, files[relative])
        cases[key[4:]] = (relative, ticks)
    require(len(cases) == 28 and len(set(p for p, _ in cases.values())) == 28, "C13 scenarios")
    return lock, cases


def check_copy(root, lock):
    for path, pin in lock["files"].items():
        require(digest(root / path) == pin, root / path)
    require(tree_digest(root / "node_modules") == lock["modules"], "staged Node dependencies")


def execute(out, lock, cases):
    out.mkdir(parents=True, exist_ok=False)
    root = out / "fixture"
    for file in lock["files"]:
        target = root / file
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(APP / file, target)
    shutil.copytree(APP / "test/node_modules", root / "node_modules")
    check_copy(root, lock)

    def run(case):
        started = time.monotonic()
        script = root / cases[case][0]
        work = out / "tmp" / case
        work.mkdir(parents=True)
        env = dict(PATH=f"{NODE.parent}:{CLI.parent}", POCKET_IC_BIN=str(HOST),
                   POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib", TMPDIR=str(work),
                   HOME=str(work), LANG="C.UTF-8")
        # No inherited Node hooks, network endpoints or optional external peers.
        if case == "matrix-renewal":
            env["RANGESWAP_CONTINUED_ROWS"] = "32767"
        cmd = [str(CLI), "test", "--artifact", str(manifest(14)), "--pocket-ic", str(HOST),
               "--scenario", str(script), "--output", str(out / (case + ".json"))]
        with (out / (case + ".log")).open("xb") as log:
            result = subprocess.run(cmd, cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
        print(case, result.returncode, f"{time.monotonic() - started:.1f}s", flush=True, file=sys.stderr)
        return result.returncode == 0

    with ThreadPoolExecutor(max_workers=3) as pool:
        order = LONG + [name for name in cases if name not in LONG]
        jobs = {pool.submit(run, name): name for name in order}
        failed = [jobs[f] for f in as_completed(jobs) if not f.result()]
    require(not failed, failed)


def evidence(out, lock, cases):
    root = out / "fixture"
    check_copy(root, lock)
    require({p.stem for p in out.glob("*.json")} - {"evidence"} == set(cases), "report set")
    reports = {}
    for name, (relative, old_ticks) in cases.items():
        file, log = out / (name + ".json"), out / (name + ".log")
        ticks = receipt(file, 14, root / relative, lock["files"][relative])
        require("Local fresh-install test passed." in log.read_text(), log)
        if name in LONG:
            require(ticks["submitted"] >= (1000 if name == "matrix-renewal" else 10000), name)
        reports[name] = dict(script=relative, report=digest(file), log=digest(log), ticks=ticks,
                             predecessorTicks=old_ticks)
    return dict(status="PASS", run=out.name, total=len(reports), predecessor=digest(PREVIOUS),
                inputs=digest(LOCK), driver=digest(Path(__file__)), pocketIc=HOST_HASH,
                cli=CLI_HASH, node=NODE_HASH, manifest=IMAGES[14][0], wasm=IMAGES[14][1], cases=reports)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["run", "verify"])
    parser.add_argument("label")
    args = parser.parse_args()
    require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", args.label), "run name")
    out = HERE / "target" / args.label
    lock, cases = reviewed()
    if args.mode == "run":
        execute(out, lock, cases)
        lock, cases = reviewed()
    result = json.dumps(evidence(out, lock, cases), indent=2) + "\n"
    report = out / "evidence.json"
    if args.mode == "run":
        with report.open("x") as stream:
            stream.write(result)
    require(report.read_text() == result, report)
    print(result, end="")


if __name__ == "__main__":
    main()

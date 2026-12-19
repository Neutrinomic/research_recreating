"""Rehearse the five populated pool upgrades with local RSX and PocketIC."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import subprocess
import time

HERE = Path(__file__).resolve().parent
APP = HERE.parents[3]
LOCAL = str(HERE.relative_to(APP))
HOST = Path("/home/devbox/.local/bin/pocket-ic")
CLI = HOST.with_name("cdk-rsx")
NODE = Path("/run/current-system/sw/bin/node")
TOOLS = {
    HOST: "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    NODE: "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
}
MODULES = "6df784ec4bcf5d8de588beda5e7c08704915f1d8d3fb234a336abddce8efc460"
WIRES = ("7d04121b595e34ed02232b6a7bf31dfe7f5b865fb51e06f448cce5e97cb7df62",
         "09fa914c99de8b380be78437b7035ec6001e2d5c090937b486701880c2228c30")
PAIRS = {
    "candidate13": "upgrade1314",
    "upgrade1213": "upgrade121314",
    "upgrade111213": "upgrade11121314",
    "upgrade10111213": "upgrade1011121314",
    "upgrade9111213": "upgrade911121314",
}
# The pinned manifests in turn bind each Wasm, wire codec and policy.
PINS = {
    "candidate13": "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
    "upgrade1213": "a8d4d1fbd8d87b6651f22ff0086de629a9120dea3251b4d6365b4a37fada3764",
    "upgrade111213": "6babb68f3bdff969139389f04e31618297455a286063cc93585e7ff1dc5a32c7",
    "upgrade10111213": "262895931be653b1aae2ef4841be1b40fde93b90fb709127930ce8eae8855f74",
    "upgrade9111213": "644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0",
    "upgrade1314": "7ea49e0c2b76cfed2071af6e40f0b7a09bb8a3026b20014fb143466a7ac2d78a",
    "upgrade121314": "9a076e10814adb1ae0c939adc4e0074d3583281b809d3f1cd6c54412a7e533db",
    "upgrade11121314": "49fc2728d1c4a60ed6099465ca7705466175df204d4e0c9057a99b91731993db",
    "upgrade1011121314": "858e80c3e5f2034501c0bca4b9d3dd366b0608a3848d49cbb5e552da32210ba9",
    "upgrade911121314": "912503f8a8f5fb741acee8f715f5ee3b7016093b1f5071bd114cb1fe29e63d32",
}
REUSED = (
    "test/chunked.mjs", "test/rehearse.mjs", "test/trusted_keep.mjs", "test/automation.mjs",
    "test/transactions/populate.mjs", "test/transactions/pages.mjs", "test/transactions/keep.mjs",
    "test/transactions/reopen.mjs", "test/package.json", "test/package-lock.json",
    "peers/ledger/idl.mjs", "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
)
REOPEN = LOCAL + "/reopen.mjs"
CONTINUE = LOCAL + "/continuation.mjs"
NEW = {
    REOPEN: "f2a07e44c30eea26ec77e567ba805d3bf97965f7264566995831f5b1df6fbf87",
    CONTINUE: "50ed81170ea09df00da310eda387add1509e12744422fa8df098755abc4526ed",
}
CASES = {"trusted": "test/trusted_keep.mjs", "reopen": REOPEN,
         "interrupted": CONTINUE, "rollback": CONTINUE}
TRAP = "business fence required"


def require(ok, label):
    if not ok:
        raise ValueError(f"Mismatch in {label}")


def load(path):
    return json.loads(path.read_bytes())


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def output(label):
    require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", label), "run label")
    out = HERE / "target" / label
    require(out.resolve() == out, out)
    return out


def manifest(name):
    return APP / "target" / name / "rangeswap.manifest.json"


def identity(path, pin):
    return dict(path=str(path), sha256=pin, bytes=path.stat().st_size)


def modules(root):
    files = {}
    for path in root.rglob("*"):
        require(not path.is_symlink(), path)
        if path.is_file():
            files[str(path.relative_to(root))] = digest(path)
    require(sha256(json.dumps(files, sort_keys=True).encode()).hexdigest() == MODULES, root)


def reviewed():
    for tool, pin in TOOLS.items():
        require(digest(tool) == pin, tool)
    modules(APP / "test/node_modules")
    files = {path:digest(APP / path) for path in REUSED}
    for path, pin in NEW.items():
        require(digest(APP / path) == pin, path)
    images = {}
    for name, pin in PINS.items():
        path = manifest(name)
        require(path.resolve() == path and digest(path) == pin, path)
        meta = load(path)
        # Compare recorded source hashes lexically. No access to compiler trees.
        root = Path(meta["canonicalBuild"]["manifest_path"]).parent
        sources = {str(Path(x["path"]).relative_to(root)):x["sha256"]
                   for x in meta["sources"] if Path(x["path"]).is_relative_to(root)}
        for file, value in files.items():
            require(sources[file] == value, file)
        require(len(meta["outputs"]) == 19, path)
        for entry in meta["outputs"]:
            file = Path(entry["path"])
            require(file.resolve().parent == path.parent and entry["bytes"] == file.stat().st_size
                    and digest(file) == entry["sha256"], file)
        wasm = digest(path.parent / "rangeswap.wasm")
        wire = digest(path.parent / "rangeswap.wire.json")
        require(wasm == meta["wasmSha256"] and wire == WIRES[name not in PAIRS], name)
        policies = load(path.parent / "rangeswap.policies.json")
        compiler, = [e for e in policies["entries"] if e["scope"] == "compiler/wasm64-unknown-unknown"]
        if name not in PAIRS:
            src, = [k for k,v in PAIRS.items() if v == name]
            require(meta["canonicalBuild"]["compatibility"]["upgrade_from"]
                    == identity(manifest(src), PINS[src]), name)
            require(compiler["identity"] == images[src]["compiler"], name)
        images[name] = dict(manifest=pin, wasm=wasm, compiler=compiler["identity"], wire=wire)
    require(len({x["compiler"] for x in images.values()}) == 5, "distinct compiler policies")
    return files | NEW, images


def fixture(out, files):
    root = out / "fixture"
    modules(root / "node_modules")
    for path, pin in files.items():
        require(digest(root / path) == pin, path)
    return root


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label")
    args = parser.parse_args()
    out = output(args.label)
    files, _ = reviewed()
    out.mkdir(parents=True, exist_ok=False)
    root = out / "fixture"
    for file in files:
        path = root / file
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(APP / file, path)
    shutil.copytree(APP / "test/node_modules", root / "node_modules")
    fixture(out, files)

    def run(job):
        source, case = job
        stem = PAIRS[source] + "-" + case
        work = out / "tmp" / stem
        work.mkdir(parents=True)
        env = dict(PATH=f"{NODE.parent}:{CLI.parent}", POCKET_IC_BIN=str(HOST),
                   POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib", TMPDIR=str(work),
                   HOME=str(work), LANG="C.UTF-8")
        dest = str(manifest(PAIRS[source]))
        cmd = [str(CLI), "upgrade", "rehearse", "--baseline", str(manifest(source)),
               "--candidate", dest, "--pocket-ic", str(HOST),
               "--scenario", str(root / CASES[case]), "--output", str(out / (stem + ".json"))]
        if case == "interrupted":
            cmd.extend(["--candidate", dest])
        elif case == "rollback":
            cmd.extend(["--expect-rejection", TRAP])
        start = time.monotonic()
        with (out / (stem + ".log")).open("xb") as log:
            result = subprocess.run(cmd, cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
        print(stem, result.returncode, f"{time.monotonic()-start:.1f}s", flush=True)
        return result.returncode == 0

    jobs = [(src,case) for src in PAIRS for case in CASES]
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(run, jobs))
    require(all(results), [j for j,ok in zip(jobs, results) if not ok])
    fixture(out, reviewed()[0])


if __name__ == "__main__":
    main()

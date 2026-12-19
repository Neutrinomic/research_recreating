"""Stage the sealed C14 pool plus overlay/ for a local C15 build.

Use --dry-run to check the inputs and predecessor without writing anything.
Use --prepare for a private source copy suitable for offline native tests.
The default builds both C15 images and checks the C14 KEEP preflight. Use
a fresh --out-dir target/NAME for each iteration and --verify-only to
repeat verification. No build writes to the original compiler paths.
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
LABEL = APP / "target/src-candidate13"
ARCHIVE = APP / "services/owner-activity/target/build-a663kpx2"
SEALED = ARCHIVE / "candidate"
OVERLAY = HERE / "overlay"
BASE = APP / "target/candidate14/rangeswap.manifest.json"
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PINS = {
    BW: "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    BASE: "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a",
    BASE.with_name("rangeswap.wasm"): "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369",
    ARCHIVE / "verified-fresh.log": "3d03d120a88866cddb3924ac0b0bb5d0f3cd9337fec858a6ac63cbb2cfbbe79d",
}
ROOTS = {"Cargo.lock", "Cargo.toml", "rust-toolchain.toml", "build.rs"}
EXTRAS = {"target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
          "target/trusted_cycles.wasm"}
ADDED_QUERIES = {"claim_log", "token_amount_state"}


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def inventory(manifest):
    rows = {Path(r["path"]): r["sha256"] for r in manifest["sources"]}
    require(len(rows) == len(manifest["sources"]) == manifest["canonicalBuild"]["source_files"],
            "unique input set")
    return rows


def tree(root):
    require(root.is_dir() and root.resolve() == root, root)
    for p in sorted(root.rglob("*")):
        require(not p.is_symlink(), p)
        if not p.is_dir():
            yield p


def inputs():
    for path, expected in PINS.items():
        require(digest(path) == expected, path)
    require(LABEL.is_dir() and LABEL.resolve() == LABEL, LABEL)
    original = inventory(read(BASE))
    archived = {p.relative_to(LABEL): h for p,h in original.items() if p.is_relative_to(LABEL)}
    require(len(archived) == 584 and len(original) == 1300, "C14 source count")
    require({str(k) for k in archived if k.parts[0] == "target"} == EXTRAS, "fixture set")
    for p,h in original.items():
        source = SEALED / p.relative_to(LABEL) if p.is_relative_to(LABEL) else p
        require(digest(source) == h, source)

    # Root sources are a comparator only. Preserve archived tests and docs
    # even when the checkout has moved on since C14 was prepared.
    compiled = {k for k in archived if k.parts[0] in ROOTS | {"src", "design"}}
    actual = {Path(k) for k in ROOTS}
    for name in ("src", "design"):
        actual.update(p.relative_to(APP) for p in tree(APP / name))
    require(actual == compiled, "current Rust and workflow input set")
    drift = [str(k) for k,h in archived.items()
             if not (APP / k).is_file() or digest(APP / k) != h]
    require(not set(drift).intersection(map(str, compiled)), f"C14 program differs from checkout {drift}")

    files = {k:(SEALED / k, h) for k,h in archived.items()}
    delta = {}
    if OVERLAY.exists() or OVERLAY.is_symlink():
        for p in tree(OVERLAY):
            key = p.relative_to(OVERLAY)
            require(key.parts[0] in ("src", "test", "proof", "verification") and
                    "node_modules" not in key.parts, key)
            h = digest(p)
            files[key] = (p, h)
            delta[str(key)] = {"before":archived.get(key), "after":h}
    return files, {"baseline":PINS[BASE], "rootDifferences":drift, "overlay":delta}


def invoke(source, command, *, log=None, destination=None):
    cmd = [BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
           "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    if destination:
        cmd.extend(["--bind", source, LABEL, "--bind", destination, destination])
    else:
        cmd.extend(["--ro-bind", source, LABEL])
    cmd.extend(["--chdir", LABEL, CLI, *command])
    env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               CARGO_TARGET_DIR=str(LABEL / "target"), LANG="C.UTF-8")
    if log is None:
        return subprocess.check_output(cmd, env=env)
    print(log, flush=True)
    with log.open("xb") as stream:
        subprocess.run(cmd, env=env, stdout=stream, stderr=subprocess.STDOUT, check=True)


def predecessor():
    receipt = invoke(SEALED, ["verify", BASE])
    require(receipt == (ARCHIVE / "verified-fresh.log").read_bytes(), "C14 receipt")
    return receipt


def prepare(out, files, review):
    out.mkdir(parents=True)
    for key, (src,h) in files.items():
        dest = out / "source" / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
        require(digest(dest) == h, key)
    with (out / "staging.json").open("x") as stream:
        print(json.dumps(review, indent=2, sort_keys=True), file=stream)


def build(out, review):
    args = ["build", "--offline", "--locked", "--name", "rangeswap", "--archive-sources"]
    for path in sorted(EXTRAS | set(review["overlay"])):
        args.extend(["--source-file", path])
    for name, upgrade in (("fresh", []), ("build", ["--upgrade-from", BASE])):
        destination = out / name
        destination.mkdir()
        invoke(out / "source", [*args, *upgrade, "--out-dir", destination],
               destination=destination, log=out / (name+".log"))


def contracts(path):
    wire = read(path.with_name("rangeswap.wire.json"))

    def expand(v):
        if isinstance(v, list):
            return [expand(x) for x in v]
        if isinstance(v, dict):
            if v.get("k") == "ref":
                require(set(v) == {"k","name"}, "Wire reference")
                return expand(wire["types"][v["name"]])
            return {k:expand(x) for k,x in v.items()}
        return v

    methods = {m["name"]:expand(m) for m in wire["methods"]}
    require(len(methods) == len(wire["methods"]), "duplicate Wire method")
    return (wire["format"], wire["encoding"], expand(wire["constructor"])), methods


def recipe(manifest):
    # Compiled output, elapsed time and source count change. Preserve paths,
    # locked SDK, compiler class, features and generated Takt contracts.
    skip = {"build_seconds", "generated_directories", "raw_wasm_sha256", "source_files"}
    result = {k:v for k,v in manifest["canonicalBuild"].items() if k not in skip}
    result["compatibility"] = {k:v for k,v in result["compatibility"].items() if k != "upgrade_from"}
    return result


def compare(files, fresh, keep):
    before, after, upgraded = map(read, (BASE, fresh, keep))
    require(after["wasmSha256"] == upgraded["wasmSha256"] != before["wasmSha256"],
            "matching fresh and KEEP modules")
    require("upgrade_from" not in after["canonicalBuild"]["compatibility"], "fresh C15")
    require(upgraded["canonicalBuild"]["compatibility"]["upgrade_from"] == dict(
        path=str(BASE), bytes=BASE.stat().st_size, sha256=PINS[BASE]), "C14 predecessor")
    require(recipe(before) == recipe(after) == recipe(upgraded), "build recipe and Takt")
    expected = inventory(before)
    expected.update({LABEL/key:h for key,(_,h) in files.items()})
    prior = {p:digest(p) for p in BASE.parent.glob("rangeswap.*")}
    require(len(prior) == 21 and inventory(after) == expected and inventory(upgraded) == expected | prior,
            "exact sealed sources, overlay and predecessor artifacts")
    for m in (after, upgraded):
        require(m["sourceUnchangedDuringBuild"] and m["canonicalBuild"]["source_unchanged_during_build"],
                "stable source snapshot")
    old, supported = contracts(BASE)
    new, current = contracts(fresh)
    require(old == new and len(supported) == 106 and set(current)-set(supported) == ADDED_QUERIES
            and all(current[k]["mode"] == "query" for k in ADDED_QUERIES), "C15 query set")
    for name, method in supported.items():
        require(current.get(name) == method, name)
    for ext in ("wire.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs", "memory.json"):
        require(digest(fresh.with_name("rangeswap."+ext)) == digest(keep.with_name("rangeswap."+ext)), ext)
    return after["wasmSha256"]


def stage(options):
    out = HERE / options.out_dir
    require(out.parent == HERE / "target" and out.resolve() == out and out.name != "..", out)
    files, review = inputs()
    prior = predecessor()
    if options.dry_run:
        print(json.dumps(review, indent=2, sort_keys=True))
        return
    if not options.verify_only:
        prepare(out, files, review)
        if options.prepare:
            print(out / "source")
            return
        build(out, review)
    source = out / "source"
    fresh, keep = (out / k / BASE.name for k in ("fresh", "build"))
    require(source.resolve() == source and read(out / "staging.json") == review, "staging record")
    for key, (_,h) in files.items():
        require(digest(source / key) == h, key)
    fresh_receipt = invoke(source, ["verify", fresh])
    keep_receipt = invoke(source, ["verify", keep])
    preflight = invoke(source, ["upgrade", "preflight", "--baseline", BASE, "--candidate", keep])
    report = json.loads(preflight)
    require(report["status"] == "compiler-policy-match" and report["baseline"] == json.loads(prior)
            and report["candidate"] == json.loads(keep_receipt), "exact KEEP preflight")
    require(report["baseline"]["compiler"] == report["candidate"]["compiler"]
            == json.loads(fresh_receipt)["compiler"], "compiler identity")
    wasm = compare(files, fresh, keep)
    final = predecessor()
    require(final == prior and inputs() == (files,review), "unchanged inputs and C14 receipts")
    for name,data in {"prior.verify":prior, "verified-fresh.log":fresh_receipt,
                      "verified-keep.log":keep_receipt, "preflight.log":preflight,
                      "prior.after":final}.items():
        if options.verify_only:
            require((out / name).read_bytes() == data, name)
        else:
            with (out / name).open("xb") as stream:
                stream.write(data)
    print(json.dumps({"preflight":report["status"], "wasm":wasm, "fresh":digest(fresh),
                      "keep":digest(keep), "artifacts":str(out)}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, default=Path("target/exact"))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--prepare", action="store_true")
    mode.add_argument("--verify-only", action="store_true")
    stage(parser.parse_args())

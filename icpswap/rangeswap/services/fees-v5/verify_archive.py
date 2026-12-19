"""Verify the V4 → V5 compiler inputs, retained owners and published interfaces."""
from hashlib import sha256
import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
OLDER = HERE.parent / "fees-v3/target/exact/build"
OLD = HERE.parent / "fees-v4/target/exact/build"
NEW = HERE / "target/exact/build"
BASE = "be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d"
NEXT = "0ab904946c9eebd5572338aa977e5936b0e19d6a4061b40cfda9a1b708acec45"

# Reuse V4's strict manifest, checksum and source archive decoder.
path = HERE.parent / "fees-v4/verify_archive.py"
if path.resolve() != path or sha256(path.read_bytes()).hexdigest() != (
    "52196b02ce417e9fa290d9a8487e7d9d4bce35cd088416f6899dd3bca65d79ba"
):
    raise ValueError("unexpected archive reader")
spec = importlib.util.spec_from_file_location("receiver_v4_archive", path)
v4 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v4)
digest, read, require = v4.digest, v4.read, v4.require

CHANGED = {"src/lib.rs", "src/root/mod.rs", "test/reject.mjs", "test/large.mjs",
           "proof/verification.toml", "proof/dependencies.sha256"}
ADDED = {"stage.py", "src/wake.rs", "proof/Wake.tla", "proof/WakeCheck.py", "proof/Wake.smt2"}
ADDED.update("proof/Wake"+name+".cfg" for name in (
    "", "Cancel", "CatchUp", "Disabled", "Forget", "Guard", "NoDrop", "Overlap",
    "Paused", "Poll", "Postpone", "Resurrect", "Silent", "Start", "Swap"))
ADDED.update("test/wake"+name+".mjs" for name in (
    "", "-again", "-cancel", "-cost", "-keep", "-manual"))


def verify():
    baseline, old, a, ma, ca, before = v4.image(OLD, BASE)
    candidate, new, b, mb, cb, after = v4.image(NEW, NEXT)
    require(baseline["wasm"] != candidate["wasm"], "distinct receiver images")
    require(ca == cb and old["fees.policies.json"] == new["fees.policies.json"], "retained policies")
    for field in ("data_end", "heap_base", "startup_reset_bytes"):
        ma.pop(field)
        mb.pop(field)
    require(ma == mb, "retained memory contract")
    for field in ("build_seconds", "generated_directories", "raw_wasm", "raw_wasm_sha256", "source_files"):
        a.pop(field)
        b.pop(field)
    v4.predecessor(a, before, OLDER, v4.BASE)
    v4.predecessor(b, after, OLD, BASE)
    require(a == b, "tooling, compiler, runtime and compatibility configuration")
    for suffix in v4.WIRE:
        require(old["fees."+suffix] == new["fees."+suffix], suffix)
    require(len(read(NEW/"fees.wire.json")["methods"]) == 28, "Wire methods")
    require(after.keys() - before.keys() ==
            {str(v4.RECORDED / name) for name in ADDED} | {str(OLD / name) for name in v4.ARTIFACTS},
            "added sources")
    require(before.keys() - after.keys() == {str(OLDER / name) for name in v4.ARTIFACTS}, "removed sources")
    require({k for k in before.keys() & after.keys() if before[k] != after[k]} ==
            {str(v4.RECORDED / name) for name in CHANGED}, "changed sources")
    local = set()
    for name, row in after.items():
        path = Path(name)
        if path.is_relative_to(v4.RECORDED):
            key = path.relative_to(v4.RECORDED)
            local.add(key)
            path = HERE / key
            require(digest(NEW.parent/"service"/key) == row["sha256"], key)
        if path.is_relative_to(APP):
            require(path.resolve() == path and digest(path) == row["sha256"], path)
    for group in ("src", "test", "proof"):
        files = {f.relative_to(HERE) for f in (HERE/group).rglob("*")
                 if "node_modules" not in f.parts and f.is_file()}
        require(files == {n for n in local if n.parts[0] == group}, group)
    receipt = read(NEW.parent/"preflight.log")
    require(receipt["status"] == "compiler-policy-match" and
            receipt["baseline"] == read(OLD.parent/"verified.log") and
            receipt["candidate"] == read(NEW.parent/"verified.log"), "preflight")
    return dict(baseline=baseline, candidate=candidate, compiler=ca["identity"],
                changedSources=sorted(CHANGED), addedSources=sorted(ADDED),
                wire=new["fees.wire.json"], retainedMethods=28, localInputs=len(local))


if __name__ == "__main__":
    print(verify())

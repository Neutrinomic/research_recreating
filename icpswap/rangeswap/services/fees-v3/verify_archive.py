"""Offline byte and compatibility checks for the two local fee receiver builds.

Use the archived inputs at their recorded names. No package cache, executable,
network or historical source checkout is required to interpret the old build.
"""
import base64
import gzip
import json
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).absolute().parent
APP = HERE.parents[1]
OLD = APP / "target/fees/joined9/build"
NEW = HERE / "target/exact/build"
# The source path in each build record is a label, never a path to execute.
RECORDED = APP / "services/fees"
BASE = "c653f269a7e7759491502c0e4a4102c2e6acfc2297ee4c263f656bf1396e7acb"
NEXT = "c517354fd04a3d4c0f063b0307700e19cfcee451e052bde1fa95017b49f04dd7"
WIRE = ("wire.json", "wire.ts", "wire.runtime.mjs", "wire.runtime.mts", "wire.codec.mjs", "wire.codec.mts")
OUTPUTS = {"fees." + ext for ext in (*WIRE, "wasm", "raw.wasm", "memory.json", "inspect.json",
           "toolchain.txt", "build.json", "metadata.json.gz", "source-before.json", "wasm-tool",
           "raw.policies.json", "policies.json", "origin.json", "source-archive.json.gz")}
# The manifest pins each file digest. Reject any unplanned additions,
# deletions or changes independently of those per-image pins.
PRIOR = {str((OLD / name).relative_to(APP)) for name in OUTPUTS | {"fees.manifest.json", "fees.SHA256SUMS"}}
ADDED = {
    "services/fees/proof/RegistryPages.cfg", "services/fees/proof/RegistryPages.tla",
    "services/fees/proof/RegistryPagesIgnoreTail.cfg", "services/fees/proof/RegistryPagesOldBudget.cfg",
    "services/fees/proof/dependencies.sha256", "services/fees/src/peers/page_limits.rs",
    "services/fees/test/capacity-keep.mjs", "services/fees/test/capacity.mjs",
    "services/fees/test/settlement.mjs", "services/fees/test/trace.mjs",
}
REMOVED = {"services/fees/README.md"}
CHANGED = {"services/fees/proof/verification.toml", "services/fees/src/peers.rs",
           "services/registry/test/rehearse.mjs"}
EXTERNAL = {
    "src/ledger.rs", "peers/ledger/idl.mjs", "test/chunked.mjs", "test/package.json",
    "test/package-lock.json", "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
    "services/registry/test/package.json", "services/registry/test/package-lock.json",
    "services/registry/test/rehearse.mjs", "services/registry/test/wallet.mjs",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified fee receiver archive input {label}")


def digest(path):
    require(path.is_file() and not path.is_symlink(), path)
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def source_map(directory, manifest):
    before = read(directory / "fees.source-before.json")
    archive = json.loads(gzip.decompress((directory / "fees.source-archive.json.gz").read_bytes()))
    require(archive["format"] == "cdk-rsx-exact-source-v1" and archive["recorded_build_root"] == "//"
            and archive["commit"] == manifest["commit"] and manifest["sources"] == before
            and manifest["canonicalBuild"]["source_files"] == len(before), "archive headers")
    sources = {}
    for entry, payload in zip(before, archive["files"], strict=True):
        name = entry["path"]
        blob = base64.b64decode(payload.pop("contents_base64"), validate=True)
        record = {"path": name, "bytes": len(blob), "sha256": sha256(blob).hexdigest()}
        require(name.startswith("/") and name not in sources and entry == record and
                payload == {**record, "path": name[1:]}, name)
        sources[name] = record
    for package in manifest["canonicalBuild"]["compatibility"]["sdk_packages"]:
        entry = package["archive"]
        require(sources[entry["path"]] == entry, package["name"])
    return sources


def image(directory, pin):
    path = directory / "fees.manifest.json"
    require(digest(path) == pin, path)
    manifest = read(path)
    require(manifest["format"] == "cdk-rsx-typed-root-artifacts-v1" and manifest["package"] == "fees"
            and manifest["sourceUnchangedDuringBuild"] is True and manifest["features"] == []
            and manifest["implementation"] == "cdk-rsx", path)
    hashes = {}
    for item in manifest["outputs"]:
        name = Path(item["path"]).name
        file = directory / name
        require(name in OUTPUTS and name not in hashes and str(file) == item["path"]
                and digest(file) == item["sha256"] and file.stat().st_size == item["bytes"], name)
        hashes[name] = item["sha256"]
    require(hashes.keys() == OUTPUTS and hashes["fees.wasm"] == manifest["wasmSha256"], directory)
    sums = "".join(f"{h}  {name}\n" for name,h in hashes.items()) + f"{pin}  fees.manifest.json\n"
    require((directory / "fees.SHA256SUMS").read_text() == sums, "output checksum list")
    build = read(directory / "fees.build.json")
    compat = build["compatibility"]
    require(build == manifest["canonicalBuild"] and build["source_archive"] is True
            and build["manifest_path"] == str(RECORDED / "Cargo.toml")
            and build["source_unchanged_during_build"] is True and build["runtime"] == "typed-root"
            and build["target"] == "wasm64-unknown-unknown" and build["features"] == []
            and build["generated_directories"] == [str(directory)] and compat["status"] == "approved"
            and build["wasm_tool_sha256"] == hashes["fees.wasm-tool"]
            and compat["context_inputs"]["compiler"] == manifest["compiler"]
            == (directory / "fees.toolchain.txt").read_text(), "build and compiler identity")
    origin = read(directory / "fees.origin.json")
    require(origin["installed_sha256"] == hashes["fees.wasm"]
            and origin["raw_sha256"] == hashes["fees.raw.wasm"] == build["raw_wasm_sha256"], "origin")
    policy = read(directory / "fees.policies.json")
    require(hashes["fees.policies.json"] == hashes["fees.raw.policies.json"] and
            all(e["context"] == compat["context"] for e in policy["entries"]), "policy classes")
    compiler, = [e for e in policy["entries"] if e["scope"] == "compiler/" + build["target"]]
    require(compiler["raw"] == compiler["identity"], "compiler class")
    memory = read(directory / "fees.memory.json")
    require(memory["upgrade_option"] == "wasm_memory_persistence=keep" and memory["memory64"] is True
            and memory["startup_reset_bytes"] == memory["data_end"] - memory["startup_reset_offset"]
            and memory["heap_base"] == (memory["data_end"] + 15) // 16 * 16
            and memory["heap_base"] <= memory["static_limit"], "memory layout")
    sources = source_map(directory, manifest)
    summary = dict(manifest=pin, wasm=hashes["fees.wasm"], archive=hashes["fees.source-archive.json.gz"],
                   sources=len(sources), outputs=len(hashes))
    return summary, hashes, build, memory, compiler, sources


def restored(sources):
    # Remap only the receiver fields in archived records. Never extract files.
    local = {}
    external = set()
    for name, entry in sources.items():
        path = Path(name)
        if path.is_relative_to(RECORDED):
            rel = str(path.relative_to(RECORDED))
            local[rel] = entry
            current = HERE / rel
        elif path.is_relative_to(APP):
            rel = str(path.relative_to(APP))
            require(rel in EXTERNAL | PRIOR, rel)
            external.add(rel)
            current = path
        else:
            continue
        require(digest(current) == entry["sha256"] and current.stat().st_size == entry["bytes"], current)
    require(external == EXTERNAL | PRIOR, "external source list")
    for group in ("src", "test", "proof"):
        present = {str(f.relative_to(HERE)) for f in (HERE/group).rglob("*")
                   if "node_modules" not in f.parts and f.is_file()}
        require(present == {n for n in local if n.startswith(group + "/")}, group)
    return len(local)


def verify():
    baseline, old, a, ma, ca, before = image(OLD, BASE)
    candidate, new, b, mb, cb, after = image(NEW, NEXT)
    require(baseline["wasm"] != candidate["wasm"], "distinct receiver images")
    require(ca == cb and old["fees.policies.json"] == new["fees.policies.json"], "retained policies")
    # Static code size can vary. The root, admission, reset strategy, memory
    # regions, startup, platform profile and controller interfaces must agree.
    for field in ("data_end", "heap_base", "startup_reset_bytes"):
        ma.pop(field)
        mb.pop(field)
    require(ma == mb, "retained memory contract")
    for field in ("build_seconds", "generated_directories", "raw_wasm", "raw_wasm_sha256", "source_files"):
        a.pop(field)
        b.pop(field)
    require(b["compatibility"].pop("upgrade_from") == after[str(OLD / "fees.manifest.json")],
            "recorded predecessor")
    require(a == b, "tooling, compiler, runtime and compatibility configuration")
    for suffix in WIRE:
        require(old["fees."+suffix] == new["fees."+suffix], suffix)
    methods = read(NEW / "fees.wire.json")["methods"]
    require(len(methods) == len({m["name"] for m in methods}) == 27, "receiver interface")
    require(after.keys() - before.keys() == {str(APP / name) for name in ADDED | PRIOR}, "added sources")
    require(before.keys() - after.keys() == {str(APP / name) for name in REMOVED}, "removed sources")
    delta = {name for name in before.keys() & after.keys() if before[name] != after[name]}
    require(delta == {str(APP / name) for name in CHANGED}, "source delta")
    return dict(baseline=baseline, candidate=candidate, changedSources=sorted(CHANGED),
                addedSources=sorted(ADDED), removedSources=sorted(REMOVED), predecessorFiles=len(PRIOR),
                compiler=ca["identity"], policySha256=new["fees.policies.json"],
                wireSha256=new["fees.wire.json"], methods=len(methods),
                ledgerSourceSha256=after[str(APP / "src/ledger.rs")]["sha256"], siblingFiles=restored(after))


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))

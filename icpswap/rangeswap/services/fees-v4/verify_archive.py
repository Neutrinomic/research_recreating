"""Offline checks for the exact J19 fee receiver upgrade from V3 to V4.

Archive paths identify source bytes. Never extract or execute them. The
released V3 artifacts and the restored V4 sibling are the only fee trees read.
"""
import base64
import gzip
import json
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).absolute().parent
APP = HERE.parents[1]
OLD = HERE.parent / "fees-v3/target/exact/build"
NEW = HERE / "target/exact/build"
# Only compare this label in the archived manifests. Reads of local receiver
# source files are always remapped into the V4 sibling.
RECORDED = APP / "services/fees"
GRANDPARENT = APP / "target/fees/joined9/build"
PREVIOUS = "c653f269a7e7759491502c0e4a4102c2e6acfc2297ee4c263f656bf1396e7acb"
BASE = "c517354fd04a3d4c0f063b0307700e19cfcee451e052bde1fa95017b49f04dd7"
NEXT = "be80e08f8949964a9cbe7920d3f9539193630a84dedbd4e22e1644e3e5cb770d"
WIRE = ("wire.json", "wire.ts", "wire.runtime.mjs", "wire.runtime.mts", "wire.codec.mjs", "wire.codec.mts")
OUTPUTS = {"fees." + ext for ext in (*WIRE, "wasm", "raw.wasm", "memory.json", "inspect.json",
           "toolchain.txt", "build.json", "metadata.json.gz", "source-before.json", "wasm-tool",
           "raw.policies.json", "policies.json", "origin.json", "source-archive.json.gz")}

ARTIFACTS = OUTPUTS | {"fees.manifest.json", "fees.SHA256SUMS"}
PRIOR = {str((OLD / name).relative_to(APP)) for name in ARTIFACTS}
OLDER = {str((GRANDPARENT / name).relative_to(APP)) for name in ARTIFACTS}
ADDED = {
    "proof/DeskGrowth.cfg", "proof/DeskGrowth.tla", "proof/DeskGrowthCursor.cfg",
    "proof/DeskGrowthHistory.cfg", "proof/DeskGrowthJournal.cfg", "proof/DeskGrowthOverflow.cfg",
    "proof/DeskGrowthPending.cfg", "proof/DeskGrowthReindex.cfg", "proof/DeskGrowthReopen.cfg",
    "proof/DeskGrowthReset.cfg", "proof/DeskGrowthWrap.cfg", "proof/ReceiptGrowth.cfg",
    "proof/ReceiptGrowth.tla", "proof/ReceiptGrowthEarly.cfg", "proof/ReceiptGrowthFirst.cfg",
    "proof/ReceiptGrowthFloor.cfg", "proof/ReceiptGrowthIndex.cfg", "proof/ReceiptGrowthRetry.cfg",
    "proof/Snapshot.tla", "proof/snapshot_good.cfg", "proof/snapshot_prefix.cfg",
    "proof/snapshot_read.cfg", "proof/snapshot_revision.cfg", "proof/snapshot_stale.cfg",
    "src/desk/memory/v2.rs", "src/desk/upgrade.rs", "src/peers/listing.rs", "src/root/growth.rs",
    "src/root/memory/v3.rs", "test/large.mjs", "test/ring.mjs", "test/race.mjs", "test/reject.mjs",
}
CHANGED = {
    "proof/RegistryPages.tla", "proof/dependencies.sha256", "proof/verification.toml",
    "src/desk/memory/mod.rs", "src/desk/mod.rs", "src/lib.rs", "src/peers.rs",
    "src/root/memory/mod.rs", "src/root/mod.rs", "test/capacity-keep.mjs",
    "test/capacity.mjs", "test/operations.mjs", "test/overflow.mjs", "test/trace.mjs",
}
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
        require(name.startswith("/") and not name.startswith("//") and str(Path(name)) == name and ".." not in Path(name).parts
                and name not in sources and entry == record and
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
    require(digest(directory / "fees.SHA256SUMS") == sha256(sums.encode()).hexdigest(), "output checksum list")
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
        require(current.resolve() == current, current)
        require(digest(current) == entry["sha256"] and current.stat().st_size == entry["bytes"], current)
    require(external == EXTERNAL | PRIOR, "external source list")
    for group in ("src", "test", "proof"):
        present = {str(f.relative_to(HERE)) for f in (HERE/group).rglob("*")
                   if "node_modules" not in f.parts and f.is_file()}
        require(present == {n for n in local if n.startswith(group + "/")}, group)
    return len(local)


def wire(before, after, prior_client, next_client):
    # The shared scalar query has the same empty request and the same limits.
    # A full interface comparison also freezes type references, constructor,
    # request and reply envelopes and resource limits for every old method.
    methods = before["methods"]
    names = [m["name"] for m in methods]
    require(len(names) == len(set(names)) == 27 and "route_cursor" not in names, "V3 interface")
    template = methods[names.index("version")]
    response = dict(template["response"], items=[{"bits": 16, "k": "u"}])
    cursor = dict(template, name="route_cursor", response=response)
    expected = sorted([*methods, cursor], key=lambda item: item["name"])
    require(json.dumps(after, sort_keys=True) == json.dumps(dict(before, methods=expected), sort_keys=True),
            "preserved Wire interface and route_cursor() -> u16")

    # Neither generated client is executed. All predecessor client bytes,
    # including type declarations and method codecs, must remain unchanged.
    lines = prior_client.splitlines(keepends=True)
    scalar, = (line for line in lines if line.startswith(b"export const version = "))
    added = (scalar.replace(b"version", b"route_cursor")
             .replace(b'{"k":"text"}', b'{"bits":16,"k":"u"}').replace(b"string", b"number"))
    at = next(i for i, line in enumerate(lines) if line.startswith(b"export const routes = "))
    lines.insert(at, added)
    require(b"".join(lines) == next_client, "generated client and cursor codec")
    return len(expected)


def predecessor(build, sources, directory, pin):
    manifest = str(directory / "fees.manifest.json")
    record = build["compatibility"].pop("upgrade_from")
    require(record == sources[manifest] and record["sha256"] == pin, "recorded predecessor")


def verify():
    baseline, old, a, ma, ca, before = image(OLD, BASE)
    candidate, new, b, mb, cb, after = image(NEW, NEXT)
    require(baseline["wasm"] != candidate["wasm"], "distinct receiver images")
    require(ca == cb and old["fees.policies.json"] == new["fees.policies.json"], "retained policies")
    # Static code size can vary. The root admission, startup and memory
    # regions must be compatible. Installed KEEP tests cover the new owners.
    for field in ("data_end", "heap_base", "startup_reset_bytes"):
        ma.pop(field)
        mb.pop(field)
    require(ma == mb, "retained memory contract")
    for field in ("build_seconds", "generated_directories", "raw_wasm", "raw_wasm_sha256", "source_files"):
        a.pop(field)
        b.pop(field)
    predecessor(a, before, GRANDPARENT, PREVIOUS)
    predecessor(b, after, OLD, BASE)
    require(a == b, "tooling, compiler, runtime and compatibility configuration")
    for suffix in WIRE[2:]:
        require(old["fees." + suffix] == new["fees." + suffix], suffix)
    count = wire(read(OLD / "fees.wire.json"), read(NEW / "fees.wire.json"),
                 (OLD / "fees.wire.ts").read_bytes(), (NEW / "fees.wire.ts").read_bytes())

    # Pin the complete source delta, including the replacement of the earlier
    # artifact set. Older owner declarations and all SDK packages must match.
    added = {str(RECORDED / name) for name in ADDED}
    changed = {str(RECORDED / name) for name in CHANGED}
    require(after.keys() - before.keys() == added | {str(APP / name) for name in PRIOR}, "added sources")
    require(before.keys() - after.keys() == {str(APP / name) for name in OLDER}, "removed sources")
    delta = {name for name in before.keys() & after.keys() if before[name] != after[name]}
    require(delta == changed, "source delta")
    return dict(baseline=baseline, candidate=candidate, changedSources=sorted(CHANGED),
                addedSources=sorted(ADDED), removedSources=[], predecessorFiles=len(PRIOR),
                supersededPredecessorFiles=len(OLDER), compiler=ca["identity"],
                policySha256=new["fees.policies.json"], wireSha256=new["fees.wire.json"],
                methods=count, retainedMethods=27, addedQuery="route_cursor() -> u16",
                ledgerSourceSha256=after[str(APP / "src/ledger.rs")]["sha256"], siblingFiles=restored(after))


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))

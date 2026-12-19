"""Audit the local J17 pool archives and the single added owner query.

All archived source paths are labels. Do not read the staging tree, execute
generated code, or extract an archive. Only the optional working-tree check
reads the current application, and only its compilation and design inputs.
"""
import argparse
import base64
import gzip
import json
from hashlib import sha256
from pathlib import Path


HERE = Path(__file__).absolute().parent
APP = HERE.parents[2] if HERE.name == "archive" and HERE.parent.name == "owner14" else HERE.parents[1]
OUT = APP / "target"
OLD = OUT / "candidate13"
NEW = OUT / "candidate14"
KEEP = OUT / "upgrade1314"
RECORDED = OUT / "src-candidate13"
BASE = "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1"
NEXT = "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a"
UPGRADE = "7ea49e0c2b76cfed2071af6e40f0b7a09bb8a3026b20014fb143466a7ac2d78a"
BASE_WASM = "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711"
NEXT_WASM = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
UPGRADE_WASM = NEXT_WASM
EDITS = {
    "src/book/mod.rs": (b"\nmod monitor;\nmod policy;\n", b"\nmod monitor;\nmod owner_activity;\nmod policy;\n"),
    "src/owner_history.rs": (b"\nfn entry(row: book::Row)", b"\npub(crate) fn entry(row: book::Row)"),
}
CHANGED = set(EDITS)
ADDED = {"src/book/owner_activity.rs"}
ROOT_FILES = {"Cargo.lock", "Cargo.toml", "rust-toolchain.toml", "build.rs"}
WIRE = ("wire.json", "wire.ts", "wire.runtime.mjs", "wire.runtime.mts", "wire.codec.mjs", "wire.codec.mts")
OUTPUTS = {"rangeswap." + ext for ext in (*WIRE, "wasm", "raw.wasm", "memory.json", "inspect.json",
           "toolchain.txt", "build.json", "metadata.json.gz", "source-before.json", "wasm-tool",
           "raw.policies.json", "policies.json", "origin.json", "source-archive.json.gz")}

ARTIFACTS = OUTPUTS | {"rangeswap.manifest.json", "rangeswap.SHA256SUMS"}


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified pool archive input {label}")


def digest(path):
    require(path.is_file() and not path.is_symlink(), path)
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def source_map(directory, manifest, prior):
    edits = {str(RECORDED / rel): pair for rel, pair in EDITS.items()}
    before = read(directory / "rangeswap.source-before.json")
    with gzip.open(directory / "rangeswap.source-archive.json.gz", "rb") as stream:
        archive = json.load(stream)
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
        if prior is not None and name in edits:
            # Reverse only the module declaration and visibility edits.
            # All remaining bytes must reproduce the archived Build 13 files.
            old, new = edits[name]
            require(blob.count(new) == 1 and sha256(blob.replace(new, old)).hexdigest() == prior[name]["sha256"],
                    "retained source bytes in " + name)
        sources[name] = record
    for package in manifest["canonicalBuild"]["compatibility"]["sdk_packages"]:
        entry = package["archive"]
        require(sources[entry["path"]] == entry, package["name"])
    return sources


def image(directory, pin, wasm, prior=None):
    path = directory / "rangeswap.manifest.json"
    require(digest(path) == pin, path)
    manifest = read(path)
    require(manifest["format"] == "cdk-rsx-typed-root-artifacts-v1" and manifest["package"] == "rangeswap"
            and manifest["sourceUnchangedDuringBuild"] is True and manifest["features"] == []
            and manifest["implementation"] == "cdk-rsx", path)
    hashes = {}
    for item in manifest["outputs"]:
        name = Path(item["path"]).name
        file = directory / name
        require(name in OUTPUTS and name not in hashes and str(file) == item["path"]
                and digest(file) == item["sha256"] and file.stat().st_size == item["bytes"], name)
        hashes[name] = item["sha256"]
    require(hashes.keys() == OUTPUTS and hashes["rangeswap.wasm"] == manifest["wasmSha256"] == wasm, directory)
    sums = "".join(f"{h}  {name}\n" for name, h in hashes.items()) + f"{pin}  rangeswap.manifest.json\n"
    require(digest(directory / "rangeswap.SHA256SUMS") == sha256(sums.encode()).hexdigest(), "output checksum list")
    build = read(directory / "rangeswap.build.json")
    compat = build["compatibility"]
    require(build == manifest["canonicalBuild"] and build["source_archive"] is True
            and build["manifest_path"] == str(RECORDED / "Cargo.toml")
            and build["source_unchanged_during_build"] is True and build["runtime"] == "typed-root"
            and build["target"] == "wasm64-unknown-unknown" and build["features"] == []
            and build["generated_directories"] == [str(directory)] and compat["status"] == "approved"
            and build["feature_options"] == [] and not compat["aliases"]["entries"]
            and build["wasm_tool_sha256"] == hashes["rangeswap.wasm-tool"]
            and compat["context_inputs"]["compiler"] == manifest["compiler"]
            == (directory / "rangeswap.toolchain.txt").read_text(), "build and compiler identity")
    origin = read(directory / "rangeswap.origin.json")
    require(origin["installed_sha256"] == hashes["rangeswap.wasm"]
            and origin["raw_sha256"] == hashes["rangeswap.raw.wasm"] == build["raw_wasm_sha256"], "origin")
    policy = read(directory / "rangeswap.policies.json")
    require(hashes["rangeswap.policies.json"] == hashes["rangeswap.raw.policies.json"] and
            all(e["context"] == compat["context"] for e in policy["entries"]), "policy classes")
    compiler, = [e for e in policy["entries"] if e["scope"] == "compiler/" + build["target"]]
    require(compiler["raw"] == compiler["identity"], "compiler class")
    memory = read(directory / "rangeswap.memory.json")
    require(memory["upgrade_option"] == "wasm_memory_persistence=keep" and memory["memory64"] is True
            and memory["startup_reset_bytes"] == memory["data_end"] - memory["startup_reset_offset"]
            and memory["heap_base"] == (memory["data_end"] + 15) // 16 * 16
            and memory["heap_base"] <= memory["static_limit"], "memory layout")
    inspection = read(directory / "rangeswap.inspect.json")
    require(inspection["bytes"] == (directory / "rangeswap.wasm").stat().st_size
            and all(inspection[k] == memory[k] for k in ("memory64", "pointer_width", "raw_methods")),
            "inspected module")
    sources = source_map(directory, manifest, prior)
    summary = dict(manifest=pin, wasm=hashes["rangeswap.wasm"], archive=hashes["rangeswap.source-archive.json.gz"],
                   sources=len(sources), outputs=len(hashes), wire=hashes["rangeswap.wire.json"])
    return summary, hashes, build, memory, compiler, sources


def normalized(wire):
    """Compare method contracts independently of generated TypeN labels."""
    require(set(wire) == {"constructor", "encoding", "format", "methods", "types"}, "Wire fields")
    resolved = {}

    def expand(node, parents=()):
        if isinstance(node, list):
            return [expand(v, parents) for v in node]
        if not isinstance(node, dict):
            return node
        if node.get("k") != "ref":
            return {k: expand(v, parents) for k, v in node.items()}
        name = node["name"]
        require(set(node) == {"name", "k"} and name in wire["types"] and name not in parents, name)
        if name not in resolved:
            resolved[name] = expand(wire["types"][name], (*parents, name))
        return resolved[name]

    init = (wire["format"], wire["encoding"], expand(wire["constructor"]))
    methods = {m["name"]: expand(m) for m in wire["methods"]}
    require(len(methods) == len(wire["methods"]) and resolved.keys() == wire["types"].keys(),
            "unique Wire methods and reachable types")
    return init, methods


def client(wire, text):
    # Check generated TypeScript metadata as JSON. No generated code is run.
    prefix = "const $types = globalThis.JSON.parse("
    lines = text.splitlines()
    types, = [line for line in lines if line.startswith(prefix)]
    require(types.endswith(");") and json.loads(json.loads(types[len(prefix):-2])) == wire["types"],
            "TypeScript types")
    calls = [line for line in lines if line.startswith("export const ")]
    for method, line in zip(wire["methods"], calls, strict=True):
        name, mode = method["name"], method["mode"]
        start = "export const " + name + " = (() => { const codec = $createCodec("
        require(line.startswith(start), name)
        schema, end = json.JSONDecoder().raw_decode(line, len(start))
        tail = f', $types); return {{ methodName: "{name}", mode: "{mode}" as const, '
        require(schema == method and line[end:].startswith(tail), "generated method " + name)


def owner_query(before):
    # Reuse the exact existing operation and balance projections, including
    # every nested field. Field order matters for the Postcard wire format.
    def uint(bits):
        return dict(k="u", bits=bits)

    def record(**fields):
        return dict(k="record", fields=[dict(name=k, value=v) for k, v in fields.items()])

    page = before["operation_page"]
    fields = page["response"]["items"][0]["fields"]
    rows, = (field["value"] for field in fields if field["name"] == "rows")
    item = record(transaction=uint(32), operation=rows["item"])
    principal = dict(k="principal")
    cursor = dict(k="list", item=uint(64))
    flag = dict(k="bool")
    result = record(owner=principal, pool=principal, registry=principal, creation=uint(64),
                    ledger0=principal, ledger1=principal, records=uint(64), mode=uint(8),
                    can_exit=flag, paused=flag, retired=flag, balances=before["balances"]["response"]["items"][0],
                    pending_funding=uint(16), examined=uint(8), next=cursor, rows=dict(k="list", item=item))
    return dict(page, name="owner_activity", mode="query",
                request=dict(page["request"], items=[cursor, uint(8), flag]),
                response=dict(page["response"], items=[dict(k="option", item=result)]))


def wire(before, after):
    init, retained = normalized(before)
    other, methods = normalized(after)
    require(init == other and len(retained) == 105 and "owner_activity" not in retained, "Wire constructor")
    expected = dict(retained, owner_activity=owner_query(retained))
    require(json.dumps(methods, sort_keys=True) == json.dumps(expected, sort_keys=True),
            "all retained methods and owner_activity")
    return len(methods)


def application(sources):
    local = {str(Path(name).relative_to(RECORDED)): item["sha256"]
             for name, item in sources.items() if Path(name).is_relative_to(RECORDED)}
    return {name: pin for name, pin in local.items()
            if name in ROOT_FILES or name.startswith(("src/", "design/"))}


def check_current(program, root=APP):
    # No matching against incidental checkout files or the build snapshot.
    found = set(ROOT_FILES)
    for folder in ("src", "design"):
        tree = root / folder
        require(tree.is_dir() and not tree.is_symlink(), tree)
        for file in tree.rglob("*"):
            require(not file.is_symlink(), file)
            if file.is_file():
                found.add(str(file.relative_to(root)))
    require(found == program.keys(), "current program file set")
    for name in sorted(found):
        require(digest(root / name) == program[name], name)


def source_change(before, after, upgrade):
    # All auxiliary inputs and SDK source bytes must still be identical.
    # The upgrade additionally captures the entire previous release.
    added = {str(RECORDED / name) for name in ADDED}
    changed = {str(RECORDED / name) for name in CHANGED}
    require(after.keys() == before.keys() | added and not (before.keys() & added), "source file set")
    require({name for name in before if before[name] != after[name]} == changed, "source changes")
    earlier = {}
    for name in ARTIFACTS:
        path = OLD / name
        earlier[str(path)] = dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)
    require(not earlier.keys() & after.keys() and upgrade == {**after, **earlier}, "KEEP predecessor inputs")


def workflow(build, sources):
    flows = {}
    for item in build["takt_workflows"]:
        scope = item["scope"]
        name = scope.split("::")[-1]
        document = str(RECORDED / "design" / (name + ".takt.json"))
        require(name not in flows and scope == "crate::workflows::" + name
                and item["document"] == document and document in sources, "workflow document")
        flows[name] = dict(source=item["source_hash"], code=item["code_hash"], mapping=item["map_hash"],
                           bindings=item["bindings"], document=sources[document]["sha256"])
    require(set(flows) == {"payment", "swap"}, "Takt workflow set")
    return flows


def compare_builds(builds, memories, source):
    a, b, c = builds
    require(all("upgrade_from" not in build["compatibility"] for build in (a, b)), "fresh build")
    parent = c["compatibility"]["upgrade_from"]
    require(parent["sha256"] == BASE and parent == source[str(OLD / "rangeswap.manifest.json")],
            "recorded predecessor")

    def recipe(build):
        # The source-tree path, rustflags, SDK, compiler, Takt maps, feature
        # options and runtime must also agree. Output locations may differ.
        omit = {"build_seconds", "generated_directories", "raw_wasm_sha256", "source_files"}
        result = {k: v for k, v in build.items() if k not in omit}
        result["compatibility"] = {k: v for k, v in build["compatibility"].items() if k != "upgrade_from"}
        return result

    require(recipe(a) == recipe(b) == recipe(c), "retained build recipe and Takt contracts")
    # Compiled text may move the end of the data segment. Its reset and heap
    # relationships were checked on each image before comparing the layout.
    varying = {"data_end", "heap_base", "startup_reset_bytes"}
    layouts = [{k: v for k, v in memory.items() if k not in varying} for memory in memories]
    require(layouts[0] == layouts[1] == layouts[2], "retained memory and raw methods")


def reports(compiler, fresh, upgrade, preflight):
    identity = {k: compiler[k] for k in ("scope", "identity", "raw")}

    def verified(directory, wasm):
        return dict(compiler=identity, manifest=str(directory / "rangeswap.manifest.json"), wasm_sha256=wasm)

    require(fresh == verified(NEW, NEXT_WASM), "fresh CLI verification")
    require(upgrade == verified(KEEP, UPGRADE_WASM), "KEEP CLI verification")
    require(preflight["status"] == "compiler-policy-match"
            and preflight["baseline"] == verified(OLD, BASE_WASM)
            and preflight["candidate"] == upgrade, "exact upgrade preflight")


def build_logs(directory, compiler):
    # Only read a selected successful session, never scan previous attempts.
    root = APP / "services/owner-activity/target"
    folder = Path(directory).absolute()
    require(folder.parent == root and folder.name.startswith("build-") and folder.resolve() == folder,
            "owner activity build directory")
    pins = {}
    for name in ("fresh.log", "keep.log", "verified-fresh.log", "verified-keep.log", "preflight.log"):
        pins[name] = digest(folder / name)
    for name, artifact in (("fresh.log", NEW), ("keep.log", KEEP)):
        lines = (folder / name).read_text().splitlines()
        expected = ["Prepared " + str(artifact / "rangeswap.wasm"),
                    "Wire     " + str(artifact / "rangeswap.wire.json")]
        require(lines[-2:] == expected and all(lines.count(line) == 1 for line in expected), name)
    reports(compiler, read(folder / "verified-fresh.log"), read(folder / "verified-keep.log"),
            read(folder / "preflight.log"))
    return dict(directory=str(folder.relative_to(APP)), sha256=pins)


def verify(current=True, logs=None):
    baseline, old, a, ma, ca, before = image(OLD, BASE, BASE_WASM)
    candidate, new, b, mb, cb, after = image(NEW, NEXT, NEXT_WASM, before)
    keep, successor, c, mc, cc, upgrade = image(KEEP, UPGRADE, UPGRADE_WASM, before)
    require(BASE_WASM not in (NEXT_WASM, UPGRADE_WASM), "distinct successor")
    require(ca == cb == cc and old["rangeswap.policies.json"] == new["rangeswap.policies.json"]
            == successor["rangeswap.policies.json"], "retained compiler and policies")
    source_change(before, after, upgrade)
    compare_builds((a, b, c), (ma, mb, mc), upgrade)
    flows = workflow(a, before)
    require(flows == workflow(b, after) == workflow(c, upgrade), "retained Takt documents and bindings")
    # KEEP adds the prior image and its build provenance. The generated
    # module, raw module, type system, clients and all runtime files agree.
    different = {name for name in new if new[name] != successor[name]}
    require(different == {"rangeswap.build.json", "rangeswap.source-before.json",
                          "rangeswap.source-archive.json.gz"}, "fresh and KEEP output parity")
    for suffix in WIRE[2:]:
        name = "rangeswap." + suffix
        require(old[name] == new[name], "retained " + name)
    prior = read(OLD / "rangeswap.wire.json")
    latest = read(NEW / "rangeswap.wire.json")
    count = wire(prior, latest)
    for directory, schema in ((OLD, prior), (NEW, latest), (KEEP, latest)):
        client(schema, (directory / "rangeswap.wire.ts").read_text())
    program = application(after)
    if current:
        check_current(program)
    result = dict(baseline=baseline, candidate=candidate, keep=keep, changedSources=sorted(CHANGED),
                addedSources=sorted(ADDED), sourcePins={k: program[k] for k in sorted(CHANGED | ADDED)},
                applicationFiles=len(program), predecessorFiles=len(ARTIFACTS), compiler=ca["identity"],
                policySha256=new["rangeswap.policies.json"], methods=count, retainedMethods=105,
                addedQuery="owner_activity", takt=flows)
    if logs is not None:
        result["logs"] = build_logs(logs, ca)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-only", action="store_true", help="skip the current program comparison")
    parser.add_argument("--logs", type=Path, help="directory of a completed build_local.py session")
    args = parser.parse_args()
    print(json.dumps(verify(current=not args.archive_only, logs=args.logs), indent=2))

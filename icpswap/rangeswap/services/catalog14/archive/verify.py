"""Offline J1, J12 and J20 V1-to-V2 catalog archive and KEEP boundary checks.

Read the two pinned artifacts. Never execute, unpack or import archived inputs.
Use source records from the manifests only after checking their local anchors.
"""
import base64
import gzip
import json
import re
import sys
from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[2]
# Absolute names recorded by the CLI are archive labels only. Never read or
# resolve any path under the original staged source location.
RECORDED = BASE / "target/index/catalog-growth-v1-sources"
SUCCESSOR = BASE / "target/index/catalog-growth-v2-sources"
INDEX = RECORDED / "services/index"
V1 = BASE / "target/index/catalog-growth-v1/build"
V2 = BASE / "target/index/catalog-growth-v2/build"
V1_MANIFEST = "841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62"
V1_WASM = "ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2"
V2_MANIFEST = "86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a"
V2_WASM = "4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161"
OUTPUTS = set("""wasm raw.wasm wire.json wire.ts memory.json inspect.json toolchain.txt
build.json metadata.json.gz source-before.json wasm-tool raw.policies.json policies.json
origin.json wire.runtime.mts wire.codec.mts wire.runtime.mjs wire.codec.mjs
source-archive.json.gz""".split())
V1_REPORT = "e7776a526e2153f4aadc55041802bd25d3899d28c2e237ba6e6f55271ffc6d63"
DECLARATIONS = {"src/lib.rs", "src/directory/mod.rs"}
RETAINED = {"src/directory/memory/mod.rs", "src/directory/memory/v1.rs",
            "src/root/memory/mod.rs", "src/root/memory/v1.rs", "src/root/memory/v2.rs",
            "src/root/mod.rs", "src/operators.rs", "src/peers.rs", "src/consent.rs"}


def check(condition, message):
    if not condition:
        raise ValueError(f"mismatch or missing evidence for {message}")


def digest(blob):
    return sha256(blob).hexdigest()


def file_record(path):
    check(not path.is_relative_to(RECORDED) and not path.is_relative_to(SUCCESSOR)
          and not path.is_symlink() and path.is_file(), path)
    h = sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return dict(path=str(path), bytes=path.stat().st_size, sha256=h.hexdigest())


def packed(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def archive_sources(directory, manifest):
    # The 0.1.5 CLI stores compact JSON in canonical file order, rooted at
    # "/" for these builds. Match each row exactly, decoding base64 in blocks
    # to avoid retaining compressed predecessor files or build tools in memory.
    sources, keep = {}, {}
    staging = RECORDED if directory == V1 else SUCCESSOR
    app = staging / "services/index"
    archive = directory / "catalog.source-archive.json.gz"
    with gzip.open(archive, "rb") as stream:
        def literal(value):
            check(stream.read(len(value)) == value, "archive framing " + str(value[:120]))

        literal(b'{"commit":' + packed(manifest["commit"]) + b',"files":[')
        for i, record in enumerate(manifest["sources"]):
            name = record["path"]
            p = Path(name)
            n = record["bytes"]
            check(name.startswith("/") and not name.startswith("//") and ".." not in p.parts
                  and name == str(p) and p not in sources and n >= 0
                  and set(record) == {"path", "bytes", "sha256"}, name)
            literal((b',' if i else b'') + b'{"bytes":' + str(n).encode() + b',"contents_base64":"')
            save = p.is_relative_to(app) and str(p.relative_to(app)) in DECLARATIONS
            if save:
                check(n < 1_000_000, name)
            payload = bytearray()
            h = sha256()
            left = n
            while left:
                count = min(left, 3 * 131072)
                raw = base64.b64decode(stream.read(4 * ((count + 2) // 3)), validate=True)
                check(len(raw) == count, name)
                h.update(raw)
                if save:
                    payload.extend(raw)
                left -= count
            check(h.hexdigest() == record["sha256"], name)
            literal(b'","path":' + packed(name[1:]) + b',"sha256":' + packed(h.hexdigest()) + b'}')
            if save:
                keep[str(p.relative_to(app))] = payload.decode()
            # Compare the same project files by relative name. Verify the
            # original absolute archive paths and bytes before normalization.
            if p.is_relative_to(staging):
                p = RECORDED / p.relative_to(staging)
                record = {**record, "path": str(p)}
            else:
                check(not p.is_relative_to(RECORDED) and not p.is_relative_to(SUCCESSOR), name)
            check(p not in sources, "unique input " + name)
            sources[p] = record
        literal(b'],"format":"cdk-rsx-exact-source-v1","recorded_build_root":"//"}')
        check(not stream.read(1), "trailing archive data")
    check(set(keep) == DECLARATIONS, "catalog Rust source declarations")
    return sources, keep


@dataclass
class Image:
    directory: Path
    files: dict
    build: dict
    memory: dict
    compiler: dict
    sources: dict
    text: dict
    wire: dict

    def summary(self):
        names = ("manifest.json", "wasm", "source-archive.json.gz", "wire.json", "policies.json")
        return {"sha256": {k: self.files[k]["sha256"] for k in names},
                "outputs": len(OUTPUTS), "sources": len(self.sources),
                "wasmBytes": self.files["wasm"]["bytes"],
                "memory": layout_changes(self.memory)}


def layout_changes(m):
    return {k: m[k] for k in ("data_end", "heap_base", "startup_reset_bytes")}


def layout(m):
    check(m["memory64"] is True and m["upgrade_option"] == "wasm_memory_persistence=keep"
          and m["static_data_base"] <= m["data_end"] <= m["heap_base"] <= m["static_limit"]
          and m["heap_base"] == (m["data_end"] + 15) // 16 * 16
          and m["startup_reset_bytes"] == m["data_end"] - m["startup_reset_offset"], "KEEP memory")
    return {k: v for k, v in m.items() if k not in layout_changes(m)}


def image(directory, pin, wasm):
    def path(suffix):
        return directory / ("catalog." + suffix)

    def read(suffix):
        return json.loads(path(suffix + ".json").read_bytes())

    record = file_record(path("manifest.json"))
    check(record["sha256"] == pin, path("manifest.json"))
    manifest = read("manifest")
    check(manifest["format"] == "cdk-rsx-typed-root-artifacts-v1" and manifest["package"] == "catalog"
          and manifest["implementation"] == "cdk-rsx" and manifest["sourceUnchangedDuringBuild"] is True
          and manifest["features"] == [] and manifest["wasmSha256"] == wasm, "manifest identity")
    files = {}
    for item in manifest["outputs"]:
        name = Path(item["path"]).name.removeprefix("catalog.")
        check(name in OUTPUTS and name not in files and item == file_record(path(name)), name)
        files[name] = item
    check(set(files) == OUTPUTS and files["wasm"]["sha256"] == wasm, "output list")
    files["manifest.json"] = record
    checksums = "".join(f"{r['sha256']}  catalog.{k}\n" for k, r in files.items()).encode()
    check(checksums == path("SHA256SUMS").read_bytes(), "checksum list")
    files["SHA256SUMS"] = file_record(path("SHA256SUMS"))

    build = read("build")
    compat = build["compatibility"]
    staging = RECORDED if directory == V1 else SUCCESSOR
    check(build == manifest["canonicalBuild"] and build["source_archive"] is True
          and build["source_unchanged_during_build"] is True and build["package"] == "catalog"
          and build["manifest_path"] == str(staging / "services/index/Cargo.toml")
          and build["features"] == build["feature_options"] == []
          and build["target"] == "wasm64-unknown-unknown" and build["runtime"] == "typed-root"
          and build["generated_directories"] == [str(directory)] and compat["status"] == "approved"
          and not compat["aliases"]["entries"] and build["wasm_tool_sha256"] == files["wasm-tool"]["sha256"]
          and manifest["compiler"] == compat["context_inputs"]["compiler"] == path("toolchain.txt").read_text(),
          "build toolchain and settings")
    check(build["source_files"] == len(manifest["sources"]) and manifest["sources"] == read("source-before"),
          "immutable input list")
    origin = read("origin")
    check(origin["installed_sha256"] == wasm and
          origin["raw_sha256"] == files["raw.wasm"]["sha256"] == build["raw_wasm_sha256"], "origin")
    policy = read("policies")
    check(files["policies.json"]["sha256"] == files["raw.policies.json"]["sha256"]
          and all(e["context"] == compat["context"] for e in policy["entries"]), "policy inputs")
    compiler, = [e for e in policy["entries"] if e["scope"] == "compiler/" + build["target"]]
    check(compiler["raw"] == compiler["identity"], "compiler identity")
    memory = read("memory")
    layout(memory)
    inspect = read("inspect")
    check(inspect["bytes"] == files["wasm"]["bytes"]
          and all(inspect[k] == memory[k] for k in ("memory64", "pointer_width", "raw_methods")), "module inspection")
    wire = read("wire")
    check(wire["format"] == "cdk-rsx-wire-v1" and wire["encoding"] == "postcard"
          and len(wire["methods"]) == len({row["name"] for row in wire["methods"]}) == (23 if directory == V1 else 24)
          and wire["constructor"]["request"]["items"] == [{"k": "unit"}], "Wire surface")
    sources, text = archive_sources(directory, manifest)
    for sdk in compat["sdk_packages"]:
        entry = sdk["archive"]
        check(sources.get(Path(entry["path"])) == entry, sdk["name"])
    return Image(directory, files, build, memory, compiler, sources, text, wire)


def normalized(wire):
    """Compare method contracts independently of generated TypeN labels."""
    check(set(wire) == {"constructor", "encoding", "format", "methods", "types"}, "Wire fields")
    resolved = {}

    def expand(node, parents=()):
        if isinstance(node, list):
            return [expand(v, parents) for v in node]
        if not isinstance(node, dict):
            return node
        if node.get("k") != "ref":
            return {k: expand(v, parents) for k, v in node.items()}
        name = node["name"]
        check(set(node) == {"name", "k"} and name in wire["types"] and name not in parents, name)
        if name not in resolved:
            resolved[name] = expand(wire["types"][name], (*parents, name))
        return resolved[name]

    init = (wire["format"], wire["encoding"], expand(wire["constructor"]))
    methods = {m["name"]: expand(m) for m in wire["methods"]}
    check(len(methods) == len(wire["methods"]) and resolved.keys() == wire["types"].keys(),
            "unique Wire methods and reachable types")
    return init, methods


def client(wire, text):
    # Check generated TypeScript metadata as JSON. No generated code is run.
    prefix = "const $types = globalThis.JSON.parse("
    lines = text.splitlines()
    types, = [line for line in lines if line.startswith(prefix)]
    check(types.endswith(");") and json.loads(json.loads(types[len(prefix):-2])) == wire["types"],
            "TypeScript types")
    calls = [line for line in lines if line.startswith("export const ")]
    for method, line in zip(wire["methods"], calls, strict=True):
        name, mode = method["name"], method["mode"]
        start = "export const " + name + " = (() => { const codec = $createCodec("
        check(line.startswith(start), name)
        schema, end = json.JSONDecoder().raw_decode(line, len(start))
        tail = f', $types); return {{ methodName: "{name}", mode: "{mode}" as const, '
        check(schema == method and line[end:].startswith(tail), "generated method " + name)


def baseline_report(a):
    # This project has an earlier proof-plan report. Validate its identities,
    # links and scenario pins independently from the new comparison.
    root = V1.parent
    data = (root / "report.json").read_bytes()
    check(digest(data) == V1_REPORT, "historical V1 evidence")
    report = json.loads(data)
    check(report["status"] == "checks-passed" and not report["skipped"] and
          not report["designOnly"], "V1 proof plan")
    for name, pin in report["inputs"].items():
        check(a.sources[INDEX / name]["sha256"] == pin, "V1 proof input " + name)
    links = 0
    installed = 0
    for row in report["checks"]:
        if "report" not in row:
            check(row["kind"] == "custom" and row["status"] == "app-command-passed", row["name"])
            continue
        p = Path(row["report"])
        check(p.is_relative_to(root) and ".." not in p.parts and file_record(p)["sha256"] == row["sha256"],
              "V1 linked check " + row["name"])
        links += 1
        if row["kind"] == "build":
            check(row["status"] == "verified" and p == V1 / "catalog.manifest.json" and
                  row["sha256"] == V1_MANIFEST and row["wasmSha256"] == V1_WASM, "V1 build")
        if row["kind"] == "installed":
            result = json.loads(p.read_bytes())
            scenario = result["scenario"]
            check(result["status"] == "PASS" and
                  result.get("artifact", result.get("baseline")) == a.files["manifest.json"]
                  and a.sources[Path(scenario["path"])] == scenario and
                  row["manifestSha256"] == V1_MANIFEST and row["wasmSha256"] == V1_WASM,
                  "V1 installed " + row["name"])
            installed += 1
    return {"reportSha256": V1_REPORT, "checks": len(report["checks"]), "linkedReports": links,
            "installed": installed, "inputs": len(report["inputs"]), "qualified": report["qualified"]}


def unchanged_boundary(a, b):
    check(b.build["compatibility"]["upgrade_from"] == a.files["manifest.json"], "V1 predecessor")
    for record in a.files.values():
        check(b.sources.get(Path(record["path"])) == record, "V1 embedded " + Path(record["path"]).name)
    same = {"raw.policies.json", "policies.json", "toolchain.txt", "wasm-tool"}
    for k in sorted(OUTPUTS):
        if k.startswith(("wire.codec.", "wire.runtime.")) or k in same:
            check(a.files[k]["sha256"] == b.files[k]["sha256"], k)
    check(layout(a.memory) == layout(b.memory), "retained memory and runtime")
    check(a.compiler == b.compiler, "compiler")
    def recipe(build):
        copy = deepcopy(build)
        for k in ("build_seconds", "generated_directories", "source_files", "raw_wasm_sha256", "manifest_path"):
            del copy[k]
        copy["compatibility"].pop("upgrade_from", None)
        return copy
    check(recipe(a.build) == recipe(b.build), "build recipe")
    for k in sorted(RETAINED):
        check(a.sources[INDEX / k] == b.sources[INDEX / k], k)


def owner_method(old):
    # Use the old pools bounds, optional cursor and list type, prepending
    # the explicit public owner. Confirm the reply field order independently.
    method = deepcopy(old["pools"])
    owner, = old["get_user_pools"]["request"]["items"]
    cursor, limit = method["request"]["items"]
    pools, = method["response"]["items"]
    check(owner == {"k": "principal"} and cursor == {"k": "option", "item": owner}
          and limit == {"k": "u", "bits": 8} and pools == {"k": "list", "item": owner},
          "V1 paging schema")
    method["name"] = "owner_pools_page"
    method["request"]["items"] = [owner, cursor, limit]
    fields = [("owner", owner), ("pools", pools), ("examined", limit), ("next", cursor)]
    record = {"k": "record", "fields": [{"name": k, "value": v} for k, v in fields]}
    method["response"]["items"] = [{"k": "option", "item": record}]
    return method


def wire_change(before, after):
    init, old = normalized(before)
    new_init, new = normalized(after)
    check(init == new_init, "Wire constructor")
    check(set(new) == set(old) | {"owner_pools_page"}, "one additive query")
    for name in old:
        check(old[name] == new[name], "previous Wire method " + name)
    expected = owner_method(old)
    check(new["owner_pools_page"]["mode"] == "query", "owner_pools_page mode")
    check(new["owner_pools_page"] == expected, "owner_pools_page schema or limits")
    queries = sum(row["mode"] == "query" for row in old.values())
    return {"constructor": before["constructor"], "previousMethods": len(old),
            "unchangedUpdates": len(old) - queries, "previousQueries": queries,
            "candidateQueries": queries + 1, "newQuery": expected,
            "retainedContractsSha256": digest(packed(old))}


def receipts(a, b):
    def expected(image):
        return {"manifest": image.files["manifest.json"]["path"],
                "wasm_sha256": image.files["wasm"]["sha256"],
                "compiler": {k: image.compiler[k] for k in ("scope", "raw", "identity")}}
    root = V2.parent
    names = ("prior.verify", "candidate.verify", "prior.after", "preflight.log", "candidate.after", "build.log")
    before, current, restored, preflight, final = [json.loads((root / k).read_bytes()) for k in names[:-1]]
    check(before == restored == expected(a) and current == final == expected(b), "verified V1 and V2 modules")
    check(preflight["status"] == "compiler-policy-match" and preflight["baseline"] == before
          and preflight["candidate"] == current, "KEEP CLI preflight")
    lines = (root / "build.log").read_text().splitlines()
    check(lines[-2:] == [f"Prepared {V2}/catalog.wasm", f"Wire     {V2}/catalog.wire.json"],
          "V2 build log")
    return {name: file_record(root / name)["sha256"] for name in names}


def controls(a, b):
    # Exercise downstream checks independently of the trusted manifest hashes.
    failures = []
    def reject(expected, edit, verify=unchanged_boundary):
        altered = deepcopy(b)
        edit(altered)
        try:
            verify(a, altered)
        except ValueError as exc:
            check(str(exc) == f"mismatch or missing evidence for {expected}", exc)
            failures.append(expected)
            return
        raise AssertionError(f"accepted altered {expected}")
    reject("exact V2 source list", lambda c: c.sources.pop(INDEX / "test/package-lock.json"), source_changes)
    reject("exact V2 edits", lambda c: c.sources[INDEX / "Cargo.lock"].update(sha256="0" * 64), source_changes)
    reject("published paging implementations", lambda c: c.text.update({
        "src/directory/mod.rs": c.text["src/directory/mod.rs"].replace("limit.min(100)", "limit.min(101)")}),
        old_pages)
    reject("V1 predecessor", lambda c: c.build["compatibility"]["upgrade_from"].update(sha256="0" * 64))
    reject("V1 embedded catalog.wasm", lambda c: c.sources.pop(V1 / "catalog.wasm"))
    reject("policies.json", lambda c: c.files["policies.json"].update(sha256="0" * 64))
    reject("retained memory and runtime", lambda c: c.memory.update(control_base=0))
    reject("KEEP memory", lambda c: c.memory.update(heap_base=0))
    retained = "src/directory/memory/v1.rs"
    reject(retained, lambda c: c.sources[INDEX / retained].update(sha256="0" * 64))

    def contracts(x, y):
        wire_change(x.wire, y.wire)

    def method(c, name):
        return next(m for m in c.wire["methods"] if m["name"] == name)
    reject("Wire constructor", lambda c: c.wire["constructor"].update(requestBytes=0), contracts)
    reject("previous Wire method pools", lambda c: method(c, "pools").update(responseBytes=0), contracts)
    reject("owner_pools_page mode", lambda c: method(c, "owner_pools_page").update(mode="update"), contracts)

    def reorder(c):
        ref, = method(c, "owner_pools_page")["response"]["items"]
        c.wire["types"][ref["item"]["name"]]["fields"].reverse()
    reject("owner_pools_page schema or limits", reorder, contracts)
    return failures


def old_pages(a, b):
    # Test the original page implementations as text independently from the
    # Wire method limits. Narrow the matches to these pinned Rust layouts.
    def pieces(image):
        lib = image.text["src/lib.rs"]
        directory = image.text["src/directory/mod.rs"]
        old_methods = {}
        for name in ("pools", "get_user_pools", "positions", "activity", "pending",
                     "refresh", "ingest", "scan", "collect"):
            pattern = rf"^(?:async )?fn {name}\(.*?^\}}"
            body, = re.findall(pattern, lib, re.MULTILINE | re.DOTALL)
            old_methods[name] = body
        for name, count in (("page", 2), ("visible", 1), ("user_pools", 1)):
            pattern = rf"^    (?:pub )?fn {name}\(.*?^    \}}"
            bodies = re.findall(pattern, directory, re.MULTILINE | re.DOTALL)
            check(len(bodies) == count, "page implementations " + name)
            old_methods[name] = bodies
        check("const BATCH: u8 = 8;" in lib, "ingest and snapshot caps")
        return old_methods
    original = pieces(a)
    check(pieces(b) == original, "published paging implementations")
    previous = a.text["src/directory/mod.rs"]
    current = b.text["src/directory/mod.rs"]
    check("const PAGE: u8 = 64;" in current and ".take(usize::from(limit.min(64)))" in previous
          and ".take(usize::from(limit.min(PAGE)))" in current, "64-entry pool list")
    check(".range((cursor.map_or(Unbounded, Excluded), Unbounded))" in current and
          "!(1..=PAGE).contains(&limit)" in current and
          "entries.by_ref().take(usize::from(limit))" in current and
          "self.visible(owner, id, pool)" in current, "owner paging boundary")
    return {"unchangedReadersSha256": digest(packed(original)), "owner_pools_page": 64,
            "pools": 64, "positions": 32, "activity": 100, "pending": 100,
            "refresh": 8, "ingest": 8, "admin_changes": 32}


def capacity(image, pools):
    source = image.text["src/directory/mod.rs"]
    for line in (f"const POOLS: usize = {pools};", "const PREFERENCES: usize = 65_536;",
                 "const POSITIONS: usize = 10_000;", "const PREFIX: u64 = 32_768;",
                 "pub const FILLS: u64 = 1_000_000;", "const SHARED: u64 = FILLS - PREFIX;",
                 "const TOTAL: u64 = POOLS as u64 * PREFIX + SHARED;"):
        check(line in source.splitlines(), "capacity declaration " + line)
    shared = 1_000_000 - 32_768
    return {"poolSlots": pools, "preferenceSlots": 65_536, "positions": 10_000,
            "perPool": 1_000_000, "protectedPrefix": 32_768, "shared": shared,
            "aggregateFillLimit": pools * 32_768 + shared, "unpagedOwnerPoolMaximum": pools}


# Each staged source is a *label*. Only compare an independently selected,
# unstaged, project-owned path to the catalog source record.
CHANGED = {"services/index/src/lib.rs", "services/index/src/directory/mod.rs",
           "services/index/src/directory/tests.rs", "services/index/test/growth-profile.mjs",
           "services/index/test/growth.mjs", "services/index/GROWTH.md", "services/index/README.md",
           "services/registry/test/rehearse.mjs", "test/rehearse.mjs"}


def source_changes(a, b):
    # Reject any additional edit, even an unreviewed test input or control.
    changed = {RECORDED / k for k in CHANGED}
    anchor = {Path(r["path"]) for r in a.files.values()}
    check(set(b.sources) == set(a.sources) | anchor, "exact V2 source list")
    check({p for p, r in a.sources.items() if b.sources[p] != r} == changed, "exact V2 edits")
    app = {p for p in b.sources if p.is_relative_to(INDEX)}
    external = {p for p in b.sources if p.is_relative_to(RECORDED)} - app
    for p in sorted(app | external):
        label = p.relative_to(RECORDED)
        check(".." not in label.parts and (label.parts[0] in ("services", "peers", "test") or
              str(label) == "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"), label)
        actual = BASE / label
        check(actual.resolve() == actual and file_record(actual) == {**b.sources[p], "path": str(actual)}, label)

    def pins(paths):
        return {str(p.relative_to(RECORDED)): b.sources[p]["sha256"] for p in sorted(paths)}
    return {"unchangedV1Inputs": len(a.sources) - len(changed), "unchangedCatalogFiles": len(app - changed),
            "predecessorArtifacts": len(anchor), "changed": pins(changed),
            "external": pins(external), "retained": pins(INDEX / k for k in RETAINED)}


def verify():
    a = image(V1, V1_MANIFEST, V1_WASM)
    b = image(V2, V2_MANIFEST, V2_WASM)
    unchanged_boundary(a, b)
    for artifact in (a, b):
        client(artifact.wire, (artifact.directory / "catalog.wire.ts").read_text())
    return {"baseline": a.summary(), "candidate": b.summary(), "compiler": a.compiler["identity"],
            "wire": wire_change(a.wire, b.wire), "pageLimits": old_pages(a, b),
            "capacity": {"baseline": capacity(a, 64), "candidate": capacity(b, 128)},
            "sourcePins": source_changes(a, b), "historicalV1": baseline_report(a),
            "logPins": receipts(a, b), "rejectedControls": controls(a, b)}


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise SystemExit("usage: python -I -B verify.py")
    print(json.dumps(verify(), indent=2))

"""Offline J21 V4-to-V5 registry archive and KEEP boundary checks.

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
REG = BASE / "services/registry"
V4 = BASE / "target/reg13-strict/final/build"
V5 = BASE / "target/reg14-strict/final/build"
V4_MANIFEST = "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"
V4_WASM = "c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4"
V5_MANIFEST = "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1"
V5_WASM = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
OUTPUTS = set("""wasm raw.wasm wire.json wire.ts memory.json inspect.json toolchain.txt
build.json metadata.json.gz source-before.json wasm-tool raw.policies.json policies.json
origin.json wire.runtime.mts wire.codec.mts wire.runtime.mjs wire.codec.mjs
source-archive.json.gz""".split())
TAGS = """BatchStart BatchSend BatchObserved BatchSkip BatchReply Treasury TreasuryReply
Provision Provisioned Govern Submit Finish Retired RecordUpgrade RecordLinkedUpgrade
Expanded RecordTrailUpgrade Exit ExitReply RecordSeriesUpgrade""".split()
DECLARATIONS = {"src/book/mod.rs", "src/book/rotation.rs", "src/observation.rs", "src/book/guarded12.trace"}
RETAINED = {"src/root/mod.rs", "src/history.rs", "src/runtime.rs", "src/book/upgrade.rs"} | {
    f"src/{area}/memory/{name}.rs" for area in ("root", "book") for name in ("mod", "v1", "v2", "v3")}


def check(condition, message):
    if not condition:
        raise ValueError(f"mismatch or missing evidence for {message}")


def digest(blob):
    return sha256(blob).hexdigest()


def file_record(path):
    check(not path.is_symlink() and path.is_file(), path)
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
    # so a nested 270 MB predecessor doesn't require loading it into memory.
    sources, keep = {}, {}
    archive = directory / "registry.source-archive.json.gz"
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
            save = p.is_relative_to(REG) and str(p.relative_to(REG)) in DECLARATIONS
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
                keep[str(p.relative_to(REG))] = payload.decode()
            sources[p] = record
        literal(b'],"format":"cdk-rsx-exact-source-v1","recorded_build_root":"//"}')
        check(not stream.read(1), "trailing archive data")
    check(set(keep) == DECLARATIONS, "registry Rust source declarations")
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
        return directory / ("registry." + suffix)

    def read(suffix):
        return json.loads(path(suffix + ".json").read_bytes())

    record = file_record(path("manifest.json"))
    check(record["sha256"] == pin, path("manifest.json"))
    manifest = read("manifest")
    check(manifest["format"] == "cdk-rsx-typed-root-artifacts-v1" and manifest["package"] == "registry"
          and manifest["implementation"] == "cdk-rsx" and manifest["sourceUnchangedDuringBuild"] is True
          and manifest["features"] == [] and manifest["wasmSha256"] == wasm, "manifest identity")
    files = {}
    for item in manifest["outputs"]:
        name = Path(item["path"]).name.removeprefix("registry.")
        check(name in OUTPUTS and name not in files and item == file_record(path(name)), name)
        files[name] = item
    check(set(files) == OUTPUTS and files["wasm"]["sha256"] == wasm, "output list")
    files["manifest.json"] = record
    checksums = "".join(f"{r['sha256']}  registry.{k}\n" for k, r in files.items()).encode()
    check(checksums == path("SHA256SUMS").read_bytes(), "checksum list")
    files["SHA256SUMS"] = file_record(path("SHA256SUMS"))

    build = read("build")
    compat = build["compatibility"]
    check(build == manifest["canonicalBuild"] and build["source_archive"] is True
          and build["source_unchanged_during_build"] is True and build["package"] == "registry"
          and build["manifest_path"] == str(REG / "Cargo.toml")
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
          and len(wire["methods"]) == len({row["name"] for row in wire["methods"]}) == 59
          and wire["constructor"]["request"]["items"] == [{"k": "unit"}], "Wire surface")
    sources, text = archive_sources(directory, manifest)
    for sdk in compat["sdk_packages"]:
        entry = sdk["archive"]
        check(sources.get(Path(entry["path"])) == entry, sdk["name"])
    return Image(directory, files, build, memory, compiler, sources, text, wire)


# The candidate archives the original registry plus two extra replay inputs.
CHANGED = {"src/lib.rs", "src/observation.rs", "src/rotation.rs", "src/book/mod.rs",
           "src/book/governance.rs", "src/book/rotation.rs", "src/book/tests.rs"}
NEW = {"src/book/guarded13.trace", "src/book/rotation14_tests.rs"}
CASES = {"fresh", "drift", "skipped"} | {
    p + case for p in ("", "local-") for case in ("direct", "single", "linked", "series", "chain")}
SCENARIOS = {"continuity14.mjs", "rotation14.mjs"} | {"rotation14-" + case + ".mjs" for case in CASES}
SHARED = {"peers/ledger/idl.mjs", "src/ledger.rs", "test/chunked.mjs",
          "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"}
TRACE = "3a2fa00d4cdb4fc0bfbe745fb07280b5a55be75cab0349e0728187c745b4fd49"


def unchanged_boundary(a, b):
    check(b.build["compatibility"]["upgrade_from"] == a.files["manifest.json"], "V4 predecessor")
    for record in a.files.values():
        check(b.sources.get(Path(record["path"])) == record, "V4 embedded " + Path(record["path"]).name)
    check(a.wire["constructor"] == b.wire["constructor"], "constructor")
    check(a.wire == b.wire, "Wire methods or DTOs")
    for k in sorted(OUTPUTS):
        if k.startswith("wire.") or k in ("raw.policies.json", "policies.json", "toolchain.txt", "wasm-tool"):
            check(a.files[k]["sha256"] == b.files[k]["sha256"], k)
    check(layout(a.memory) == layout(b.memory), "retained memory and runtime")
    check(a.compiler == b.compiler, "compiler")
    # Only the clock, destination, input count, Wasm digest and predecessor differ.
    def recipe(build):
        copy = deepcopy(build)
        for k in ("build_seconds", "generated_directories", "source_files", "raw_wasm_sha256"):
            del copy[k]
        del copy["compatibility"]["upgrade_from"]
        return copy
    check(recipe(a.build) == recipe(b.build), "build recipe")
    for k in RETAINED:
        check(a.sources[REG / k] == b.sources[REG / k], k)


def source_changes(a, b):
    # Predecessor archives are inputs only to the next build. Every other
    # historical source is required unchanged unless explicitly listed.
    retired = V4.parents[2] / "reg12-strict/final/build"
    previous = {p for p in a.sources if p.parent == retired}
    check(len(previous) == len(a.files), "V3 artifact count")
    shared = {BASE / s for s in SHARED}
    core = {p for p in a.sources if p.is_relative_to(REG)}
    reused = set(a.sources) - previous
    check(reused & set(b.sources) == reused and shared <= reused, "V4 source coverage")
    add = {REG / s for s in NEW} | {HERE.parent / "test" / s for s in SCENARIOS}
    updated = {REG / s for s in CHANGED}
    anchor = {Path(r["path"]) for r in a.files.values()}
    check(set(b.sources) == reused | add | anchor, "precise V5 input set")
    check({p for p in reused if a.sources[p] != b.sources[p]} == updated, "precise V5 edits")
    # Cross-check reviewed project files, never historical Cargo or sysroot paths.
    for p in sorted(core | shared | add):
        check(p.resolve() == p and file_record(p) == b.sources[p], p)
    def pins(paths):
        return {str(p.relative_to(BASE)): b.sources[p]["sha256"] for p in sorted(paths)}
    return {"unchangedV4Inputs": len(reused - updated), "priorArtifacts": len(anchor),
            "unchangedRegistryFiles": len(core - updated), "changed": pins(updated),
            "added": pins(add), "shared": pins(shared), "retained": pins(REG / k for k in RETAINED)}


def declarations(a, b):
    # This is deliberately tied to the checked-in declarations. Preserve the
    # complete prefix through tag 19, including derive and service attributes.
    def without_comments(text):
        return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("//"))

    def actions(text):
        pre, marker, body = without_comments(text).partition("pub(crate) enum Action {\n")
        check(marker and "\n}\n" in body, "Action declaration")
        return pre + marker, body.split("\n}\n", 1)[0]
    before, old = actions(a.text["src/book/mod.rs"])
    after, new = actions(b.text["src/book/mod.rs"])
    check(before == after, "registry service and payload declarations")
    names = re.findall(r"^    (\w+)(?:\(| \{)", old, flags=re.MULTILINE)
    check(names == TAGS, "original 20 discriminants")
    addition = """
    RecordChainUpgrade(
        Authority,
        rotation::RequestPin,
        rotation::Evidence,
        rotation::Link,
        [rotation::Hop; 3],
    ),"""
    check(new == old + addition, "append-only Action::RecordChainUpgrade")
    def structs(image):
        return without_comments(image.text["src/book/rotation.rs"]).split("pub(crate) type Trail =", 1)[0]
    check(structs(a) == structs(b), "RequestPin, Evidence, Link and Hop payloads")
    check(b.sources[REG / "src/book/guarded13.trace"]["sha256"] == TRACE, "V4 replay trace")
    check(b.text["src/book/guarded12.trace"] == a.text["src/book/guarded12.trace"], "V3 replay trace")
    trace = (REG / "src/book/guarded13.trace").read_bytes()
    prefix = a.text["src/book/guarded12.trace"].encode()
    records = trace.splitlines()
    check(digest(trace) == TRACE and trace.startswith(prefix) and len(prefix.splitlines()) == 40
          and len(records) == 42 and [row[:2] for row in records[-2:]] == [b"09", b"13"],
          "40-record V3 prefix plus V4 approval and series")
    return {"actionTags": dict(enumerate(TAGS + ["RecordChainUpgrade"])), "traceRecords": len(records),
            "normalizedPrefixSha256": digest((before + old).encode()),
            "rotationTypesSha256": digest(structs(a).encode()), "v4ReplayTraceSha256": TRACE}


def controls(a, b, pairs):
    # Mutate in-memory copies after the digest gates to test independent checks.
    labels = []
    def reject(expected, edit, verify=unchanged_boundary):
        altered = deepcopy(b)
        edit(altered)
        try:
            verify(a, altered)
        except ValueError as exc:
            check(str(exc) == f"mismatch or missing evidence for {expected}", exc)
            labels.append(expected)
            return
        raise AssertionError(f"accepted altered {expected}")
    reject("precise V5 input set", lambda c: c.sources.pop(HERE.parent / "test/continuity14.mjs"), source_changes)
    reject("precise V5 edits", lambda c: c.sources[REG / "Cargo.lock"].update(sha256="0" * 64), source_changes)
    reject("V4 predecessor", lambda c: c.build["compatibility"]["upgrade_from"].update(sha256="0" * 64))
    reject("V4 embedded registry.wasm", lambda c: c.sources.pop(V4 / "registry.wasm"))
    reject("constructor", lambda c: c.wire["constructor"].update(requestBytes=0))
    reject("Wire methods or DTOs", lambda c: c.wire["methods"][0].update(responseBytes=0))
    reject("policies.json", lambda c: c.files["policies.json"].update(sha256="0" * 64))
    reject("retained memory and runtime", lambda c: c.memory.update(control_base=0))
    reject("KEEP memory", lambda c: c.memory.update(heap_base=0))
    retained = "src/book/memory/v3.rs"
    reject(retained, lambda c: c.sources[REG / retained].update(sha256="0" * 64))
    reject("append-only Action::RecordChainUpgrade", lambda c: c.text.update({
        "src/book/mod.rs": c.text["src/book/mod.rs"].replace("[rotation::Hop; 2]", "[rotation::Hop; 4]")}), declarations)
    reject("RequestPin, Evidence, Link and Hop payloads", lambda c: c.text.update({
        "src/book/rotation.rs": c.text["src/book/rotation.rs"].replace("pub revision: u16", "pub revision: u32")}),
        declarations)
    def policy(x, y):
        return admissions(x, y, pairs)
    reject("exact pool admission pairs", lambda c: c.text.update({
        "src/observation.rs": c.text["src/observation.rs"].replace(
            "(CANDIDATE13, CANDIDATE14)", "(CANDIDATE12, CANDIDATE14)")}), policy)
    reject("linked pool anchors", lambda c: c.text.update({
        "src/book/rotation.rs": c.text["src/book/rotation.rs"].replace(
            "(UPGRADE1213, UPGRADE121314) => Some(CANDIDATE12)",
            "(UPGRADE1213, UPGRADE121314) => Some(CANDIDATE11)")}), policy)
    return labels

# These are the reviewed successor manifest pins, keyed by the installed
# predecessor, independent of the Rust constant names used for each digest.
SUCCESSORS = {
    "candidate13": ("upgrade1314", "7ea49e0c2b76cfed2071af6e40f0b7a09bb8a3026b20014fb143466a7ac2d78a"),
    "upgrade1213": ("upgrade121314", "9a076e10814adb1ae0c939adc4e0074d3583281b809d3f1cd6c54412a7e533db"),
    "upgrade111213": ("upgrade11121314", "49fc2728d1c4a60ed6099465ca7705466175df204d4e0c9057a99b91731993db"),
    "upgrade10111213": ("upgrade1011121314", "858e80c3e5f2034501c0bca4b9d3dd366b0608a3848d49cbb5e552da32210ba9"),
    "upgrade9111213": ("upgrade911121314", "912503f8a8f5fb741acee8f715f5ee3b7016093b1f5071bd114cb1fe29e63d32"),
}


def pool_pin(name, pin):
    directory = BASE / "target" / name
    path = directory / "rangeswap.manifest.json"
    rec = file_record(path)
    check(rec["sha256"] == pin, path)
    m = json.loads(path.read_bytes())
    check(file_record(directory / "rangeswap.wasm")["sha256"] == m["wasmSha256"], name)
    return rec, m


def pool_pairs():
    _, fresh = pool_pin("candidate14", "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a")
    pairs = {}
    for previous, (target, pin) in SUCCESSORS.items():
        _, current = pool_pin(target, pin)
        anchor = current["canonicalBuild"]["compatibility"]["upgrade_from"]
        file, prior = pool_pin(previous, anchor["sha256"])
        check(anchor == file, "pool predecessor " + previous)
        pairs[previous] = (prior["wasmSha256"], current["wasmSha256"])
    check(len({b for a, b in pairs.values()}) == 5 and
          pairs["candidate13"][1] == fresh["wasmSha256"], "direct successor and fresh C14 digest")
    return pairs


def observation(source):
    hashes = {}
    pattern = r"pub\(crate\) const (\w+): \[u8; 32\] = \[([^\]]+)\];"
    for name, value in re.findall(pattern, source):
        data = bytes(int(x.strip(), 16) for x in value.strip().rstrip(",").split(","))
        check(len(data) == 32 and name not in hashes, name)
        hashes[name] = data.hex()

    # Examine only the pinned matches! lists. Require the exact declaration
    # shape and refuse arbitrary logic or guards when checking a later build.
    def arms(fn, head):
        body = source.split(f"pub(crate) fn {fn}(", 1)[1].split("-> bool {", 1)[1].split("\n}", 1)[0]
        expr = "".join(body.split())
        start = "matches!(" + head + ","
        check(expr.startswith(start) and expr.endswith(")"), fn)
        return expr[len(start):-1].split("|")
    supported = {hashes[k] for k in arms("supports", "hash")}
    edges = set()
    for entry in arms("live_pair", "(from,to)"):
        match = re.fullmatch(r"\((\w+),(\w+)\)", entry)
        check(match is not None, "pool pair pattern")
        edge = tuple(hashes[k] for k in match.groups())
        check(edge not in edges, "unique pool pair")
        edges.add(edge)
    return hashes, supported, edges


def admissions(a, b, pairs):
    old, supported, edges = observation(a.text["src/observation.rs"])
    current, allowed, actual = observation(b.text["src/observation.rs"])
    check(old.items() <= current.items(), "historic pool hashes")
    check(allowed == supported | {target for _, target in pairs.values()}, "pool support hashes")
    check(actual == edges | set(pairs.values()), "exact pool admission pairs")
    def anchors(image, hashes):
        text = image.text["src/book/rotation.rs"].split("match (from, to) {", 1)[1]
        arms = text.split("}", 1)[0].strip()
        check(arms.endswith("_ => None,"), "anchor fallback")
        linked = set()
        for row in arms.splitlines()[:-1]:
            m = re.fullmatch(r"\((\w+), (\w+)\) => Some\((\w+)\),", row.strip())
            check(m is not None, "anchor declaration")
            linked.add(tuple(hashes[k] for k in m.groups()))
        return linked
    prior_links, links = anchors(a, old), anchors(b, current)
    new_links = {(u, v, t) for u, v in pairs.values() for t, w in edges if w == u}
    check(len(new_links) == 4 and links == prior_links | new_links, "linked pool anchors")
    return {"v4Edges": len(edges), "v5Edges": len(actual), "supportedImages": len(allowed),
            "v4LinkedAnchors": len(prior_links), "v5LinkedAnchors": len(links),
            "addedEdges": pairs}


def receipts(a, b):
    def expected(image):
        return {"manifest": image.files["manifest.json"]["path"],
                "wasm_sha256": image.files["wasm"]["sha256"],
                "compiler": {k: image.compiler[k] for k in ("scope", "raw", "identity")}}
    historical = a.directory.parent / "candidate.verify"
    check(file_record(historical)["sha256"] == "05d10baecbc524fd70fadbb09efe2db3518501332d7ad3a53c788638004a93cc"
          and json.loads(historical.read_bytes()) == expected(a), "historical V4 verification")
    logs = b.directory.parent
    check((logs / "prior.verify").read_bytes() == historical.read_bytes(), "V4 repeated verification")
    verify = json.loads((logs / "candidate.verify").read_bytes())
    preflight = json.loads((logs / "preflight.log").read_bytes())
    check(verify == expected(b) and preflight["status"] == "compiler-policy-match"
          and preflight["baseline"] == expected(a) and preflight["candidate"] == verify, "V5 CLI receipts")
    lines = (logs / "build.log").read_text().splitlines()
    check(lines[-2:] == [f"Prepared {b.directory}/registry.wasm", f"Wire     {b.directory}/registry.wire.json"],
          "V5 build log")
    files = [historical] + [logs / f for f in ("prior.verify", "candidate.verify", "preflight.log", "build.log")]
    return {str(p.relative_to(BASE)): file_record(p)["sha256"] for p in files}


def verify():
    a = image(V4, V4_MANIFEST, V4_WASM)
    b = image(V5, V5_MANIFEST, V5_WASM)
    unchanged_boundary(a, b)
    pairs = pool_pairs()
    return {"baseline": a.summary(), "candidate": b.summary(), "compiler": a.compiler["identity"],
            "wire": {"constructor": a.wire["constructor"]["request"],
                     "methods": len(a.wire["methods"]),
                     "queries": sum(m["mode"] == "query" for m in a.wire["methods"])},
            "sourcePins": source_changes(a, b), "journal": declarations(a, b),
            "poolAdmission": admissions(a, b, pairs), "logPins": receipts(a, b),
            "rejectedControls": controls(a, b, pairs)}


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise SystemExit("usage: python -I -B verify.py")
    print(json.dumps(verify(), indent=2))

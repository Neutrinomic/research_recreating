"""Compare an independently relocated build with C14 without executing archived code."""
import base64
import gzip
import json
import re
from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[2]
ORIGINAL = BASE / "target/candidate14"
APPROVED = BASE / "services/owner-activity/target/build-a663kpx2/candidate"
RECORDED = BASE / "target/src-candidate13"  # label only
SOURCE = HERE / "target/source"
NEW = HERE / "target/build"
OLD_MANIFEST = "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a"
OLD_WASM = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
NEW_MANIFEST = "bcba5509f4ca2f3e5a3d8b967a95995d538bb7d4d4f032fe4706f2b03c88c1d3"
NEW_WASM = "b0bbf0e85125b8985808e61dcbcbd5143ca93a248804a87f2fcaa72df75f10a2"
OUTPUTS = set("""wasm raw.wasm wire.json wire.ts memory.json inspect.json toolchain.txt
build.json metadata.json.gz source-before.json wasm-tool raw.policies.json policies.json
origin.json wire.runtime.mts wire.codec.mts wire.runtime.mjs wire.codec.mjs
source-archive.json.gz""".split())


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
    # so the decoder also works on memory-constrained systems.
    sources = {}
    archive = directory / "rangeswap.source-archive.json.gz"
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
            h = sha256()
            left = n
            while left:
                count = min(left, 3 * 131072)
                raw = base64.b64decode(stream.read(4 * ((count + 2) // 3)), validate=True)
                check(len(raw) == count, name)
                h.update(raw)
                left -= count
            check(h.hexdigest() == record["sha256"], name)
            literal(b'","path":' + packed(name[1:]) + b',"sha256":' + packed(h.hexdigest()) + b'}')
            sources[p] = record
        literal(b'],"format":"cdk-rsx-exact-source-v1","recorded_build_root":"//"}')
        check(not stream.read(1), "trailing archive data")
    return sources


@dataclass
class Image:
    directory: Path
    files: dict
    build: dict
    memory: dict
    compiler: dict
    sources: dict
    policies: list
    wire: dict

    def summary(self):
        names = ("manifest.json", "wasm", "raw.wasm", "source-archive.json.gz", "wire.json", "policies.json")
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


def image(directory, root, pin, wasm):
    def path(suffix):
        return directory / ("rangeswap." + suffix)

    def read(suffix):
        return json.loads(path(suffix + ".json").read_bytes())

    record = file_record(path("manifest.json"))
    check(record["sha256"] == pin, path("manifest.json"))
    manifest = read("manifest")
    check(manifest["format"] == "cdk-rsx-typed-root-artifacts-v1" and manifest["package"] == "rangeswap"
          and manifest["implementation"] == "cdk-rsx" and manifest["sourceUnchangedDuringBuild"] is True
          and manifest["features"] == [] and manifest["wasmSha256"] == wasm, "manifest identity")
    files = {}
    for item in manifest["outputs"]:
        name = Path(item["path"]).name.removeprefix("rangeswap.")
        check(name in OUTPUTS and name not in files and item == file_record(path(name)), name)
        files[name] = item
    check(set(files) == OUTPUTS and files["wasm"]["sha256"] == wasm, "output list")
    files["manifest.json"] = record
    checksums = "".join(f"{r['sha256']}  rangeswap.{k}\n" for k, r in files.items()).encode()
    check(checksums == path("SHA256SUMS").read_bytes(), "checksum list")
    files["SHA256SUMS"] = file_record(path("SHA256SUMS"))

    build = read("build")
    compat = build["compatibility"]
    check(build == manifest["canonicalBuild"] and build["source_archive"] is True
          and build["source_unchanged_during_build"] is True and build["package"] == "rangeswap"
          and build["manifest_path"] == str(root / "Cargo.toml")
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
          and len(wire["methods"]) == len({row["name"] for row in wire["methods"]}) == 106
          and wire["constructor"]["request"]["items"] == [{"k": "unit"}], "Wire surface")
    check("configure" not in {row["name"] for row in wire["methods"]} and
          "upgrade_from" not in compat and "upgrade_from" not in build, "unseeded fresh build")
    sources = archive_sources(directory, manifest)
    for sdk in compat["sdk_packages"]:
        entry = sdk["archive"]
        check(sources.get(Path(entry["path"])) == entry, sdk["name"])
    return Image(directory, files, build, memory, compiler, sources, policy["entries"], wire)


def source_class(build):
    # Translation of cdk-rsx-memory-abi 0.1.5 build.rs. The bare rustc
    # --print cfg values below are from this pinned wasm64 SIMD profile.
    sdk = {row["name"]: Path(row["root"]) for row in build["compatibility"]["sdk_packages"]}
    abi = sdk["cdk-rsx-memory-abi"]
    hash_script = sha256((abi / "build.rs").read_bytes()).hexdigest()
    if hash_script != "69a374a63f1f832af2d721a4ef3e84400a6c69f12b17fd6db28a312ec72c1635":
        raise ValueError("unexpected SDK compiler fingerprint recipe")
    h = sha256()
    def length(n):
        h.update(n.to_bytes(8, "little"))
    def word(b):
        if isinstance(b, str):
            b = b.encode()
        length(len(b))
        h.update(b)
    def feed(name, path):
        word(str(name))
        length(path.stat().st_size)
        with path.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
    word("cdk-rsx-compiler-source-class-v2")
    word(build["compatibility"]["context_inputs"]["compiler"])
    word("CDK_RSX_COMPAT_TOOLING")
    word(bytes.fromhex(build["compatibility"]["tooling"]["sha256"]))
    rustc = Path(build["compiler_path"])
    lib = rustc.parents[1] / "lib"
    feed("rustc", rustc)
    driver, = lib.glob("librustc_driver-*.so")
    feed("rustc-driver", driver)
    backends = sorted(lib.glob("libLLVM*"))
    length(len(backends))
    for backend in backends:
        feed(backend.name, backend)
    rustsrc = lib / "rustlib/src/rust/library"
    sources = sorted(p for p in rustsrc.rglob("*") if p.is_file())
    length(len(sources))
    for path in sources:
        feed(path.relative_to(rustsrc), path)

    cfg = {"TARGET": "wasm64-unknown-unknown", "CARGO_CFG_TARGET_ARCH": "wasm64",
           "CARGO_CFG_TARGET_POINTER_WIDTH": "64", "CARGO_CFG_TARGET_ENDIAN": "little",
           "CARGO_CFG_TARGET_FEATURE": "bulk-memory,multivalue,mutable-globals,nontrapping-fptoint,reference-types,sign-ext,simd128",
           "CARGO_CFG_TARGET_HAS_ATOMIC": "16,32,64,8,ptr", "CARGO_CFG_PANIC": "abort"}
    for k, value in cfg.items():
        word(k)
        word(value)
    word("CARGO_ENCODED_RUSTFLAGS")
    def finish(current, flags):
        nonlocal h
        h = current.copy()
        word("\x1f".join(flags))
        for name in ("Cargo.toml", "src/lib.rs", "src/catalog.rs", "src/rooted.rs", "src/tagged.rs", "build.rs"):
            feed(name, abi / name)
        for owner, source in (("cdk-rsx-compat", "src/lib.rs"), ("cdk-rsx-memory-abi-derive", "src/lib.rs"),
                              ("cdk-rsx-platform", "src/profile.rs")):
            word(owner)
            for name in ("Cargo.toml", source):
                feed(name, sdk[owner] / name)
        return h.hexdigest()
    prefix = h.copy()
    return lambda flags: finish(prefix, flags)


def source_diff(old, new):
    # The original workspace name is only a key in archived records.
    local = {}
    check(len(old.sources) == len(new.sources) == 1300, "source count")
    for path, ref in old.sources.items():
        if path.is_relative_to(RECORDED):
            rel = path.relative_to(RECORDED)
            relocated = SOURCE / rel
            for file in (APPROVED / rel, relocated):
                check(file.resolve() == file and file_record(file) == dict(ref, path=str(file)), rel)
            check(new.sources[relocated] == dict(ref, path=str(relocated)), rel)
            local[str(rel)] = ref["sha256"]
        else:
            check(new.sources.get(path) == ref, path)
    extras = {k: v for k, v in local.items() if k.startswith("target/")}
    check(len(local) == 584 and len(extras) == 2, "project inputs")
    return {"projectFiles": len(local), "externalFiles": len(old.sources) - len(local),
            "projectPathToSha256MapDigest": digest(packed(dict(sorted(local.items())))), "fixtures": extras}


def normalized(build, root):
    b = deepcopy(build)
    for k in ("build_seconds", "generated_directories", "manifest_path", "raw_wasm_sha256"):
        del b[k]
    b["raw_wasm"] = str(Path(b["raw_wasm"]).relative_to(root))
    for workflow in b["takt_workflows"]:
        workflow["document"] = str(Path(workflow["document"]).relative_to(root))
    b["rustflags"] = [flag.replace(str(root), "<project>") for flag in b["rustflags"]]
    return b


def uleb(data, start):
    value = 0
    for i in range(5):
        byte = data[start+i]
        value |= (byte & 127) << (7*i)
        if byte < 128:
            return value, start+i+1
    raise ValueError("unrecognized section length")


def sections(module):
    check(module[:8] == b"\0asm\1\0\0\0", "Wasm header")
    i = 8
    while i < len(module):
        kind = module[i]
        n, i = uleb(module, i+1)
        check(i+n <= len(module), "section length")
        if kind == 0:
            length, j = uleb(module, i)
            kind = "custom/" + module[j:j+length].decode()
        yield kind, module[i:i+n]
        i += n


def bodies(code):
    count, i = uleb(code, 0)
    for _ in range(count):
        n, i = uleb(code, i)
        yield code[i:i+n]
        i += n
    check(i == len(code), "function boundaries")


def module_diff(name):
    pair = [(p / ("rangeswap." + name)).read_bytes() for p in (ORIGINAL, NEW)]
    changed = []
    for (tag, a), (other, b) in zip(*(sections(m) for m in pair), strict=True):
        check(tag == other, "Wasm section order")
        if a != b:
            change = {"section": {6: "global", 10: "code", 11: "data"}.get(tag, tag),
                      "bytes": [len(a), len(b)]}
            if tag == 10:
                function_changes = [left != right for left, right in zip(bodies(a), bodies(b), strict=True)]
                change.update(bodies=len(function_changes), changedBodies=sum(function_changes))
            changed.append(change)
    generated = [[s.decode() for s in re.findall(
        rb'(?:/build|/srv/[a-zA-Z0-9_/-]+/intermediate)/wasm64-unknown-unknown/release/build/rangeswap/'
        rb'[a-f0-9]+/out/(?:payment|swap)\.rs', m)] for m in pair]
    check([len(row) for row in generated] == [2, 2] and
          [s.replace(str(HERE / "target/intermediate"), "/build") for s in generated[1]] == generated[0],
          "embedded Takt source paths")
    return {"bytes": list(map(len, pair)), "changedSections": changed,
            "embeddedPaths": generated, "pathBytesAdded": sum(map(len, generated[1]))-sum(map(len, generated[0]))}


def receipts(old, new):
    def identity(img):
        return {"manifest": str(img.directory / "rangeswap.manifest.json"),
                "wasm_sha256": img.files["wasm"]["sha256"],
                "compiler": {k: v for k, v in img.compiler.items() if k != "context"}}
    target = HERE / "target"
    log = (target / "verify.log").read_bytes()
    check(json.loads(log) == identity(new) and log == (target / "verify.again").read_bytes(),
          "fresh build verification receipts")
    receipt = json.loads((target / "preflight.log").read_bytes())
    check(receipt["baseline"] == identity(old) and receipt["candidate"] == identity(new) and
          receipt["status"] == "compiler-policy-mismatch", "expected preflight rejection")
    for img, side in ((old, "baseline"), (new, "candidate")):
        check(receipt["path_remaps"][side] == [flag for flag in img.build["rustflags"]
              if flag.startswith("--remap-path-prefix=")], side)
    return {"preflight": receipt["status"], "sha256": {name: file_record(target / name)["sha256"]
            for name in ("build.log", "verify.log", "verify.again", "preflight.log")}}


def verify():
    old = image(ORIGINAL, RECORDED, OLD_MANIFEST, OLD_WASM)
    new = image(NEW, SOURCE, NEW_MANIFEST, NEW_WASM)
    inputs = source_diff(old, new)
    same = sorted(k for k in OUTPUTS if old.files[k]["sha256"] == new.files[k]["sha256"])
    check(old.wire == new.wire and all(k in same for k in OUTPUTS if k.startswith("wire.")), "Wire")
    check(layout(old.memory) == layout(new.memory) and all(new.memory[k] - v == 160
          for k, v in layout_changes(old.memory).items()), "memory report")
    inspections = [json.loads((img.directory / "rangeswap.inspect.json").read_bytes()) for img in (old, new)]
    for inspection in inspections:
        del inspection["bytes"]
    check(inspections[0] == inspections[1], "operator counts and raw methods")
    check(normalized(old.build, RECORDED) == normalized(new.build, SOURCE), "build configuration")
    check(len(old.policies) == len(new.policies) == 26 and
          [p for p in old.policies if p != old.compiler] == [p for p in new.policies if p != new.compiler],
          "non-compiler policy records")
    changed = [[a, b] for a, b in zip(old.build["rustflags"], new.build["rustflags"], strict=True) if a != b]
    check(len(changed) == 2 and all(a.startswith("--remap-path-prefix=") for a, b in changed), "flags")
    # Same compiler files, SDK and target profile. Only each flag list varies.
    calculate = source_class(old.build)
    raw = [calculate(img.build["rustflags"]) for img in (old, new)]
    check(raw == [old.compiler["raw"], new.compiler["raw"]] and raw[0] != raw[1], "compiler fingerprints")
    return {"scope": "Offline relocation negative control only. No installation or wallet use.",
            "order": ["C14", "relocated"], "C14": old.summary(), "relocated": new.summary(),
            "equalOutputs": same, "sourcesCompared": inputs, "wireMethods": len(old.wire["methods"]),
            "policies": {"equalNonCompiler": 25, "sameContext": old.compiler["context"],
                         "compilerFingerprintsRecomputed": raw, "differentFlags": changed},
            "memoryInitialBytes": old.memory["initial_memory_bytes"],
            "operatorCounts": {k: inspections[0][k] for k in ("operators", "simd_operators")},
            "takt": {w["scope"]: w["code_hash"] for w in old.build["takt_workflows"]},
            "modules": {name: module_diff(name) for name in ("wasm", "raw.wasm")},
            "receipts": receipts(old, new)}


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2, sort_keys=True))

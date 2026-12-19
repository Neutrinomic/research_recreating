"""Verify the V1 to V2 registry rehearsals from pinned local evidence. No archive code is run."""
import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[3]
REGISTRY = ROOT / "services/registry"
WORK = ROOT / "target/registry-growth/integrated"
STAGED = WORK / "buildsrc/services/registry"
GATE = WORK / "gate1"
RELEASE = WORK / "qualified1"
OLD = ROOT / "target/reg11/qualified1/build"
NEW = RELEASE / "build"
LEGACY = WORK / "legacy"
CANDIDATE = WORK / "candidate"
HISTORY = "5d1ce625de6a5fc9f60951d5001041f18148b91888167db31041441070afb09b"
CHECKER = "9e326777c33562bbb116370b060efc773159d4770f059c057c86f1eba33ddc10"
PROOF = "416e37300a7fb6f8f95f29b3daa2387163387333567bcf68f17715d97f14ff51"
NATIVE = "85584c9de07f1ce973107c350cd096dffafb0a0e1aa1e99f42532ccc3df0d732"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
MANIFESTS = {
    OLD: "7a659d288a7f632dd7bdbaffa080078f7873ca0ff3e05944451fadabb286e116",
    NEW: "48af7361ba63e83739bfe50d72dfec53c4218c8273d8223ff685543be7d2febf",
    LEGACY: "6424ce8af2412203bf53b4f0ab30942974680c66f5755c928e0ecd2bb4677d39",
    CANDIDATE: "084a9f0e08cea186c37ec44efa406b3a0b9b20c4d5006c27e26155c8797e21dc",
}
REPORTS = {
    "keep1.json": "2a41e4b172e29cf178a8bd6c0817448a52d05c9670fc87f4e7a1caf6c80b6312",
    "qualified1/consent-keep.json": "9ae5004ce569ee48bc564ccccdde5aefc1be60db2cfaae0e5ff065d39e2e9add",
    "qualified1/consent.json": "9f9f98e12bd11e066f2df0ebb9e57bb5d3039b6676dfc666d222060ad923c63d",
    "qualified1/continuity.json": "40ddc2163860c01ae95a19d3abacabee22a8fe3c9eda7d0741dbb1a6e50db0a5",
    "qualified1/controller-race.json": "1a6abc7a4cb141c140650aa57566d1d6547cc10fc5f7e3a0ec6bac5862a822bc",
    "qualified1/controls.json": "6efed24ff2472a19a0a581ec33abe882f06e0402e5d3f84b6e60de42dd554730",
    "qualified1/fresh10.json": "95f50c18607bb2dcf50fa827cb94797d43f491e0bab5a32d39b78b89b5dbc6f2",
    "qualified1/growth.json": "d8d44db003426040335b06959bd7d9019ed693d57201b353a5d31e9dcb36a5e7",
    "qualified1/keep-v1.json": "1fe465800c8d57373d3f5752ca505760ac4d5c2b1b993a8b2200740dca91b775",
    "qualified1/keep.json": "af6bebead0fd5847ba31b77f14289ff45ca6d85a3a08a69f196e75302f47dc92",
    "qualified1/provision.json": "02041727b2660032de9448013546fc8a91230721fef5fc1f3fccb6e962f8c48b",
    "qualified1/rehearse.json": "0e8ac23b6bf15c10abad520ef15d4c7269d39a30a7973007001653690b4b5c12",
    "qualified1/rotation10-drift.json": "595a5960dc8ed509035376d02817517dfa6bf460bc72eb7f7cbfb065c6b54c3b",
    "qualified1/rotation10-local.json": "3103483835f27d51777bfd84c1cc985b0da49c3c6a64105cee10f081a5de81e3",
    "qualified1/rotation11-drift.json": "1fa386dff080395792424717ebbdd058b591f6174309daa8b59589e36eaaea57",
    "qualified1/rotation11-fresh.json": "2af39c75243a7f575a05135aa6fd92d4965d227f94b4b3c82c2f4b8cfcc7300a",
    "qualified1/rotation11-local-linked.json": "d94f12b9ffc05ef57b36ba93a1d8df9c2fea20ca2b1a02ed07750dfa7a1fcda7",
    "qualified1/rotation11-local-single.json": "38709d5547f9a06f7b69ec0110d604246b665c927fd8d9a2bd40fbdbc3d6fe4e",
    "qualified1/scale.json": "6018b4ff06c7bea2d9e84c7b3b6c2516328ec6149662e930a900b6fdf22904ac",
    "rollback1.json": "491b0d51d7f92fb0da78853b5680d5c54cf36e745c502bc1a49630cabc2e943b",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"Registry evidence mismatch for {label}")


def digest(payload):
    return hashlib.sha256(payload).hexdigest()


def read(path, pin):
    raw = path.read_bytes()
    require(digest(raw) == pin, path)
    return raw


def reference(folder):
    path = folder / "registry.manifest.json"
    return dict(bytes=path.stat().st_size, path=str(path), sha256=MANIFESTS[folder])


def inspect(folder):
    d = json.loads(read(folder / "registry.manifest.json", MANIFESTS[folder]))
    build = d["canonicalBuild"]
    require(d["sourceUnchangedDuringBuild"] and not build["features"] and not build["feature_options"], folder)
    require(not build["compatibility"]["aliases"]["entries"], "compatibility aliases")
    if folder in (NEW, CANDIDATE):
        expected = reference(OLD if folder == NEW else LEGACY)
        require(build["compatibility"]["upgrade_from"] == expected, "pinned predecessor")
    names = set()
    for entry in d["outputs"]:
        p = Path(entry["path"])
        require(p.parent == folder and p.name not in names, p)
        require(len(read(p, entry["sha256"])) == entry["bytes"], p)
        names.add(p.name)
    require(len(names) == 19, "build outputs")
    read(folder / "registry.wasm", d["wasmSha256"])
    with gzip.open(folder / "registry.source-archive.json.gz", "rb") as stream:
        archive = json.load(stream)
    require(archive["format"] == "cdk-rsx-exact-source-v1", "archive type")
    root = Path(archive["recorded_build_root"].rstrip("/") or "/")
    files = {Path(entry["path"]): entry for entry in d["sources"]}
    require(len(files) == len(d["sources"]) == len(archive["files"]), "input counts")
    actual = {}
    for entry in archive["files"]:
        path = root / entry["path"]
        recorded = files.pop(path)
        data = base64.b64decode(entry["contents_base64"], validate=True)
        require(len(data) == recorded["bytes"] == entry["bytes"], path)
        require(digest(data) == recorded["sha256"] == entry["sha256"], path)
        actual[path] = entry["sha256"]
    return d["wasmSha256"], actual


def schema(folder):
    d = json.loads((folder / "registry.wire.json").read_bytes())
    types = d.pop("types")

    def expand(v):
        if isinstance(v, list):
            return [expand(item) for item in v]
        if not isinstance(v, dict):
            return v
        if v.get("k") == "ref":
            require(set(v) == {"k", "name"}, v)
            return expand(types[v["name"]])
        return {key: expand(item) for key, item in v.items()}

    rows = d.pop("methods")
    methods = {row["name"]: expand(row) for row in rows}
    require(len(methods) == len(rows), "unique Wire methods")
    return expand(d), methods


def receipt(path, pin, images, inputs):
    key = path.stem
    incoming, outgoing = {
        "keep-v1": (OLD, NEW), "keep1": (LEGACY, CANDIDATE), "rollback1": (OLD, CANDIDATE),
        "keep": (NEW, NEW), "consent-keep": (NEW, NEW), "scale": (NEW, NEW)
    }.get(key, (None, NEW))
    name = "growth-keep" if key in {"keep-v1", "keep1", "rollback1"} else "growth-scale" if key == "scale" else key
    result = json.loads(read(path, pin))
    require(result["status"] == "PASS" and result["pocketIc"]["sha256"] == HOST, key)
    script = result["scenario"]
    rel = Path("test") / (name + ".mjs")
    require(script["path"] == str(STAGED / rel) and script["sha256"] == inputs[REGISTRY / rel], rel)
    if incoming is None:
        require(result["artifact"] == reference(NEW) and result["assertionsPassed"], key)
        require(result["installedWasmSha256"] == images[NEW], key)
        return
    step, = result["stages"]
    require(result["baseline"] == reference(incoming) and step["candidate"] == reference(outgoing), key)
    policy = step["preflight"]
    require(step["verified"] and policy["baseline"]["wasm_sha256"] == images[incoming], key)
    require(policy["candidate"]["wasm_sha256"] == images[outgoing], key)
    if key == "rollback1":
        require(policy["status"] == "compiler-policy-mismatch" and step["stableUnchanged"], key)
        require("root catalog rejected" in step["rejection"] and "Manual resume" in step["check"], key)
    else:
        require(policy["status"] == "compiler-policy-match" and "rejection" not in step, key)


def verify(current=True):
    history = REGISTRY / "tools/qualify11.py"
    read(history, HISTORY)
    previous = runpy.run_path(str(history))["verify"](False)
    checker = REGISTRY / "tools/recheck_archive.py"
    read(checker, CHECKER)
    plan = runpy.run_path(str(checker))["validate"](GATE, PROOF)
    require(plan["checks"] == 76 and plan["scenarios"] == 16, "complete RSX plan")
    require(b"42 passed; 0 failed; 0 ignored" in read(GATE / "native.log", NATIVE), "native tests")
    report = json.loads(read(GATE / "report.json", PROOF))
    for prefix, states, count in (("growth-", 97, 6), ("index-", 750, 3)):
        checks = {c["name"]: c for c in report["checks"] if c["name"].startswith(prefix)}
        model = checks.pop(prefix + "none")
        require(model["distinctStates"] == states and len(model["witnesses"]) == count, prefix)
        require(len(checks) == count and all(c["status"] == "fault-detected" for c in checks.values()), prefix)
    images, inputs = {}, {}
    for folder in MANIFESTS:
        images[folder], inputs[folder] = inspect(folder)
    require(images[OLD] == previous["successor_registry"] and images[CANDIDATE] == plan["wasm_sha256"], "lineage")
    for rel in ("src/book/memory/v1.rs", "src/root/memory/v1.rs"):
        require(inputs[OLD][REGISTRY / rel] == inputs[NEW][REGISTRY / rel], rel)
    for name, pin in report["inputs"].items():
        require(inputs[NEW][REGISTRY / name] == inputs[CANDIDATE][STAGED / name] == pin, name)
        if current:
            read(REGISTRY / name, pin)
    for rel in ("src/ledger.rs", "test/chunked.mjs", "peers/ledger/idl.mjs",
                "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"):
        pin = inputs[NEW][ROOT / rel]
        require(inputs[CANDIDATE][WORK / "buildsrc" / rel] == pin, rel)
        if current:
            read(ROOT / rel, pin)
    old_header, old = schema(OLD)
    new_header, new = schema(NEW)
    require(old_header == new_header and len(old) == 53, "original schema")
    require(all(new[name] == value for name, value in old.items()), "expanded Wire methods")
    require(new.keys() - old.keys() == {"growth_capacity", "growth_review"}, "additions")
    require(all(new[key]["mode"] == "query" for key in new.keys() - old.keys()), "queries")
    for name, pin in REPORTS.items():
        receipt(WORK / name, pin, images, inputs[NEW])
    keep = read(RELEASE / "keep-v1.log", "e16b73d5c52115cb6a68c3ba6b31447cc887cdae2cc6e5723f4d09364f436868")
    require(b"Growth histories 188n 201n and physical backing 253n" in keep, "migration balances")
    trace = read(RELEASE / "scale.log", "b5007a8d54018b994822b7828966253b51a69cdcb85c7764ae1aa7bc1804a327")
    full, end = [json.loads(row[15:]) for row in trace.splitlines() if row.startswith(b"REGISTRY_SCALE ")][-2:]
    require(full["wasm"] == end["wasm"] == images[NEW], "installed pressure image")
    require((full["step"], full["records"], full["codes"]["pages"]) == ("saturated", "33802", 512), "saturation")
    require((end["step"], end["records"], end["admissions"], end["exits"], end["paid"]) ==
            ("settled", "36880", 34819, 1024, "6152"), "settlement")
    return dict(plan=plan, historical_registry=images[OLD], successor_registry=images[NEW],
                archived_inputs=len(inputs[NEW]), source_matches_checked=current, pocket_ic=HOST,
                exact_image_runs=sum(name.startswith("qualified1/") for name in REPORTS),
                preserved_methods=len(old), saturation=full, settlement=end, implementation=report["implementation"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical", action="store_true", help="use archived proof inputs after source evolution")
    print(json.dumps(verify(not parser.parse_args().historical), indent=2, sort_keys=True))

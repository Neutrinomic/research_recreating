"""Read-only recheck of the registry releases, independent RSX plan and PocketIC reports."""
import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import runpy


ROOT = Path(__file__).resolve().parents[3]
TARGET = ROOT / "target"
GATE = TARGET / "reg10/gate1"
RELEASE = TARGET / "reg10/qualified1"
REGISTRY = ROOT / "services/registry"
CHECKER = "9e326777c33562bbb116370b060efc773159d4770f059c057c86f1eba33ddc10"
PROOF = "99d91b6a9aae1c9b4d12dbdd286c6e4e123e01593f5437069c6764cdd98466b5"
NATIVE = "6290314739cb79f9ff680b4bf69b60c68510e24117b79e60c53253a7cc92a73f"
OLD = "registry/guarded9-main/build/registry"
NEW = "reg10/qualified1/build/registry"
MANIFESTS = {
    "registry/guarded9-main/build/registry": "b8c5300b6083b7312f68e99fe0b1cca25978ad9a8eae751f47f6ea7c560b0b50",
    "reg10/qualified1/build/registry": "1241649fce1ff53695ae8d3b6e01942c2ace0d9d3a3e6a22265fb4e44d502a5f",
    "candidate8/rangeswap": "b8fe213c43e466f603d19b3b67a7f4d9b714ad8667ab67ba80a52f6fbde39e12",
    "upgrade89/rangeswap": "581b12e1924e6588dcba2803f5b08f3c541bc6b1314a762ad346a23b7e15d56d",
    "candidate9/rangeswap": "7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db",
    "upgrade910/rangeswap": "f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524",
    "candidate10/rangeswap": "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5"
}
REPORTS = {
    "administration": "08a0295c692c8afd7755a25561f65713856e3017bf8a21f589464b595aa7c1b7",
    "consent": "e44c559a7695000d5077e1db5659e38e5e5ac86b0cce78ad67df9cf45ce23159",
    "continuity": "1ebdd1525d5a5cd6348d723499872b66da88afd5dd78b1de3fa1e49276199df8",
    "creator-keep": "393cfe7bbdfaa7c4c4055683a82597927684a7168c9a0cc9ca24a5989ce10e90",
    "drift": "866e0c9b40aae5120b68bfccf85726a41068646549473d85eef4b241e56c3ee6",
    "dual": "182ad1b0447162859706510ee0d8a0366059e0af3c403bcadc4d14cc6b84ee0f",
    "fresh-rotation": "e226ec149757dad7cec41cf576392751007f5ca8d8dbcd981d764f719bb656e8",
    "fresh": "4fec67f816d26d290580d8b8d7d6a3e1a079ddbc536d2dbaf91a869ee4188e7b",
    "installed": "b4a77cc4af5ad0dead7aa031bab8eae04a058d0f6caecda5d2eea6df54378dd0",
    "old9": "6f4e616652385bcf85ee10a5ba72ddc746e187ada86c05d3b891e10505f4cc6d",
    "prior": "464e5dd6396368fc177c1a739a64f7fade91ee0218b1b40b0ee494aa3dad9b0c",
    "provision": "03ecdeca127c36793d28f74b844074da324072148bc586dd9c9e258bfea9bd1d",
    "race": "a871b10c76a6fa02b870580f51c3c15e3f95cd89c641659d9faf4697ae5059fb",
    "registry": "df5d55a8b87879a9e1b2dd8639a61711849454069e6e14f3e6e96d24879565ae",
    "release89-drift": "44f721cbf572d06e257863ee52b6466d078915f02284337304c3f093c5431dc9",
    "release89": "73bd3f14c31c5f4910e07c2fac6fb48f9ff7e3f85776f6c3d60fdcd7218c071f",
    "retention": "4cf4cdc9c77b54e85d5737f000cf38795ada1a2c9d90d4a86e1468cc76d232ad"
}


def require(condition, label):
    if not condition:
        raise ValueError(f"Registry verification failed for {label}")


def digest(payload):
    return hashlib.sha256(payload).hexdigest()


def read(path, pin):
    content = path.read_bytes()
    require(digest(content) == pin, path)
    return content


def component(entry, path, pin):
    require(entry == {"path": str(path), "sha256": pin, "bytes": path.stat().st_size}, path)


def inspect_build(key):
    path = TARGET / (key + ".manifest.json")
    record = json.loads(read(path, MANIFESTS[key]))
    outputs = {}
    for entry in record["outputs"]:
        name = Path(entry["path"])
        require(name.parent == path.parent and name not in outputs, name)
        component(entry, name, entry["sha256"])
        read(name, entry["sha256"])
        outputs[name] = entry["sha256"]
    require(outputs[TARGET / (key + ".wasm")] == record["wasmSha256"], key)
    return record


def archive_inputs(record):
    with gzip.open(RELEASE / "build/registry.source-archive.json.gz", "rb") as stream:
        archive = json.load(stream)
    require(archive["format"] == "cdk-rsx-exact-source-v1", "archive type")
    root = Path(archive["recorded_build_root"].rstrip("/") or "/")
    files = {Path(item["path"]): item for item in record["sources"]}
    require(len(files) == len(record["sources"]) == len(archive["files"]), "source counts")
    actual = {}
    for entry in archive["files"]:
        path = root / entry["path"]
        data = base64.b64decode(entry["contents_base64"], validate=True)
        require(path in files and path not in actual, path)
        require(len(data) == files[path]["bytes"] == entry["bytes"], path)
        require(digest(data) == files[path]["sha256"] == entry["sha256"], path)
        actual[path] = entry["sha256"]
    return actual


def check_run(key, builds, inputs):
    evidence = json.loads(read(RELEASE / (key + ".json"), REPORTS[key]))
    require(evidence["status"] == "PASS", key)
    script = evidence["scenario"]
    path = Path(script["path"])
    if key == "prior":
        require(path == TARGET / "reg10/floor-keep.mjs", path)
    else:
        require(path.parent == TARGET / "reg10/stage/services/registry/test", path)
        require(inputs[REGISTRY / "test" / path.name] == script["sha256"], path)
    read(path, script["sha256"])
    new = TARGET / (NEW + ".manifest.json")
    if key in {"dual", "registry", "creator-keep", "prior", "retention"}:
        origin = NEW if key == "retention" else OLD
        component(evidence["baseline"], TARGET / (origin + ".manifest.json"), MANIFESTS[origin])
        step, = evidence["stages"]
        component(step["candidate"], new, MANIFESTS[NEW])
        gate = step["preflight"]
        require(step["verified"] and gate["status"] == "compiler-policy-match", key)
        for version, label in ((origin, "baseline"), (NEW, "candidate")):
            require(gate[label]["wasm_sha256"] == builds[version]["wasmSha256"], key)
    else:
        component(evidence["artifact"], new, MANIFESTS[NEW])
        require(evidence["assertionsPassed"] and evidence["installedWasmSha256"] == builds[NEW]["wasmSha256"], key)
    return evidence["pocketIc"]["sha256"]


def verify(current=True):
    checker = REGISTRY / "tools/recheck_archive.py"
    read(checker, CHECKER)
    plan = runpy.run_path(str(checker))["validate"](GATE, PROOF)
    require(plan["checks"] == 54 and plan["scenarios"] == 11, "full RSX plan")
    require(b"35 passed; 0 failed; 0 ignored" in read(GATE / "native.log", NATIVE), "native tests")
    report = json.loads(read(GATE / "report.json", PROOF))
    checks = {row["name"]: row for row in report["checks"]}
    model = checks["digest"]
    faults = [row for name, row in checks.items() if name.startswith("digest-")]
    require(model["distinctStates"] == 892 and len(model["witnesses"]) == 14, "rotation model")
    require(len(faults) == 6 and all(row["status"] == "fault-detected" for row in faults), "rotation controls")
    builds = {key: inspect_build(key) for key in MANIFESTS}
    inputs = archive_inputs(builds[NEW])
    for name, pin in report["inputs"].items():
        require(inputs[REGISTRY / name] == pin, name)
        if current:
            read(REGISTRY / name, pin)
    if current:
        for name in ("src/ledger.rs", "test/chunked.mjs", "peers/ledger/idl.mjs",
                     "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"):
            read(ROOT / name, inputs[ROOT / name])
    for origin, target in ((OLD, NEW), ("candidate9/rangeswap", "upgrade910/rangeswap")):
        previous = builds[target]["canonicalBuild"]["compatibility"]["upgrade_from"]
        component(previous, TARGET / (origin + ".manifest.json"), MANIFESTS[origin])
    for extension in ("wire.json", "memory.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs"):
        require((TARGET / (OLD + "." + extension)).read_bytes() ==
                (TARGET / (NEW + "." + extension)).read_bytes(), extension)
    pocket, = {check_run(key, builds, inputs) for key in REPORTS}
    return dict(plan=plan, historical_registry=builds[OLD]["wasmSha256"], successor_registry=builds[NEW]["wasmSha256"],
                registry_archived_inputs=len(inputs), source_matches_checked=current, pocket_ic=pocket,
                exact_image_runs=len(REPORTS), populated_registry_transitions=4, implementation=report["implementation"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical", action="store_true", help="use archived proof inputs after source evolution")
    print(json.dumps(verify(not parser.parse_args().historical), indent=2, sort_keys=True))

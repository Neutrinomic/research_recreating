"""Read-only recheck of the registry releases, independent RSX plan and PocketIC reports."""
import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import runpy


ROOT = next(p for p in Path(__file__).resolve().parents if (p / "target/reg11/qualified1").is_dir())
TARGET = ROOT / "target"
GATE = TARGET / "reg11/gate1"
RELEASE = TARGET / "reg11/qualified1"
REGISTRY = ROOT / "services/registry"
CHECKER = "9e326777c33562bbb116370b060efc773159d4770f059c057c86f1eba33ddc10"
PREVIOUS = "0ffa066d9090987f0fb13f7430fe843e68c7cd76e99da54e3550c6514bdd4cb8"
PROOF = "2af043fcc81c24c308b84ed79d709b14a226f1e3f001035d265fd130a4eac2c7"
NATIVE = "f7d83fb3821df00c45ab9927b90b3f4f28fca4457ea066dcbdccf791b3f332db"
NEGATIVE = "6b01663166a3b971a775e6b7bd0571718cb040c58643cf2f6e9864a71c511f3a"
CANONICAL = "836acb4bba37a7e23ccbd01f5044d09f74dec772fdb7c08ce0232295a5ac3a01"
OLD = "reg10/qualified1/build/registry"
NEW = "reg11/qualified1/build/registry"
MANIFESTS = {
    "reg10/qualified1/build/registry": "1241649fce1ff53695ae8d3b6e01942c2ace0d9d3a3e6a22265fb4e44d502a5f",
    "reg11/qualified1/build/registry": "7a659d288a7f632dd7bdbaffa080078f7873ca0ff3e05944451fadabb286e116",
    "candidate8/rangeswap": "b8fe213c43e466f603d19b3b67a7f4d9b714ad8667ab67ba80a52f6fbde39e12",
    "upgrade89/rangeswap": "581b12e1924e6588dcba2803f5b08f3c541bc6b1314a762ad346a23b7e15d56d",
    "candidate9/rangeswap": "7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db",
    "upgrade910/rangeswap": "f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524",
    "candidate10/rangeswap": "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5",
    "candidate11/rangeswap": "d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64",
    "upgrade1011/rangeswap": "c57eccba9cc3e47c253fe6c226351631ce361c3d92a1ddc8ff5a429c263df447",
    "upgrade911/rangeswap": "c9ee2c836275b6f95aed9ce965a04e23f1d11f2fb978e862b7a2c496e1278fb3"
}
REPORTS = {
    "administration": "49a4a1665791fd76c4cb005ebacc21a262d6e83e6c20dc0bbbc80db7d440e184",
    "consent": "b295c7bcf9eb4f9afcb2979da7b41c87a9bc996a64f52244f4a7f86c25caaade",
    "continuity": "73739397dcbe7b56d26a9bd70d5fe8e5f663301115dd74d8ed5b9447dc5d75a9",
    "creator-keep": "a1330037e936ee54d750fb753b91c181c51c4dbfbab391818f10fbe310ce5561",
    "direct": "d7e0aafb044b73af7d1b08dfccc923fd63b6768aeb5e7ccb23ab0dc9ac73d8d6",
    "drift": "8f7f9802216aafe054e1f5659a91d74fdc73cc6581be53f1933b48299d71a443",
    "drift10": "3f8cdb11c6b4d64ee9b9b1255996c9dd3c20be708a020c6ab453c4b6397b5af6",
    "fresh-rotation": "b3dce12f4a9f40b85cc1e8f24fc5e878bb967a8ba19662cdd3aa9389c5efec44",
    "fresh": "c160033c851b7109daea685a65f612f8fe875e2edae72de586b5e35dfe2f81a9",
    "fresh10": "2c91f55ae8f02e2dfc2218b7c98a5f02fe7a43f10f70c2766f66abdcd5599b02",
    "installed": "817364c31212e5f4f0874b147a12b974b19ae2db11f4781b56e583350191c5ad",
    "linked-local": "d716b3238e8b863ce822087f9392e4297109ef50896845277e49879179ebba82",
    "linked": "e3511d7c8ab9d31398194a8da76cd48f5ec7f88589c7f9941089321227753e8f",
    "local": "f835c99b5bcae4177e3828c0fff1aa48f59b92db3214e6f797709537185db7fb",
    "old8": "848c70a249144539f01977f094db0427cf056923c33ac6f17bc751580de6da30",
    "old9": "6376d699cc2f6ad8fb970eab90898875afeed88aebb32824b2fa2d618840a387",
    "provision": "e63538981c8025a3515fd1705533d52880dce75c4e47f809d89e24217c9cb19d",
    "race": "24a8f8e0047a4c105691981702561ee8ce24a0f9877449679a25e9dd7e431b4c",
    "release89-drift": "93fa24cf7df7d3ffc1b95994fa90fe8b43c7b975eefae3450e733a3780aca373",
    "release89": "7df3a5e08d1f163fbec282435a513763ffb00dce9eeae163555dd6151314e5a9",
    "retention": "83e61953baba998ef46cf4d2cbc066642dad0734b4b58757a7681baf6ac1c846",
    "single": "5cbe40e390ead87201bc4be3c05c35aa22b7b4ed7f5432793f009c2a8cb46848"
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
    require(path.parent == TARGET / "reg11/stage/services/registry/test", path)
    require(inputs[REGISTRY / "test" / path.name] == script["sha256"], path)
    read(path, script["sha256"])
    new = TARGET / (NEW + ".manifest.json")
    if key in {"single", "direct", "linked", "creator-keep", "retention"}:
        origin = OLD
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
    baseline = REGISTRY / "tools/qualify10.py"
    read(baseline, PREVIOUS)
    previous = runpy.run_path(str(baseline))["verify"](False)
    plan = runpy.run_path(str(checker))["validate"](GATE, PROOF)
    require(plan["checks"] == 64 and plan["scenarios"] == 15, "full RSX plan")
    require(b"37 passed; 0 failed; 0 ignored" in read(GATE / "native.log", NATIVE), "native tests")
    report = json.loads(read(GATE / "report.json", PROOF))
    checks = {row["name"]: row for row in report["checks"]}
    model = checks["digest"]
    faults = [row for name, row in checks.items() if name.startswith("digest-")]
    require(model["distinctStates"] == 2090 and len(model["witnesses"]) == 22, "rotation model")
    require(len(faults) == 12 and all(row["status"] == "fault-detected" for row in faults), "rotation controls")
    builds = {key: inspect_build(key) for key in MANIFESTS}
    require(previous["successor_registry"] == builds[OLD]["wasmSha256"], "previous release")
    inputs = archive_inputs(builds[NEW])
    for name, pin in report["inputs"].items():
        require(inputs[REGISTRY / name] == pin, name)
        if current:
            read(REGISTRY / name, pin)
    if current:
        for name in ("src/ledger.rs", "test/chunked.mjs", "peers/ledger/idl.mjs",
                     "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"):
            read(ROOT / name, inputs[ROOT / name])
    for origin, target in ((OLD, NEW), ("candidate9/rangeswap", "upgrade910/rangeswap"),
                           ("candidate10/rangeswap", "upgrade1011/rangeswap"),
                           ("upgrade910/rangeswap", "upgrade911/rangeswap")):
        previous = builds[target]["canonicalBuild"]["compatibility"]["upgrade_from"]
        component(previous, TARGET / (origin + ".manifest.json"), MANIFESTS[origin])
    for extension in ("wire.json", "memory.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs"):
        require((TARGET / (OLD + "." + extension)).read_bytes() ==
                (TARGET / (NEW + "." + extension)).read_bytes(), extension)
    pocket, = {check_run(key, builds, inputs) for key in REPORTS}
    repeat = json.loads(read(TARGET / "reg11/current-linked.json", CANONICAL))
    require(repeat["status"] == "PASS" and repeat["pocketIc"]["sha256"] == pocket, "canonical repeat")
    scenario = REGISTRY / "test/rotation11-linked.mjs"
    require(repeat["scenario"]["path"] == str(scenario) and
            repeat["scenario"]["sha256"] == inputs[scenario], "canonical scenario")
    prior = json.loads(read(RELEASE / "linked.json", REPORTS["linked"]))
    require(repeat["baseline"] == prior["baseline"] and repeat["stages"] == prior["stages"], "same pair")
    negative = read(TARGET / "reg11/old-negative.log", NEGATIVE)
    require(b"4 !== 0" in negative and b"test/rotation11.mjs:188:" in negative, "guarded10 refusal")
    for key, origin, successor in (("single", "candidate10", "upgrade1011"),
                                   ("direct", "upgrade910", "upgrade911"),
                                   ("linked", "upgrade910", "upgrade911"),
                                   ("fresh", "candidate11", "candidate11")):
        trace = (RELEASE / (key + ".log")).read_text()
        expect = " ".join((key, builds[origin + "/rangeswap"]["wasmSha256"],
                           builds[successor + "/rangeswap"]["wasmSha256"], "1 2" if key == "fresh" else "64 65"))
        require(expect in trace, key)
    return dict(plan=plan, historical_registry=builds[OLD]["wasmSha256"], successor_registry=builds[NEW]["wasmSha256"],
                registry_archived_inputs=len(inputs), source_matches_checked=current, pocket_ic=pocket,
                canonical_repeat=CANONICAL, exact_image_runs=len(REPORTS), populated_registry_transitions=5, implementation=report["implementation"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical", action="store_true", help="use archived proof inputs after source evolution")
    print(json.dumps(verify(not parser.parse_args().historical), indent=2, sort_keys=True))

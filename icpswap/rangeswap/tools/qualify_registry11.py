"""Check the exact V1 to strict V2 registry upgrade. Only local reads."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy

APP = Path(__file__).resolve().parents[1]
REG = APP / "services/registry"
OUT = APP / "target/reg11-strict/release"
GATE = OUT / "gate2"
BUILD = OUT / "build"
TOOLS = REG / "tools"
BASE = "fe3a3c58505b10e14d545f26b6157840f431f78e9b689a4015ff457dcce7abb8"
PROOF = "f28fffdfbe8967ceeefb93aec44f2aa0c7c9492d05e97f7be590016e73d4390f"
MANIFEST = "32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739"
WASM = "17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a"


def require(condition, label):
    if not condition:
        raise ValueError(f"unverified {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def check(live=True):
    source = TOOLS / "qualify_growth.py"
    require(digest(source) == BASE, source)
    previous = runpy.run_path(str(source))
    old, growth = previous["OLD"], previous["NEW"]
    check_archive = TOOLS / "recheck_archive.py"
    require(digest(check_archive) == previous["CHECKER"], check_archive)
    plan = runpy.run_path(str(check_archive))["validate"](GATE, PROOF)
    require((plan["checks"], plan["scenarios"]) == (79, 16), "complete strict plan")
    native = GATE / "native.log"
    require(digest(native) == "1f956cb93c79bd7ac348ef43024b95df1d17ad0f09032b3d731fcf9140b5711f"
            and "46 passed; 0 failed; 0 ignored" in native.read_text(), "native")
    gate = json.loads((GATE / "report.json").read_bytes())
    checks = {c["name"]: c for c in gate["checks"]}
    links = checks["issuance-links"]
    require(links["distinctStates"] == 288 and len(links["witnesses"]) == 6, "link coverage")
    for name in ("issuance-missing", "issuance-duplicate"):
        require(checks[name]["status"] == "fault-detected", name)
    # Use the same archive reader with this additional, explicit trust anchor.
    previous["MANIFESTS"][BUILD] = MANIFEST
    images, inputs = {}, {}
    for folder in (old, growth, BUILD):
        images[folder], inputs[folder] = previous["inspect"](folder)
    require(images[BUILD] == WASM, "strict registry")
    manifest = json.loads((BUILD / "registry.manifest.json").read_bytes())
    ref = previous["reference"]
    require(manifest["canonicalBuild"]["compatibility"]["upgrade_from"] == ref(old), "predecessor")
    schema = previous["schema"]
    require(schema(growth) == schema(BUILD) and len(schema(BUILD)[1]) == 55, "V2 interface")
    for key in ("src/book/memory/v1.rs", "src/root/memory/v1.rs"):
        require(inputs[old][REG / key] == inputs[BUILD][REG / key], key)
    for key, pin in gate["inputs"].items():
        require(inputs[BUILD][REG / key] == pin and (not live or digest(REG / key) == pin), key)
    for rel in ("src/ledger.rs", "test/chunked.mjs", "peers/ledger/idl.mjs",
                "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"):
        require(APP / rel in inputs[BUILD] and (not live or digest(APP / rel) == inputs[BUILD][APP / rel]), rel)
    lengths = {Path(s["path"]): s["bytes"] for s in manifest["sources"]}
    reports = {}
    for item in previous["REPORTS"]:
        if not item.startswith("qualified1/"):
            continue
        path = OUT / Path(item).name
        name = path.stem
        test = {"keep-v1": "growth-keep", "scale": "growth-scale"}.get(name, name)
        script = REG / "test" / (test + ".mjs")
        row = json.loads(path.read_bytes())
        require(row["status"] == "PASS" and row["pocketIc"]["sha256"] == previous["HOST"], name)
        require(row["scenario"] == dict(path=str(script), bytes=lengths[script],
                sha256=inputs[BUILD][script]) and (not live or digest(script) == inputs[BUILD][script]), name)
        if name in ("keep", "consent-keep", "keep-v1", "scale"):
            baseline = old if name == "keep-v1" else BUILD
            stage, = row["stages"]
            pre = stage["preflight"]
            require(row["baseline"] == ref(baseline) and stage["candidate"] == ref(BUILD), name)
            require(stage["verified"] and "rejection" not in stage, name)
            require(pre["status"] == "compiler-policy-match" and pre["candidate"]["wasm_sha256"] == WASM
                    and pre["baseline"]["wasm_sha256"] == images[baseline], name)
        else:
            require(row["artifact"] == ref(BUILD) and row["assertionsPassed"] is True
                    and row["installedWasmSha256"] == WASM, name)
        reports[name] = digest(path)
    require(len(reports) == 18, "exact runs")
    require("Growth histories 188n 201n and physical backing 253n" in (OUT / "keep-v1.log").read_text(),
            "upgraded wallet balances")
    trace = (OUT / "scale.log").read_text()
    full, end = [json.loads(row[15:]) for row in trace.splitlines() if row.startswith("REGISTRY_SCALE ")][-2:]
    require(full["wasm"] == end["wasm"] == WASM, "scale image")
    require((full["step"], full["records"], full["codes"]["pages"]) == ("saturated", "33802", 512), "saturation")
    require((end["step"], end["records"], end["admissions"], end["exits"], end["paid"]) ==
            ("settled", "36880", 34819, 1024, "6152"), "settlement")
    return dict(plan=plan, predecessor=images[old], manifest=MANIFEST, strict_registry=WASM,
                archived_inputs=len(inputs[BUILD]), common_inputs=len(gate["inputs"]), implementation=gate["implementation"],
                installed=reports, saturation=full, settlement=end, scale_log=digest(OUT / "scale.log"),
                keep_log=digest(OUT / "keep-v1.log"), pocket_ic=previous["HOST"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical", action="store_true", help="use sealed V2 sources after registry evolution")
    print(json.dumps(check(not parser.parse_args().historical), indent=2, sort_keys=True))

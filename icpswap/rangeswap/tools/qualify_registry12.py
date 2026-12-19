"""Check the archived strict V2 to V3 transition and local PocketIC evidence."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy

APP = next(root for root in Path(__file__).resolve().parents
           if (root / "tools/qualify_registry11.py").is_file())
REG = APP / "services/registry"
TARGET = APP / "target"
WORK = TARGET / "exit12-reg"
STAGE = WORK / "dev2/services/registry"
GATE = WORK / "gate6"
OUT = TARGET / "reg12-strict/final"
BUILD = OUT / "build"
OTHER = WORK / "v3b"
PRIOR = "6e4ed34232b811b4b295284b57a52903e835ee44e359b42b6114ffcf8770784e"
HISTORY = "a2e0d119426515c9e10d6a1687bb05469e3a6d9be201082724d1542ea3daff31"
MANIFEST = "d289598c75a2256960970f8fcfee65602f24e4dcca771abd41ab85ec1b4d3669"
WASM = "617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb"
WRONG_POLICY = "69308c93ea5b061122809570e7c28a23a7f675ad18def63ee2b032dfc3a2ee24"
PROOF = "3a9c9d2062fd52b5526cf433115bce5ebb0b9c77b01588b6700bd0a87a091f47"
NATIVE = "d0c7611bc9e408e46a6a834eee27d91a57ff882f86ff16466472751d7787c17e"
# Aggregate over sorted filenames and individual digests of 32 receipts and their logs.
RECEIPTS = "c37bda6708bbd779349513647516e6d7d23c3740236722bd5953b9f33be446b6"
ROUTES = {"direct": ("candidate11", "upgrade1112"),
          "single": ("upgrade1011", "upgrade101112"),
          "linked": ("upgrade911", "upgrade91112")}
POOL = {
    'candidate9': '7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db',
    'upgrade910': 'f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524',
    'candidate10': '2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5',
    'candidate11': 'd4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64',
    'upgrade1011': 'c57eccba9cc3e47c253fe6c226351631ce361c3d92a1ddc8ff5a429c263df447',
    'upgrade911': 'c9ee2c836275b6f95aed9ce965a04e23f1d11f2fb978e862b7a2c496e1278fb3',
    'candidate12': '52c1d136ba6a5a4c7e3883d69587dbc6aee8e97c4b114728d4e8dfe356b4b7f6',
    'upgrade1112': '20c2740beae29de1a7264c28b2ac2f2fa1770929bc3dbf5767f52b5fef5de745',
    'upgrade101112': 'b02282dceb114e8dbcb9ae495b6a25c22d3dfd4db03ecd3d2e52d380980f086e',
    'upgrade91112': '396059d8f8c0df3e2baf777174a4ee908f8e6282e5f094df6a5900c64865ed28',
}


def require(condition, label):
    if not condition:
        raise ValueError(f"unverified {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def trusted(path, pin):
    require(digest(path) == pin, path)
    return runpy.run_path(str(path))


def component(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def pool_images():
    manifests, paths = {}, {}
    for key, pin in POOL.items():
        path = TARGET / key / "rangeswap.manifest.json"
        require(digest(path) == pin, key)
        doc = json.loads(path.read_bytes())
        for item in doc["outputs"]:
            part = Path(item["path"])
            require(part.parent == path.parent and item == component(part), part)
        require(doc["wasmSha256"] == digest(path.parent / "rangeswap.wasm"), key)
        paths[key], manifests[key] = component(path), doc
    for old, new in [*ROUTES.values(), ("candidate9", "upgrade910"),
                     ("upgrade910", "upgrade911"), ("candidate10", "upgrade1011")]:
        require(manifests[new]["canonicalBuild"]["compatibility"]["upgrade_from"] == paths[old], new)
    require(not manifests["candidate12"]["canonicalBuild"]["compatibility"].get("upgrade_from"), "fresh")
    return {key: obj["wasmSha256"] for key, obj in manifests.items()}


def model_checks(old):
    reader = trusted(REG / "tools/recheck_archive.py", old["CHECKER"])
    plan = reader["validate"](GATE, PROOF)
    require((plan["checks"], plan["scenarios"]) == (105, 24), "complete plan")
    log = GATE / "native.log"
    require(digest(log) == NATIVE and "50 passed; 0 failed; 0 ignored" in log.read_text(), "native")
    gate = json.loads((GATE / "report.json").read_bytes())
    models = {c["name"]: c for c in gate["checks"] if c["kind"] == "model"}
    controls = [c for c in gate["checks"] if c["kind"] == "control"]
    require(len(models) == 16 and all(c["status"] == "bounded" for c in models.values()), "models")
    require(len(controls) == 63 and all(c["status"] == "fault-detected" for c in controls), "controls")
    for key, count, witnesses, prefix, faults in [
            ("exit-none", 279, 5, "exit-", 10), ("digest", 4910, 29, "digest-", 19)]:
        row = models[key]
        require((row["distinctStates"], len(row["witnesses"])) == (count, witnesses), key)
        require(sum(c["name"].startswith(prefix) for c in controls) == faults, prefix)
    return plan, gate


def verify_runs(gate, old, strict, images, inputs, lengths, pools):
    ref = old["reference"]
    selected = {Path(c["command"][c["command"].index("--scenario") + 1]).stem
                for c in gate["checks"] if c["kind"] == "installed"}
    extras = {"keep-v2": "exit-keep", "scale": "exit-scale", "quota": "exit-quota",
              "rollback": "growth-keep", "rollback-v2": "exit-keep"}
    upgrades = {"keep-v2": strict, "scale": strict, "rollback": old["OLD"], "rollback-v2": strict,
                "keep": BUILD, "consent-keep": BUILD, "exit-keep": BUILD,
                **{"rotation12-" + k: strict for k in ROUTES}}
    names = sorted(selected | extras.keys() | upgrades.keys())
    require(len(selected) == 24 and len(names) == 32, "installed scenario inventory")
    pins = {f"{name}.{ext}": digest(OUT / f"{name}.{ext}") for name in names for ext in ("json", "log")}
    require(sha256(json.dumps(pins, sort_keys=True).encode()).hexdigest() == RECEIPTS, "reports and logs")
    for name in names:
        path = OUT / (name + ".json")
        row = json.loads(path.read_bytes())
        rel = Path("test") / (extras.get(name, name) + ".mjs")
        require(row["status"] == "PASS" and row["pocketIc"]["sha256"] == old["HOST"], name)
        require(row["scenario"] == dict(path=str(STAGE / rel), bytes=lengths[REG / rel],
                                        sha256=inputs[REG / rel]), rel)
        if name not in upgrades:
            require(row["artifact"] == ref(BUILD) and row["assertionsPassed"] is True
                    and row["installedWasmSha256"] == WASM, name)
            continue
        baseline = upgrades[name]
        dest = OTHER if name == "rollback-v2" else BUILD
        stage, = row["stages"]
        pre = stage["preflight"]
        require(row["baseline"] == ref(baseline) and stage["candidate"] == ref(dest), name)
        require(stage["verified"] and pre["baseline"]["wasm_sha256"] == images[baseline]
                and pre["candidate"]["wasm_sha256"] == images[dest], name)
        policy = "compiler-policy-mismatch" if dest == OTHER else "compiler-policy-match"
        require(pre["status"] == policy, name)
        if name.startswith("rollback"):
            require(stage["stableUnchanged"] and "root catalog rejected" in stage["rejection"], name)
            require("resum" in stage["check"], name)
        else:
            require("rejection" not in stage, name)
    for route, (src, dest) in ROUTES.items():
        text = " ".join((route, pools[src], pools[dest], "1 2" if route == "direct" else "64 65"))
        for prefix in ("rotation12-", "rotation12-local-"):
            require(text in (OUT / f"{prefix}{route}.log").read_text(), route)
    require("Early evidence beat a delayed callback" in (OUT / "exit-race.log").read_text(), "race")
    return pins


def traces(log, prefix):
    return [json.loads(row[len(prefix):]) for row in (OUT / log).read_text().splitlines()
            if row.startswith(prefix)]


def pressure(history):
    full, end = traces("scale.log", "REGISTRY_SCALE ")[-2:]
    migration, = traces("scale.log", "REGISTRY_MIGRATION ")
    require((full["step"], full["records"], full["wasm"]) ==
            ("saturated", "33802", history["strict_registry"]), "V2 saturation")
    require((end["step"], end["records"], end["admissions"], end["exits"], end["paid"], end["wasm"]) ==
            ("settled", "36880", 34819, 1024, "6152", WASM), "V3 settlement")
    for key in ("codes", "list"):
        require(full[key] == history["saturation"][key], key)
    for key in ("finalHistory", "finalWallets"):
        require(end[key] == history["settlement"][key], key)
    require(migration == dict(baseline=history["strict_registry"], candidate=WASM,
                              methods=55, rights=1024, finalBlock="2054",
                              oldClientObservedPending=True, finalBalance="0"), "retained withdrawals")
    samples = traces("quota.log", "EXIT_QUOTA ")
    require([a["sharedUsed"] for a in samples] ==
            [0, 1, *range(500, 5501, 500), 5600, 5600], "shared checkpoints")
    for item in samples:
        extra = 16 + item["sharedUsed"] + int(item["step"] == "exhausted")
        require(item["wasm"] == WASM and item["admissions"] == 19 and
                item["revision"] == 19 + extra and int(item["records"]) == 38 + 2 * extra,
                "shared attempt accounting")
    require(samples[-1]["step"] == "exhausted" and samples[-1]["records"] == "11272", "last reserved exit")
    return dict(saturation=full, settlement=end, migration=migration, quota=samples[-1])


def check(live=True):
    predecessor = trusted(APP / "tools/qualify_registry11.py", PRIOR)
    history = predecessor["check"](live=False)
    frozen = APP / "evidence/registry11.json"
    require(digest(frozen) == HISTORY and json.loads(frozen.read_bytes()) == history, "strict V2 evidence")
    old = trusted(REG / "tools/qualify_growth.py", predecessor["BASE"])
    plan, gate = model_checks(old)
    strict = predecessor["BUILD"]
    old["MANIFESTS"].update({strict: predecessor["MANIFEST"], BUILD: MANIFEST, OTHER: WRONG_POLICY})
    images, inputs = {}, {}
    for folder in (old["OLD"], strict, BUILD, OTHER):
        images[folder], inputs[folder] = old["inspect"](folder)
    require(images[BUILD] == WASM and images[strict] == history["strict_registry"], "registry images")
    manifest = json.loads((BUILD / "registry.manifest.json").read_bytes())
    require(manifest["canonicalBuild"]["compatibility"]["upgrade_from"] == old["reference"](strict),
            "strict predecessor")
    lengths = {Path(s["path"]): s["bytes"] for s in manifest["sources"]}
    for layer in ("book", "root"):
        for version in (1, 2):
            key = REG / f"src/{layer}/memory/v{version}.rs"
            require(inputs[strict][key] == inputs[BUILD][key], key)
    source = inputs[BUILD]
    for key, pin in gate["inputs"].items():
        require(source[REG / key] == pin, key)
    auxiliary = ("src/ledger.rs", "test/chunked.mjs", "peers/ledger/idl.mjs",
                 "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")
    proof_inputs = {Path(s["path"]): s["sha256"] for s in
                    json.loads((GATE / "build/registry.manifest.json").read_bytes())["sources"]}
    for key in auxiliary:
        require(proof_inputs[WORK / "dev2" / key] == source[APP / key], key)
        if live:
            require(digest(APP / key) == source[APP / key], key)
    if live:
        for path, pin in source.items():
            if REG in path.parents:
                require(digest(path) == pin, path)
    header, before = old["schema"](strict)
    current, after = old["schema"](BUILD)
    require(header == current and len(before) == 55 and
            all(after[name] == spec for name, spec in before.items()), "unchanged Wire")
    additions = {name: after[name]["mode"] for name in after.keys() - before.keys()}
    require(additions == dict(exit_receipt="query", exit_status="query",
                              reconcile_exit="update", withdraw_exit="update"), "additive methods")
    pools = pool_images()
    pins = verify_runs(gate, old, strict, images, source, lengths, pools)
    return dict(plan=plan, predecessor=images[strict], predecessor_evidence=HISTORY,
                manifest=MANIFEST, registry=WASM, pool_images=pools,
                archived_inputs=len(source), common_inputs=len(gate["inputs"]),
                native=NATIVE, implementation=gate["implementation"], preserved_methods=len(before),
                additions=additions, pocket_ic=old["HOST"], receipts=RECEIPTS,
                successful_installs=30, rejected_upgrades=2, evidence=pins, **pressure(history))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical", action="store_true", help="use sealed inputs after further evolution")
    print(json.dumps(check(not parser.parse_args().historical), indent=2, sort_keys=True))

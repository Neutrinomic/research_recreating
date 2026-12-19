"""Read-only checks for the exact local V3 registry upgrade and build 13 pool routes."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy

APP = next(p for p in Path(__file__).resolve().parents
           if (p / "tools/qualify_registry12.py").is_file())
REG = APP / "services/registry"
TARGET = APP / "target"
WORK = TARGET / "reg13-rotation"
STAGE = WORK / "final/services/registry"
GATE = WORK / "gate1"
OUT = TARGET / "reg13-strict/final"
BUILD = OUT / "build"
PRIOR = "0efd1d19200603dbbb995d0441af6db0703007f704403f4d8dad05cc567ef0f4"
HISTORY = "898fa940ebbfdd814e55f5c81334eb723dfe3e22c82f1560c29c76270df20351"
MANIFEST = "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"
WASM = "c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4"
PROOF = "82514290d0e012d71821e9505eed7ef423c73aa987bc2ec1a96189b1122dcee1"
NATIVE = "64431cb78d7d1321df2562c6bfffad15ad3220778ca637c16bea4c3d7da58f5c"
REPLAY = "bc2dd4553890f3aa567093c4757f28eb3be8e2328b92b9babfac4149077b7c2e"
LINKS = "bb100dd3552cd52c7c27ec495ec9ba42a405e84a908ff31874ee80b38a8a2c5b"
SOLVER_LOG = "824dbf4abe1cd7183844a1a8173b983ddcd5eb7a13428492faf694d6e758e44b"
# Digest over sorted names and individual hashes of preflight, scenario receipts and logs.
RECEIPTS = "7fbc0cef5b77b369482495fd2f18f42d3797cb122e98a51b8fff0d425728e472"
ROUTES = {
    "direct": ("candidate12", "upgrade1213"),
    "single": ("upgrade1112", "upgrade111213"),
    "linked": ("upgrade101112", "upgrade10111213"),
    "series": ("upgrade91112", "upgrade9111213"),
}
POOLS = {
    "candidate13": "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
    "upgrade1213": "a8d4d1fbd8d87b6651f22ff0086de629a9120dea3251b4d6365b4a37fada3764",
    "upgrade111213": "6babb68f3bdff969139389f04e31618297455a286063cc93585e7ff1dc5a32c7",
    "upgrade10111213": "262895931be653b1aae2ef4841be1b40fde93b90fb709127930ce8eae8855f74",
    "upgrade9111213": "644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0",
}


def require(condition, label):
    if not condition:
        raise ValueError(f"Unverified registry evidence for {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def component(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def pool_methods(folder):
    # Type reference numbers can change when a method is added. Compare
    # actual expanded requests, replies, encoding, modes and decoder limits.
    schema = read(folder / "rangeswap.wire.json")
    types = schema.pop("types")

    def expand(v):
        if isinstance(v, list):
            return [expand(item) for item in v]
        if isinstance(v, dict):
            if v.get("k") == "ref":
                require(set(v) == {"k", "name"}, v)
                return expand(types[v["name"]])
            return {k: expand(item) for k, item in v.items()}
        return v

    rows = schema.pop("methods")
    methods = {row["name"]: expand(row) for row in rows}
    require(len(methods) == len(rows), "distinct pool methods")
    return expand(schema), methods


def pool_images(previous):
    images = dict(previous)
    origins = {new: old for old, new in ROUTES.values()}
    require(set(POOLS) == origins.keys() | {"candidate13"}, "release inventory")
    for name, pin in POOLS.items():
        folder = TARGET / name
        path = folder / "rangeswap.manifest.json"
        require(digest(path) == pin, name)
        manifest = read(path)
        outputs = {Path(item["path"]): item for item in manifest["outputs"]}
        require(len(outputs) == len(manifest["outputs"]) == 19, name)
        for part, detail in outputs.items():
            require(part.parent == folder and detail == component(part), part)
        require(manifest["sourceUnchangedDuringBuild"] and
                manifest["wasmSha256"] == digest(folder / "rangeswap.wasm"), name)
        versions = manifest["canonicalBuild"]["compatibility"]
        origin = origins.get(name)
        expected = component(TARGET / origin / "rangeswap.manifest.json") if origin else None
        require(versions.get("upgrade_from") == expected and not versions["aliases"]["entries"], name)
        images[name] = manifest["wasmSha256"]
    require(len(images) == len(set(images.values())) == 15, "unique pool images")
    header, before = pool_methods(TARGET / "candidate12")
    current, after = pool_methods(TARGET / "candidate13")
    for old, new in ROUTES.values():
        require(pool_methods(TARGET / old) == (header, before), old)
        require(pool_methods(TARGET / new) == (current, after), new)
    require(header == current and len(before) == 98 and
            all(after[k] == v for k, v in before.items()), "original pool methods")
    added = {k: after[k]["mode"] for k in after.keys() - before.keys()}
    require(added == dict(get_swap_record_state="query", transaction_checkpoint="query",
                          get_pending_sync_data="query", transaction_archive="query",
                          read_transactions="update", prepare_transaction_index="update",
                          delete_synced_data="update"), "new pool methods")
    return images, added


def proof(reader, history, host):
    plan = reader["validate"](GATE, PROOF)
    report = read(GATE / "report.json")
    native = GATE / "native.log"
    require(digest(native) == NATIVE and
            re.search(r"^test result: ok\. 52 passed; 0 failed; 0 ignored;", native.read_text(), re.M),
            "native tests")
    for test in ("guarded12_keeps_three_upgrades_and_terminal_owner_receipts",
                 "guarded12_admits_the_fourth_upgrade_only_on_the_original_approved_chain"):
        require(f"test book::tests::{test} ... ok" in native.read_text(), test)
    require(report["inputs"]["src/book/guarded12.trace"] == REPLAY, "replay fixture")
    # This is supplemental evidence, outside the RSX plan count.
    log = WORK / "rotation-smt.log"
    verdicts = log.read_text().splitlines()
    require(report["inputs"]["proof/RotationLinks.smt2"] == LINKS and digest(log) == SOLVER_LOG
            and verdicts == ["unsat", "unsat", "sat", "unsat", "sat"], "rotation links")
    checks = {row["name"]: row for row in report["checks"]}
    require(len(checks) == len(report["checks"]) == 120 and plan["scenarios"] == 30,
            "complete plan")
    require(not report["designOnly"] and not report["skipped"], "implementation plan")
    previous = read(history["GATE"] / "report.json")
    for old in previous["checks"]:
        new = checks[old["name"]]
        require(new["kind"] == old["kind"] and new["status"] == old["status"] and
                set(old["claims"]) <= set(new["claims"]), old["name"])
        if old["kind"] == "model":
            require(new["operator"] == old["operator"] and
                    set(old["witnesses"]) <= set(new["witnesses"]), old["operator"])
    models = [row for row in checks.values() if row["kind"] == "model"]
    controls = [row for row in checks.values() if row["kind"] == "control"]
    require(all(row["status"] == "bounded" for row in models), "bounded models")
    require(all(row["status"] == "fault-detected" for row in controls), "fault controls")
    rotation = checks["digest"]
    faults = [row for row in controls if row["name"].startswith("digest-")]
    counts = dict(states=rotation["distinctStates"], witnesses=len(rotation["witnesses"]),
                  controls=len(faults))
    require(counts == dict(states=10884, witnesses=40, controls=28), "rotation model")
    require(rotation["operator"] == "GuardedDigest" and rotation["target"] == "ic"
            and rotation["standards"] == ["icrc"], "rotation model target")
    installed = [row for row in checks.values() if row["kind"] == "installed"]
    for row in installed:
        require(row["status"] == "PASS", row["name"])
        receipt = read(Path(row["report"]))
        cmd = row["command"]
        name = cmd[cmd.index("--scenario") + 1]
        require(receipt["pocketIc"]["sha256"] == host and
                receipt["scenario"]["sha256"] == report["inputs"][name] and
                receipt["scenario"]["path"] == str(STAGE / name), row["name"])
    return plan, report, counts, dict(model=LINKS, log=SOLVER_LOG, results=verdicts)


def registry(reader, baseline, inputs, live):
    reader["MANIFESTS"][BUILD] = MANIFEST
    image, source = reader["inspect"](BUILD)
    require(image == WASM, "exact registry")
    manifest = read(BUILD / "registry.manifest.json")
    reference = component(baseline / "registry.manifest.json")
    require(manifest["canonicalBuild"]["compatibility"]["upgrade_from"] == reference, "V3 predecessor")
    require(len(reader["schema"](BUILD)[1]) == 59, "registry Wire")
    old = {Path(row["path"]): row["sha256"]
           for row in read(baseline / "registry.manifest.json")["sources"]}
    for suffix in ("wire.json", "memory.json", "wire.ts", "wire.runtime.mjs",
                   "wire.codec.mjs", "wire.runtime.mts", "wire.codec.mts"):
        name = "registry." + suffix
        require(digest(baseline / name) == digest(BUILD / name), name)
    for layer in ("book", "root"):
        for n in (1, 2, 3):
            path = REG / f"src/{layer}/memory/v{n}.rs"
            require(source[path] == old[path], path)
    for name in ("src/history.rs", "Cargo.toml", "Cargo.lock", "src/book/guarded9.trace",
                 "src/book/guarded10.trace", "src/book/guarded11.trace"):
        require(source[REG / name] == old[REG / name], name)
    for name, pin in inputs.items():
        require(source[REG / name] == pin, name)
    staged = {Path(row["path"]): row["sha256"]
              for row in read(GATE / "build/registry.manifest.json")["sources"]}
    for name in ("src/ledger.rs", "test/chunked.mjs", "peers/ledger/idl.mjs",
                 "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"):
        require(staged[STAGE.parents[1] / name] == source[APP / name], name)
        if live:
            require(digest(APP / name) == source[APP / name], name)
    if live:
        for path, pin in source.items():
            if REG in path.parents:
                require(digest(path) == pin, path)
    return {Path(row["path"]): row for row in manifest["sources"]}


def scenarios(history, pools, baseline, sources):
    names = {n + route for n in ("rotation13-", "rotation13-local-") for route in ROUTES}
    names.update({"rotation13-fresh", "rotation13-drift", "exit-keep", "exit-race"})
    pins = {f"{key}.{kind}": digest(OUT / f"{key}.{kind}") for key in names for kind in ("log", "json")}
    pins["preflight.log"] = digest(OUT / "preflight.log")
    require(sha256(json.dumps(pins, sort_keys=True).encode()).hexdigest() == RECEIPTS, "reports and logs")
    pre = read(OUT / "preflight.log")
    require(pre["status"] == "compiler-policy-match", "registry preflight")
    for label, folder, wasm in (("baseline", baseline, history["registry"]), ("candidate", BUILD, WASM)):
        expected = str(folder / "registry.manifest.json")
        require(pre[label]["manifest"] == expected and pre[label]["wasm_sha256"] == wasm, label)
    keep = {"rotation13-" + key for key in ROUTES}
    keep.add("exit-keep")
    for key in sorted(names):
        receipt = read(OUT / (key + ".json"))
        relative = Path("test") / (key + ".mjs")
        expected = dict(sources[REG / relative], path=str(STAGE / relative))
        require(receipt["scenario"] == expected and receipt["status"] == "PASS", key)
        require(receipt["pocketIc"]["sha256"] == history["pocket_ic"], key)
        if key in keep:
            step, = receipt["stages"]
            require(receipt["baseline"] == component(baseline / "registry.manifest.json") and
                    step["candidate"] == component(BUILD / "registry.manifest.json"), key)
            require(step["verified"] is True and "rejection" not in step and
                    step["preflight"] == pre, key)
        else:
            require(receipt["artifact"] == component(BUILD / "registry.manifest.json") and
                    receipt["assertionsPassed"] is True and receipt["installedWasmSha256"] == WASM, key)
        text = (OUT / (key + ".log")).read_text().splitlines()
        if key == "exit-race":
            require(any("Early evidence beat a delayed callback." in line for line in text), key)
            continue
        if key == "exit-keep":
            require("retained both pending transfers" in receipt["stages"][0]["check"], key)
            continue
        route = key.removeprefix("rotation13-").removeprefix("local-")
        if route == "drift":
            prefix = "Refused restored controllers before the fourth KEEP."
            expected = " ".join((prefix, *(pools[item] for item in ROUTES["series"])))
        else:
            prefix = "Private transaction export survived registry activation and retirement."
            left, right = ("candidate13", "candidate13") if route == "fresh" else ROUTES[route]
            rows = "66 68" if route in ("linked", "series") else "3 5"
            expected = " ".join((prefix, route, pools[left], pools[right], rows))
        require([line for line in text if line.startswith(prefix)] == [expected], key)
    return pins, len(keep), len(names) - len(keep)


def check(live=True):
    # Only execute known verifier sources. Never run scripts from the saved builds.
    path = APP / "tools/qualify_registry12.py"
    require(digest(path) == PRIOR, "prior verifier")
    previous = runpy.run_path(str(path))
    history = previous["check"](live=False)
    frozen = APP / "evidence/registry12.json"
    require(digest(frozen) == HISTORY and read(frozen) == history, "prior receipt")
    predecessor = previous["trusted"](APP / "tools/qualify_registry11.py", previous["PRIOR"])
    old = previous["trusted"](REG / "tools/qualify_growth.py", predecessor["BASE"])
    archive = previous["trusted"](REG / "tools/recheck_archive.py", old["CHECKER"])
    plan, gate, counts, links = proof(archive, previous, history["pocket_ic"])
    sources = registry(old, previous["BUILD"], gate["inputs"], live)
    pools, additions = pool_images(history["pool_images"])
    receipts, keeps, installs = scenarios(history, pools, previous["BUILD"], sources)
    return dict(plan=plan, predecessor=history["registry"], predecessor_evidence=HISTORY,
                registry=WASM, manifest=MANIFEST, preserved_methods=59, pool_images=pools,
                pool_additions=additions, archived_inputs=len(sources), common_inputs=len(gate["inputs"]),
                native=NATIVE, replay=REPLAY, implementation=gate["implementation"],
                rotation=counts, supplemental_smt=links,
                pocket_ic=history["pocket_ic"], receipts=RECEIPTS, successful_keeps=keeps,
                successful_fresh=installs, evidence=receipts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--historical", action="store_true", help="use archived inputs after source evolution")
    print(json.dumps(check(not parser.parse_args().historical), sort_keys=True, indent=2))

"""Recheck immutable local pool images, bounded models and PocketIC reports.

No network use, simulator invocation or code execution from archived contents.
Compare the emitted result byte-for-byte to the checked-in evidence.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy

APP = Path(__file__).resolve().parents[1]
OUT = APP / "target"
PREVIOUS = APP / "tools/verify_renewals.py"
RELEASES = {
    "candidate13": (
        "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711",
        "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1", None),
    "upgrade1213": (
        "f54b247e3f65cc3bc397fde618210c7deca53dd3026a3373a2fe6cdd970cfc8b",
        "a8d4d1fbd8d87b6651f22ff0086de629a9120dea3251b4d6365b4a37fada3764", "candidate12"),
    "upgrade111213": (
        "4a1779503cf03930857eee7c171128f6e5e49939ab38a7a0a1c342fb1f02c365",
        "6babb68f3bdff969139389f04e31618297455a286063cc93585e7ff1dc5a32c7", "upgrade1112"),
    "upgrade9111213": (
        "cf9114e39707ad1cce04fc8f1f45169adb13d2a8e9085e6bc02309fbab036414",
        "644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0", "upgrade91112"),
    "upgrade10111213": (
        "7894728e3c8208e535dec74aad1c47c222a78cb550297ce1b199c86aaf6c4393",
        "262895931be653b1aae2ef4841be1b40fde93b90fb709127930ce8eae8855f74", "upgrade101112"),
}
PROOFS = {
    "plan13-integrated": ("466e4dca80717a9a02eeec97f11010943edf60d63ab1da8473d8cf981dfe0a54", 48, 0),
    "qualified13": ("1af56e247ff1d24f42d2fee3e8dfca5876026d5bd389743b1dd844d489771a58", 7, 2),
    "qualified-exit13": ("0a0dd9c9383c8098fccd2097d8c2c554ea116ada274229afb6971b951cd0bedf", 13, 5),
}
# Report path, hash, design folder, reachable states, witnesses, fault controls.
MODELS = {
    "echo": ("target/echo13-d1/report.json",
             "364945196e72afd4310615b1c0c670a4df787821f936543fd43848acd6ce9db4",
             "transaction_ack", 54, 6, 15),
    "delivery": ("target/transactions13-d1/report.json",
                 "fefdd1127877c879bcb3201c814bcdf191dfc0abe5c70ce93d38eb1ede119fb7",
                 "transactions", 11880, 7, 13),
    "detail": ("target/projection13-design2/report.json",
               "2c551a4f8b55a5a979ed6ac86e31945493619abf7088ac0e23892dfff350f59c",
               "transactions_projection", 2180, 9, 11),
    "completion": ("verification/transaction_limits/target/design2/report.json",
                   "ee1a3e907cf52c899f21b51cf6a7575908325a0a711fd91ac2b62b3c4a0a6640",
                   "transaction_limits", 891, 6, 11),
}


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def require(condition, label):
    if not condition:
        raise ValueError(f"mismatch in {label}")


def load(path):
    return json.loads(path.read_bytes())


def verify_images():
    require(digest(PREVIOUS) == "987aae660c5f816a14a2d523778d83db61430cbabc4075a7587055c0b92df748", PREVIOUS)
    renewals = runpy.run_path(str(PREVIOUS))
    prior, _, _, pins, hashes, _ = renewals["verify_images"]()
    # Read the same checked archive format as the C12 verifier.
    _, reader = runpy.run_path(str(renewals["PREVIOUS"]))["trusted_code"]()
    old_init, old_methods = prior["methods"]("candidate12")
    images, program, interface, closure = {}, None, None, None
    for name, (wasm, pin, prev) in RELEASES.items():
        path = OUT / name / "rangeswap.manifest.json"
        require(digest(path) == pin, path)
        hashes[name] = reader["WASM"][name] = wasm
        pins[name] = pin
        manifest = load(path)
        policy = manifest["canonicalBuild"]["compatibility"]
        require(not policy["aliases"]["entries"], name)
        if prev:
            require(policy["upgrade_from"]["sha256"] == pins[prev], name)
        else:
            require(not policy.get("upgrade_from"), name)
        images[name], files = reader["archive"](name)
        snapshot = OUT / ("src-" + name)
        require({str(p.relative_to(snapshot)) for p in (snapshot / "src").rglob("*.rs")} ==
                {n for n in files if n.startswith("src/") and n.endswith(".rs")}, "source closure")
        base = Path(manifest["canonicalBuild"]["manifest_path"]).parent
        scoped = {str(Path(s["path"]).relative_to(base)): s["sha256"]
                  for s in manifest["sources"] if Path(s["path"]).is_relative_to(base)}
        for peer in ("target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
                     "target/trusted_cycles.wasm"):
            require(scoped[peer] == digest(APP / peer), peer)
        require(len(scoped) == 583 and all(digest(snapshot / f) == h for f, h in scoped.items()), name)
        wire = prior["methods"](name)
        if program is not None:
            require(files == program and wire == interface and scoped == closure, name)
        program, interface, closure = files, wire, scoped
    init, methods = interface
    require(init == old_init and len(old_methods) == 98 and all(methods[n] == v for n, v in old_methods.items()),
            "retained Wire contracts")
    added = sorted(methods.keys() - old_methods.keys())
    require(added == ["delete_synced_data", "get_pending_sync_data", "get_swap_record_state",
                      "prepare_transaction_index", "read_transactions", "transaction_archive",
                      "transaction_checkpoint"], added)
    return prior, images, program, pins, hashes, dict(retained=len(old_methods), added=added)


def models():
    result = {}
    for key, (path, pin, folder, count, hits, faults) in MODELS.items():
        path, root = APP / path, APP / "verification" / folder
        require(digest(path) == pin, path)
        d = load(path)
        good, *bad = d["checks"]
        require(d["status"] == "design-checked" and not d["skipped"] and
                good["kind"] == "model" and good["status"] == "bounded" and
                good["distinctStates"] == count and len(good["witnesses"]) == hits, path)
        require(len(bad) == faults and all(c["kind"] == "control" and c["status"] == "fault-detected"
                                            for c in bad), path)
        for file, value in d["inputs"].items():
            require(digest(root / file) == value, file)
        for c in d["checks"]:
            if "report" in c:
                report = Path(c["report"])
                require(report.resolve().is_relative_to(path.parent) and digest(report) == c["sha256"], report)
        result[key] = dict(pin=pin, states=count, witnesses=hits, controls=faults)
    bounds = APP / "verification/transaction_limits/Limits.smt2"
    log = bounds.parent / "target/bounds.log"
    require(digest(bounds) == "96459f56501fe2072ff37ef12dd01130a825c4b28f5ec82669878c4561b7820e", bounds)
    require(digest(log) == "355087a40a0b20f8d04e586b45470d755db79cef303fdf826b44bb27af65d278", log)
    results = log.read_text().splitlines()[1::2]
    require(results == ["unsat"] * 13 + ["sat"] * 15, "bounds")
    result["arithmetic"] = dict(input=digest(bounds), log=digest(log), obligations=13, witnesses=5, controls=10)
    return result


def plans(files):
    result = {}
    for stem, (pin, count, traces) in PROOFS.items():
        path = OUT / stem / "report.json"
        require(digest(path) == pin, path)
        d = load(path)
        require(len(d["checks"]) == count and not d["skipped"] and d["status"] == "checks-passed", path)
        for name, value in files.items():
            if name.startswith("src/") or name in ("Cargo.lock", "Cargo.toml", "build.rs"):
                require(d["inputs"][name] == value, name)
        require(d["qualified"] == bool(traces), stem)
        build, = [c for c in d["checks"] if c["kind"] == "build"]
        manifest = path.parent / "build/rangeswap.manifest.json"
        require(digest(manifest) == build["sha256"] and
                digest(manifest.parent / "rangeswap.wasm") == load(manifest)["wasmSha256"], manifest)
        for c in d["checks"]:
            status = {"model": "bounded", "control": "fault-detected", "custom": "app-command-passed",
                      "build": "verified", "installed": "PASS", "workflow": "conditional"}
            require(c["status"] == status[c["kind"]], c["name"])
            if "report" in c:
                report = Path(c["report"])
                require(report.resolve().is_relative_to(path.parent) and digest(report) == c["sha256"], report)
        require(sum(c["kind"] == "workflow" for c in d["checks"]) == traces, stem)
        result[stem] = dict(pin=pin, checks=count, implementation=d["implementation"], traces=traces,
                            states=sum(c.get("distinctStates", 0) for c in d["checks"]))
    return result


def trials(prior, pins, hashes):
    results = {}
    def receipt(stem, script):
        path = OUT / (stem + ".json")
        d = load(path)
        require(d["status"] == "PASS" and d["pocketIc"]["sha256"] == prior["HOST"], path)
        require(Path(d["scenario"]["path"]).resolve() == APP / (script + ".mjs")
                and d["scenario"]["sha256"] == digest(APP / (script + ".mjs")), script)
        results[stem] = digest(path)
        return d

    def fresh(stem, script, name):
        d = receipt(stem, script)
        require(d["artifact"]["sha256"] == pins[name] and
                d["installedWasmSha256"] == hashes[name] and d["assertionsPassed"] is True, stem)

    scripts = {**prior["SCENARIOS"], "guarded": "services/guarded-exit/guarded",
               "compatible": "services/guarded-exit/compatibility", "activated": "test/renewal/activated",
               "pages": "test/transactions/pages", "matrix": "test/transactions/matrix"}
    for image in RELEASES:
        stem = "c13" if image == "candidate13" else image.replace("upgrade", "release")
        for case in prior["CASES"] + ["guarded", "compatible", "activated", "pages", "matrix"]:
            fresh(stem + "-" + case, scripts.get(case, "test/" + case), image)
    for case in ("lp-edges", "lp-funded-refusal", "lp-growth", "lp-retirement", "lp-sweep"):
        fresh("c13-" + case, "test/" + case, "candidate13")
    fresh("c13-matrix-renewal", "test/transactions/matrix-renewal", "candidate13")

    def keep(stem, script, src, sequence, rollback=False):
        d = receipt(stem, script)
        require(d["baseline"]["sha256"] == pins[src] and len(sequence) == len(d["stages"]), stem)
        for stage, dest in zip(d["stages"], sequence, strict=True):
            pre = stage["preflight"]
            require(stage["candidate"]["sha256"] == pins[dest] and stage["verified"] is True
                    and pre["baseline"]["wasm_sha256"] == hashes[src]
                    and pre["candidate"]["wasm_sha256"] == hashes[dest]
                    and pre["status"] == "compiler-policy-match", stem)
            if rollback:
                require("business fence required" in stage["rejection"] and stage["stableUnchanged"] is True, stem)
            else:
                require("rejection" not in stage, stem)
            src = dest
        return stage.get("check", "")

    for dest, (_, _, source) in RELEASES.items():
        if not source:
            continue
        suffix = dest.removeprefix("upgrade")
        keep("tx13-trusted" + suffix, "test/trusted_keep", source, [dest])
        result = keep("tx13-keep" + suffix, "test/transactions/keep", source, [dest])
        require(result.endswith("113 distinct acknowledgements."), dest)
        keep("tx13-rollback" + suffix, "test/transactions/keep", source, [dest], rollback=True)
        result = keep("tx13-interrupted" + suffix, "test/transactions/interrupted", source, [dest, dest])
        require(result.endswith("survived both upgrades."), dest)
    result = keep("tx13-reopen", "test/transactions/reopen", "candidate13", ["candidate13"])
    require(result.startswith("Same-image KEEP retained 101 acknowledged and 9 pending"), result)
    result = keep("tx13-saturated", "test/transactions/saturated", "candidate12", ["upgrade1213"])
    require("32,778" in result and "32,779" in result, result)
    require(len(results) == 134, "pool reports")
    return results


def check_current(program, root=APP):
    """Match the live build inputs exactly, including added or removed modules."""
    wanted = {"Cargo.lock", "Cargo.toml", "rust-toolchain.toml", "build.rs"}
    seen = set(wanted)
    for folder in ("src", "design"):
        base = root / folder
        require(base.is_dir() and not base.is_symlink(), base)
        for file in base.rglob("*"):
            require(not file.is_symlink(), file)
            if file.is_file():
                seen.add(str(file.relative_to(root)))
    require(set(program) == seen, sorted(set(program) ^ seen))
    for name in sorted(seen):
        path = root / name
        require(path.is_file() and not path.is_symlink() and digest(path) == program[name], path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--current", action="store_true", help="also check the working pool source and workflow files")
    args = parser.parse_args()
    prior, images, program, pins, hashes, wire = verify_images()
    if args.current:
        check_current(program)
    # Record shared test dependencies as well as each scenario entry point.
    modules = [*sorted((APP / "test/transactions").glob("*.mjs")),
               *(APP / "test" / f for f in ("automation.mjs", "continued.mjs", "rehearse.mjs", "chunked.mjs")),
               APP / "services/upgrades/pocket.mjs", APP / "peers/ledger/idl.mjs"]
    data = dict(scope="Build 13 offline pool evidence. Models are bounded, all installations use local PocketIC.",
                images=images, wire=wire, models=models(), plans=plans(program), trials=trials(prior, pins, hashes),
                modules={str(file.relative_to(APP)): digest(file) for file in modules}, pocketIc=prior["HOST"])
    print(json.dumps(data, indent=2))


if __name__ == "__main__":
    main()

"""Recheck immutable local pool images, commitments and PocketIC reports.

No live canister calls, simulator execution, or code extracted from archives.
Use the retained files and compare the emitted summary to the approved digest.
"""
import json
from pathlib import Path
import runpy
from hashlib import sha256

APP = Path(__file__).resolve().parents[1]
OUT = APP / "target"
PREVIOUS = APP / "tools/verify_capacity.py"
READER = APP / "tools/verify_successor.py"
RELEASES = {
    "candidate11": (
        "688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0",
        "d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64", None),
    "upgrade911": (
        "020c8a347d0551c04c840f77039cd00b4f2064a0798f37c6f9f84aaf300f5ba5",
        "c9ee2c836275b6f95aed9ce965a04e23f1d11f2fb978e862b7a2c496e1278fb3", "upgrade910"),
    "upgrade1011": (
        "9251ec425260a47f4aee34946e59c9f24f9b3df5e9fefdd0d2cd2e9525f5e1fd",
        "c57eccba9cc3e47c253fe6c226351631ce361c3d92a1ddc8ff5a429c263df447", "candidate10"),
}
PROOFS = {
    "plan11-integrated": ("c8289fba2a5446f66edbcbcbaf2b0a5bbbbc187aa227009d870480795de9aa75", 48, 0),
    "qualified11": ("5d5faf88df664d3414d00d0a5db96db52ffb029113f15024d2a4e908a63c7852", 7, 2),
    "qualified-exit11": ("70e73e6b96c2353230919524cd216efb5354e6960ceda1d2f359e2228a48a48e", 13, 5),
    "lp_capacity-11-plan": ("7a52cc2ee8f2f4302acc216799c9a14c4a79a0b8e83ba666be26fb04e191207c", 9, 0),
}


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def require(condition, label):
    if not condition:
        raise ValueError(f"mismatch in {label}")


def load(path):
    return json.loads(path.read_bytes())


def trusted_code():
    require(digest(PREVIOUS) == "87ebf6d7cd9e482411e9c131efcc561e6491d7e8dbcca0ec4a6902346dcce9a8", PREVIOUS)
    require(digest(READER) == "d3326856f6730e6fee1494db7008848487dbded950bd690208096eeb1a1cc087", READER)
    return runpy.run_path(str(PREVIOUS)), runpy.run_path(str(READER))


def verify_images(prior, reader):
    old_init, old_methods = prior["methods"]("candidate10")
    hashes = reader["WASM"]
    hashes.update(prior["WASM"])
    pins = dict(prior["PINS"])
    for name in pins:
        require(digest(OUT / name / "rangeswap.manifest.json") == pins[name], name)
        require(digest(OUT / name / "rangeswap.wasm") == hashes[name], name)
    images, program, interface = {}, None, None
    for name, (wasm, pin, prev) in RELEASES.items():
        path = OUT / name / "rangeswap.manifest.json"
        require(digest(path) == pin, path)
        hashes[name] = wasm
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
        require(all(digest(snapshot / f) == h for f, h in files.items()), snapshot)
        require({str(p.relative_to(snapshot)) for p in (snapshot / "src").rglob("*.rs")} ==
                {n for n in files if n.startswith("src/") and n.endswith(".rs")}, "source closure")
        base = Path(manifest["canonicalBuild"]["manifest_path"]).parent
        indexed = {Path(s["path"]): s["sha256"] for s in manifest["sources"]}
        for peer in ("target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm",
                     "target/trusted_cycles.wasm"):
            require(indexed[base / peer] == digest(APP / peer), peer)
        wire = prior["methods"](name)
        if program is not None:
            require(files == program and wire == interface, name)
        program, interface = files, wire
    init, methods = interface
    require(init == old_init and len(old_methods) == 89 and all(methods[n] == v for n, v in old_methods.items()),
            "retained Wire contracts")
    added = sorted(methods.keys() - old_methods.keys())
    require(added == ["liquidity_capacity", "withdraw_guarded"], added)
    return images, program, pins, hashes, dict(retained=len(old_methods), added=added)


def plans(files):
    result = {}
    for stem, (pin, count, traces) in PROOFS.items():
        path = OUT / stem / "report.json"
        require(digest(path) == pin, path)
        d = load(path)
        modeled = stem == "lp_capacity-11-plan"
        require(len(d["checks"]) == count and not d["skipped"] and
                d["status"] == ("design-checked" if modeled else "checks-passed"), path)
        if modeled:
            for file, value in d["inputs"].items():
                require(digest(APP / "verification/lp_capacity" / file) == value, file)
        else:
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
               "compatible": "services/guarded-exit/compatibility"}
    for stem, image in (("c11", "candidate11"), ("release911", "upgrade911"), ("release1011", "upgrade1011")):
        for case in prior["CASES"] + ["guarded", "compatible"]:
            fresh(stem + "-" + case, scripts.get(case, "test/" + case), image)
    for case in ("lp-edges", "lp-funded-refusal", "lp-growth", "lp-retirement", "lp-sweep"):
        fresh("c11-" + case, "test/" + case, "candidate11")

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

    for suffix in ("911", "1011"):
        dest = "upgrade" + suffix
        for purpose in ("keep", "rollback"):
            keep("indexed-" + purpose + suffix, "test/lp-capacity", RELEASES[dest][2], [dest],
                 rollback=purpose == "rollback")
    for result, last, summary in (
        ("control1", "upgrade910", "Same-image control refused position 65."),
        ("keep911", "upgrade911", "Indexed migration admitted position 65."),
    ):
        actual = keep("continued-indexed-" + result, "test/continued-indexed", "candidate9", ["upgrade910", last])
        require(actual.startswith(summary + " Three clients retained 32780 requests and all 32 owners.")
                and actual.endswith("one new fill and one payment at block 4."), result)
    return results


def main():
    prior, reader = trusted_code()
    images, program, pins, hashes, wire = verify_images(prior, reader)
    data = dict(scope="Frozen build 11 local pool evidence only", images=images, wire=wire,
                plans=plans(program), trials=trials(prior, pins, hashes), pocketIc=prior["HOST"])
    print(json.dumps(data, indent=2))


if __name__ == "__main__":
    main()

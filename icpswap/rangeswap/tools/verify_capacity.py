"""Check the frozen C9 → C10 cutover, both C10 clients, and local receipts.

Read local reports and exact-source archives without extracting or running any
archived payload. Compare stdout to the independently pinned evidence file.
"""
import hashlib
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
WASM = {
    "candidate9": "b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b",
    "candidate10": "562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1",
    "upgrade910": "c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588",
}
PINS = {
    "candidate9": "7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db",
    "candidate10": "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5",
    "upgrade910": "f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524",
}
MODELS = {
    "capacity": "e918f4e2391ebe35f46a9e0fefac90812a7095b78728869edf95a3c7b703629a",
    "diagnostics": "d231e5a27eb640f72b231da262d864aa6fce47a77c7f4e2d208869bcf789981d",
    "trusted": "880b2133fe0222c18650aa1bb9075b83a3ae6c40573b8b825856e64df8adc4f4",
    "restart": "4c2766943b196c0f3f4021ffb82c531e73f3a9e911fb0b83684bf0adc5c01586",
}
CASES = "trusted diagnostics restart-jobs automation budget continuity history income order-refresh payout-pressure payouts protection refunds retirement single-exit wallet-recovery wallet".split()
SCENARIOS = {"wallet": "test/wallet/return", "single-exit": "test/wallet/single-exit.scenario",
             "wallet-recovery": "test/wallet/recovery.scenario", "income": "test/batch-income",
             "refunds": "services/refunds/scenario"}
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def check(ok, label):
    if not ok:
        raise ValueError(f"mismatch in {label}")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def methods(name):
    wire = json.loads((OUT / name / "rangeswap.wire.json").read_bytes())

    def expand(v):
        if isinstance(v, list):
            return [expand(x) for x in v]
        if isinstance(v, dict):
            if v.get("k") == "ref":
                check(v.keys() == {"name", "k"}, v)
                return expand(wire["types"][v["name"]])
            return {k: expand(x) for k, x in v.items()}
        return v

    surface = {m["name"]: expand(m) for m in wire["methods"]}
    check(len(surface) == len(wire["methods"]), name)
    return (expand(wire["constructor"]), wire["format"], wire["encoding"]), surface


def images():
    prior = ROOT / "tools/verify_successor.py"
    check(sha(prior) == "d3326856f6730e6fee1494db7008848487dbded950bd690208096eeb1a1cc087", prior)
    helper = runpy.run_path(str(prior))
    helper["WASM"].update(WASM)
    result, sources, wires = {}, {}, {}
    for image, pin in PINS.items():
        path = OUT / image / "rangeswap.manifest.json"
        check(sha(path) == pin, image)
        result[image], sources[image] = helper["archive"](image)
        wires[image] = methods(image)
        manifest = json.loads(path.read_bytes())
        build = manifest["canonicalBuild"]
        compat = build["compatibility"]
        check(not compat["aliases"]["entries"], "unexpected aliases")
        if image == "upgrade910":
            check(compat["upgrade_from"]["sha256"] == PINS["candidate9"], "predecessor")
        else:
            check(not compat.get("upgrade_from"), image)
        base = Path(build["manifest_path"]).parent
        files = {Path(s["path"]): s["sha256"] for s in manifest["sources"]}
        peers = ["target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"]
        if image != "candidate9":
            peers.append("target/trusted_cycles.wasm")
        for peer in peers:
            check(files[base / peer] == sha(ROOT / peer), peer)
        snap = OUT / {"candidate9": "src-candidate9", "candidate10": "src-candidate10",
                      "upgrade910": "src-upgrade910"}[image]
        for source, digest in sources[image].items():
            check(sha(snap / source) == digest, source)
        check({str(p.relative_to(snap)) for p in (snap / "src").rglob("*.rs")} ==
              {p for p in sources[image] if p.startswith("src/") and p.endswith(".rs")}, "source closure")
    check(sources["candidate10"] == sources["upgrade910"], "same program")
    check(wires["candidate10"] == wires["upgrade910"], "same Wire")
    init, old = wires["candidate9"]
    new_init, new = wires["candidate10"]
    check(init == new_init and len(old) == 83 and all(new[k] == m for k, m in old.items()), "Wire compatibility")
    added = sorted(new.keys() - old.keys())
    check(added == sorted(["trusted_ledgers", "is_canister_trusted", "debug_log",
                           "admission_capacity", "cycle_info", "force_restart_jobs"]), added)
    return result, dict(retained=len(old), added=added)


def proof():
    result = {}
    for key, pin in MODELS.items():
        path = OUT / f"{key}-10-plan/report.json"
        check(sha(path) == pin, path)
        d = json.loads(path.read_bytes())
        check(d["status"] == "design-checked", key)
        for name, digest in d["inputs"].items():
            check(sha(ROOT / "verification" / key / name) == digest, name)
        main, *controls = d["checks"]
        for item in d["checks"]:
            report = Path(item["report"])
            check(report.resolve().is_relative_to(path.parent) and sha(report) == item["sha256"], report)
        check(main["status"] == "bounded" and all(c["status"] == "fault-detected" for c in controls), key)
        result[key] = dict(sha256=pin, states=main["distinctStates"], witnesses=len(main["witnesses"]),
                           controls=len(controls), skipped=d["skipped"])
    return result


def receipts():
    result = {}

    def read(stem, scenario):
        path = OUT / (stem + ".json")
        d = json.loads(path.read_bytes())
        sc = ROOT / (scenario + ".mjs")
        check(d["status"] == "PASS" and d["pocketIc"]["sha256"] == HOST, path)
        check(Path(d["scenario"]["path"]).resolve() == sc and d["scenario"]["sha256"] == sha(sc), sc)
        result[stem] = sha(path)
        return d

    def fresh(stem, scenario, name):
        d = read(stem, scenario)
        check(d["assertionsPassed"] is True and d["installedWasmSha256"] == WASM[name]
              and d["artifact"]["sha256"] == PINS[name], stem)

    fresh("continued-full2", "test/continued", "candidate9")
    for prefix, image in (("c10", "candidate10"), ("release910", "upgrade910")):
        for key in CASES:
            fresh(prefix + "-" + key, SCENARIOS.get(key, "test/" + key), image)
    for stem, scenario, src, dest in [
        ("continued-keep10", "test/continued", "candidate9", "upgrade910"),
        ("trusted-keep10", "test/trusted_keep", "candidate9", "upgrade910"),
        ("diagnostics-keep10", "test/diagnostics-keep", "upgrade910", "upgrade910"),
        ("rollback-expected910", "services/upgrades/frozen", "candidate9", "candidate10"),
        ("release910", "services/upgrades/frozen", "candidate9", "upgrade910"),
    ]:
        d = read(stem, scenario)
        stage, = d["stages"]
        check(d["baseline"]["sha256"] == PINS[src] and stage["candidate"]["sha256"] == PINS[dest]
              and stage["verified"] is True, stem)
        pre = stage["preflight"]
        check(pre["baseline"]["wasm_sha256"] == WASM[src] and pre["candidate"]["wasm_sha256"] == WASM[dest], stem)
        if stem == "rollback-expected910":
            check(pre["status"] == "compiler-policy-mismatch" and "root catalog rejected" in stage["rejection"]
                  and stage["stableUnchanged"] is True and stage["check"].startswith("Rejection preserved"), stem)
        else:
            check(pre["status"] == "compiler-policy-match" and "rejection" not in stage, stem)
        if stem == "continued-keep10":
            check(stage["check"] == "KEEP preserved 32768 operations across 32 owners. Old client reached "
                  "32780 admissions and 32818 Rechain records with nine paid withdrawals.", stem)
        if stem in ("rollback-expected910", "release910"):
            check("20 original Rechain blocks verified. Old-client withdrawal paid once." in stage["check"], stem)
    return result


if __name__ == "__main__":
    builds, wire = images()
    print(json.dumps(dict(scope="Frozen local pool evidence only", images=builds, wire=wire, models=proof(),
                          receipts=receipts(), pocketIc=HOST), indent=2))

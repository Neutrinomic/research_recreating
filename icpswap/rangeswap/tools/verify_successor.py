"""Verify the frozen populated upgrade and its negative control using local evidence only.

This check never extracts or executes archived files. It checks hashes against
the known prepared images, predecessor binding, shared application inputs,
rehearsal results, and fresh exercises on the upgrade image.
"""
import base64
import gzip
import hashlib
import json
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
OUT = APP / "target"
WASM = {
    "candidate8": "0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b",
    "candidate9": "b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b",
    "upgrade89": "e0a9d6906b1bbfb2eee933cb521e9a79104e649c06ed81ff571329e0b70b0b2f",
}
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def check(ok, name):
    if not ok:
        raise ValueError(f"mismatch in {name}")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def archive(name):
    folder = OUT / name
    manifest = folder / "rangeswap.manifest.json"
    d = json.loads(manifest.read_bytes())
    build = d["canonicalBuild"]
    check(d["wasmSha256"] == sha(folder/"rangeswap.wasm") == WASM[name], name)
    check(build["features"] == build["feature_options"] == [] and d["sourceUnchangedDuringBuild"], name)
    check(build["target"] == "wasm64-unknown-unknown", name)
    outputs = {}
    for entry in d["outputs"]:
        path = folder / Path(entry["path"]).name
        check(path.name not in outputs and path.name.startswith("rangeswap."), path)
        check(path.stat().st_size == entry["bytes"] and sha(path) == entry["sha256"], path)
        outputs[path.name] = entry["sha256"]
    check(len(outputs) == 19 and "rangeswap.source-archive.json.gz" in outputs, folder)
    with gzip.open(folder / "rangeswap.source-archive.json.gz") as stream:
        saved = json.load(stream)
    check(saved["format"] == "cdk-rsx-exact-source-v1", name)
    prefix = Path(saved["recorded_build_root"].rstrip("/") or "/")
    sources = {Path(s["path"]): s for s in d["sources"]}
    app = Path(build["manifest_path"]).parent
    core = {}
    for row in saved["files"]:
        path = prefix / row["path"]
        recorded = sources.pop(path)
        data = base64.b64decode(row["contents_base64"], validate=True)
        check(len(data) == row["bytes"] == recorded["bytes"], path)
        check(hashlib.sha256(data).hexdigest() == row["sha256"] == recorded["sha256"], path)
        if path.is_relative_to(app):
            local = path.relative_to(app)
            if local.parts[0] in ("src", "design", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs"):
                core[str(local)] = row["sha256"]
    check(not sources and len(saved["files"]) == len(d["sources"]) and "src/lib.rs" in core, name)
    if name == "upgrade89":
        check(build["compatibility"]["upgrade_from"]["sha256"] == sha(OUT/"candidate8/rangeswap.manifest.json"), name)
        check(not build["compatibility"]["aliases"]["entries"], name)
    return dict(wasm=WASM[name], manifest=sha(manifest), archive=outputs["rangeswap.source-archive.json.gz"],
                inputs=len(d["sources"]), outputs=len(outputs), applicationFiles=len(core)), core


def main():
    images, source = {}, {}
    for name in WASM:
        images[name], source[name] = archive(name)
    check(source["candidate9"] == source["upgrade89"], "shared pool source")
    # Compare against the retained V9 application, even after the working
    # tree has moved to the next version. Require all historical files.
    snapshot = OUT / "src-candidate9"
    for name, digest in source["upgrade89"].items():
        check(sha(snapshot / name) == digest, name)
    check({str(p.relative_to(snapshot)) for p in (snapshot / "src").rglob("*.rs")} ==
          {p for p in source["upgrade89"] if p.startswith("src/") and p.endswith(".rs")}, "V9 source set")
    scenario = sha(APP/"services/upgrades/frozen.mjs")
    ledger = sha(OUT/"ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")
    reports = {}
    for name, result in [("candidate9", APP/"services/upgrades/target/frozen89/rollback89.json"),
                         ("upgrade89", OUT/"release89.json")]:
        d = json.loads(result.read_bytes())
        stage, = d["stages"]
        check(d["status"] == "PASS" and stage["verified"] is True and d["pocketIc"]["sha256"] == HOST, result)
        check(d["scenario"]["sha256"] == scenario and d["baseline"]["sha256"] == images["candidate8"]["manifest"], result)
        check(stage["candidate"]["sha256"] == images[name]["manifest"], result)
        pre = stage["preflight"]
        check(pre["baseline"]["wasm_sha256"] == WASM["candidate8"] and pre["candidate"]["wasm_sha256"] == WASM[name], result)
        check("20 original Rechain blocks verified. Old-client withdrawal paid once." in stage["check"]
              and stage["check"].endswith(ledger), result)
        if name == "upgrade89":
            check(pre["status"] == "compiler-policy-match" and pre["baseline"]["compiler"] == pre["candidate"]["compiler"]
                  and "rejection" not in stage and stage["check"].startswith("KEEP retained both client views"), result)
        else:
            check(pre["status"] == "compiler-policy-mismatch" and "root catalog rejected" in stage["rejection"]
                  and stage["stableUnchanged"] is True and stage["check"].startswith("Rejection preserved"), result)
        reports[str(result.relative_to(APP))] = sha(result)
    fresh = {}
    for key in ("automation", "budget", "continuity", "history", "lifecycle", "order-refresh", "payout-pressure",
                "payouts", "protection", "refunds", "retirement", "single-exit", "wallet", "wallet-recovery"):
        path = OUT / f"release89-{key}.json"
        d = json.loads(path.read_bytes())
        check(d["status"] == "PASS" and d["assertionsPassed"] is True and d["pocketIc"]["sha256"] == HOST, path)
        check(d["artifact"]["sha256"] == images["upgrade89"]["manifest"] and d["installedWasmSha256"] == WASM["upgrade89"], path)
        sc = Path(d["scenario"]["path"]).resolve()
        check(sc.is_relative_to(APP) and sc.suffix == ".mjs" and sha(sc) == d["scenario"]["sha256"], path)
        check(str(sc.relative_to(APP)) not in fresh, sc)
        fresh[str(sc.relative_to(APP))] = sha(path)
    print(json.dumps(dict(scope="Offline consistency of local evidence only", images=images,
                          keep=reports, fresh=fresh, pocketIc=HOST, scenario=scenario, ledger=ledger), indent=2))


if __name__ == "__main__":
    main()

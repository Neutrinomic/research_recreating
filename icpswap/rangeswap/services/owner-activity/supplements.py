"""Validate the separate local portfolio case and certified fixture replay."""
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[1]
OUT = APP/"target"
AUDIT = OUT/"audit-gg67_7d6"
FIXTURE_WASM = "5ef5339d275dc9354ed534d9bea4df2b801598a2b2e85520d2ecf0268b37e5da"
support = runpy.run_path(str(ROOT/"recheck.py"))
pin, read, require, digest = (support[key] for key in ("pin","read","require","digest"))


def audit():
    folder=AUDIT/"target"
    for file,h in {
        "checks/report.json":"e9189ec75d6390ba6a3725578495ddf616a3820e393918bbf11aa24306701510",
        "checks/installed.json":"c23a46d3467798b81be9f23d302acd7c4da5ed817d51517a7df9e67d5d803c08",
        "keep.json":"5b941b72aabb3a0bd824a5c6b6b1c1e794e3983c39f5e1055bb8b73109395950",
        "replay.log":"cb8eecf14247f2cc15da4c7d34c37c2c4bf3b64ed3a93081691a64f2b80bac9e",
    }.items():
        require(digest(folder/file)==h,file)
    plan=read(folder/"checks/report.json")
    require(plan["status"]=="checks-passed" and plan["cliSha256"]==support["CLI"]
            and [c["status"] for c in plan["checks"]]==
            ["bounded","fault-detected","fault-detected","app-command-passed","verified","PASS"],"fixture plan")
    for name,h in plan["inputs"].items():
        original=APP/"tools/audit"/name if name.startswith("proof/") else APP/name
        require(digest(AUDIT/name)==h==digest(original),name)
    install=read(folder/"checks/installed.json")
    upgrade=read(folder/"keep.json")
    for result in (install,upgrade):
        require(result["status"]=="PASS" and result["pocketIc"]["sha256"]==support["POCKET"]
                and result["scenario"]==pin(AUDIT/"test/audit.mjs"),"audit run")
    stage,=upgrade["stages"]
    image=folder/"checks/build/rangeswap.manifest.json"
    require(install["assertionsPassed"] is True and stage["verified"] is True
            and stage["candidate"]==upgrade["baseline"]==install["artifact"]==pin(image)
            and read(image)["features"]==["local-fixtures"] and
            digest(image.with_name("rangeswap.wasm"))==FIXTURE_WASM==install["installedWasmSha256"]
            and FIXTURE_WASM!=read(ROOT/"archive.json")["candidate"]["wasm"],"fixture identity")
    log=(folder/"replay.log").read_text()
    require([line for line in log.splitlines() if line.startswith("Verified ")]==[
        "Verified 9 records, 2 receipts, settled false",
        "Verified 11 records, 3 receipts, settled true",
        "Verified 12 records, 3 receipts, settled true"] and "2 passed; 0 failed; 0 ignored" in log,"audit replay")
    require(not any(folder.glob("*/*.bin")),"private snapshots")


def portfolio():
    folder=ROOT/"target"
    require(digest(folder/"discovery.json")=="a931eecf3b6075330bcaad6ebcbf451e443cc8eeb8e5d8c2263357cb0dfe2cb2"
            and digest(folder/"discovery.log")=="2be54f63ba52103cb1eacce366b4f321934d909c05ca0c5a9b7e5dd2debbf69d"
            and digest(ROOT/"prepare_discovery.py")=="133b66bb09aa2e2c545bde50bd359713cce0e475dfcef2babcc655beabfa2448"
            and digest(ROOT.parent/"portfolio/reader.mjs")=="008761a2daf69020156ad9a912fd5c23563cb0fbc9125a7d6851a569dfba5f6a",
            "portfolio inputs")
    require((folder/"holdings14.mjs").read_bytes()==runpy.run_path(str(ROOT/"prepare_discovery.py"))["content"](),
            "holdings script")
    support["pins"](ROOT.parent/"portfolio","pins.sha256")
    support["pins"](ROOT,"pins.sha256")
    current=read(folder/"checked/report.json")["inputs"]
    for script in ("client.mjs","receipt.mjs","test/wallet.mjs"):
        require(digest(ROOT/script)==current[script],script)
    run=read(folder/"discovery.json")
    catalog=OUT/"index/catalog-growth-v1/build/catalog.manifest.json"
    require(run["status"]=="PASS" and run["assertionsPassed"] is True and run["artifact"]==pin(catalog)
            and run["scenario"]==pin(ROOT/"discovery.mjs") and run["pocketIc"]["sha256"]==support["POCKET"]
            and run["installedWasmSha256"]==read(catalog)["wasmSha256"],"catalog")
    def entry(key):
        row, = [s for s in (folder/"discovery.log").read_text().splitlines() if s.startswith(key+" ")]
        return json.loads(row[len(key)+1:])
    market=entry("J12_MARKET")
    require(market==dict(pool=digest(OUT/"candidate14/rangeswap.wasm"),
            registry=digest(OUT/"reg13-strict/final/build/registry.wasm"),catalog=run["installedWasmSha256"],
            ledger=digest(OUT/"ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"),
            active=128,registered=64,ledgerIds=128,ordinals=[1,64,65,128],creations=["10","139","141","267"]),
            "market")
    exit_result=entry("J12_HOLDINGS")
    require(exit_result["replayPaid"] is False and exit_result["net"]==[2997,2996]
            and exit_result["recoveredCreation"]=="267"
            and entry("OWNER_PORTFOLIO")==dict(examined=128,found=4,other=0,retired="267",afterExit=4,
                                               net=exit_result["net"]), "retirement")


if __name__=="__main__":
    audit()
    portfolio()
    print("PASS local history fixture and 128-pool discovery with four owner feeds and one retired position closed")

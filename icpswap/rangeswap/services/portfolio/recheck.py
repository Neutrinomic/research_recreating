"""Verify the frozen local portfolio proof, inputs, installed test and owner outcomes."""
import json
from hashlib import sha256
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
CATALOG = ROOT / "../../target/index/catalog-growth-v1/build/catalog.manifest.json"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified portfolio result {label}")


def digest(p):
    require(p.is_file() and not p.is_symlink(), p)
    return sha256(p.read_bytes()).hexdigest()


def read(p):
    return json.loads(p.read_bytes())


def pin(p):
    return dict(path=str(p.resolve()), sha256=digest(p), bytes=p.stat().st_size)


def verify(folder):
    proof = read(folder/"report.json")
    plan = tomllib.loads((ROOT/"proof/verification.toml").read_text())
    require(proof["cliSha256"] == CLI and proof["status"] == "checks-passed"
            and proof["implementation"] == "unresolved" and not proof["designOnly"]
            and not proof["skipped"] and len(proof["checks"]) == 8, "RSX report")
    files = [ROOT / f for f in plan["inputs"] if f != "proof"] + list((ROOT/"proof").glob("*"))
    require(proof["inputs"] == {str(f.relative_to(ROOT)):digest(f) for f in files}, "inputs")
    for item,expected in zip(proof["checks"],plan["check"],strict=True):
        name = item["name"]
        require(all(item[k]==expected[k] for k in ("name","kind","claims")),name)
        if item["kind"]=="custom":
            require(item["status"]=="app-command-passed" and item["exitCode"]==0,name)
            continue
        path = folder / name / "summary.json"
        summary = read(path)
        cfg = ("Portfolio" if name=="good" else name)+".cfg"
        require(item["sha256"] == digest(path) and summary["jarSha256"] == TLC
                and summary["sourceSha256"]["Portfolio.tla"] == digest(ROOT/"proof/Portfolio.tla")
                and summary["configSha256"] == digest(ROOT/"proof"/cfg),name)
        if name=="good":
            result,*witnesses = summary["results"]
            require(result["queuedAtExit"]==0 and result["distinctStates"]==100
                    and result["outcome"]==item["status"]=="bounded"
                    and len(witnesses)==5 and all(c["outcome"]=="witness" for c in witnesses),name)
        else:
            require(item["status"]=="fault-detected" and summary["counterexample"]["invariant"]
                    == expected["violation"] == "CompletePortfolio",name)
    for line in (ROOT/"proof/pins.sha256").read_text().splitlines():
        h,name=line.split("  ")
        require(digest(ROOT/name)==h,name)
    output=(folder/"reader.log").read_text()
    require("pass 5" in output and "fail 0" in output,"client checks")
    run=read(folder/"portfolio.json")
    require(run["status"]=="PASS" and run["assertionsPassed"] is True
            and run["pocketIc"]["sha256"]==POCKET and run["artifact"]==pin(CATALOG)
            and run["installedWasmSha256"]==read(CATALOG)["wasmSha256"]
            and run["scenario"]==pin(ROOT/"test/portfolio.mjs"),"installed test")
    def entry(key):
        value, = [json.loads(s[len(key)+1:]) for s in (folder/"portfolio.log").read_text().splitlines()
                  if s.startswith(key+" ")]
        return value
    market=entry("J12_MARKET")
    require(market["active"]==market["ledgerIds"]==128 and market["registered"]==64
            and market["ordinals"]==[1,64,65,128] and market["creations"]==["10","139","141","267"]
            and market["catalog"]==run["installedWasmSha256"]
            and market["registry"]==digest(ROOT/"../../target/reg13-strict/final/build/registry.wasm")
            and market["pool"]==digest(ROOT/"../../target/candidate13/rangeswap.wasm")
            and market["ledger"]==digest(ROOT/"../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"),"market")
    rows=entry("J12_HOLDINGS")
    for key,counts in dict(initial=(32,128,28,4),remaining=(32,127,28,3),
                           retiring=(1,0,0,0),retired=(1,1,0,1)).items():
        require(rows[key]==dict(zip(("pages","examined","empty","found"),counts)),key)
    require(rows["cache"]==["aligned","aligned","missing","missing"]
            and rows["recoveredCreation"]==market["creations"][-1]
            and rows["net"]==[2997,2996] and rows["replayPaid"] is False,"exit")
    scan=entry("J12_PORTFOLIO")
    require(int(scan["before"])+2==int(scan["after"]) and scan["changed"] is True and
            [scan[k] for k in ("held","recoverable","ownerPages","other")]==[4,1,34,0],"revision")
    return dict(market=market,scan=scan,outcome=rows)


if __name__=="__main__":
    print(json.dumps(verify(Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/"target/checked"),indent=2))

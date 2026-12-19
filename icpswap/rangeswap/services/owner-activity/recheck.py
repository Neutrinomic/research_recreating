"""Recheck local J17 reports and exact evidence inputs, without running any tests."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[1]
OUT = APP/"target"
SUP = APP/"verification/owner_activity_bounds"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
ARCHIVE = "6a48ccd1823b08792e7436de154f9d49e9547ac523f4af3ab1a612b8aed1e12a"
PLAN = "3f0319442babff0fa496b972a735e5431402325578be5fcc5284670690645599"
SUP_REPORT = "02b0b868ad6bbda163d348a671d2a6c7e2f34954f8f15f9adc519c7bf853725e"


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified owner activity {label}")


def digest(p):
    require(p.is_file() and not p.is_symlink(), p)
    return sha256(p.read_bytes()).hexdigest()


def read(p):
    return json.loads(p.read_bytes())


def pin(p):
    return dict(path=str(p.resolve()), sha256=digest(p), bytes=p.stat().st_size)


def models(base, folder, intended):
    report = read(folder/"report.json")
    plan = tomllib.loads((base/"proof/verification.toml").read_text())
    require(report["status"]=="checks-passed" and report["implementation"]=="unresolved"
            and report["cliSha256"]==CLI and not report["designOnly"] and not report["skipped"], folder)
    files = [base/name for name in plan["inputs"] if name!="proof"] + list((base/"proof").glob("*"))
    require(report["inputs"]=={str(p.relative_to(base)):digest(p) for p in files}, "inputs")
    actual = {}
    controls = 0
    for evidence, spec in zip(report["checks"],plan["check"],strict=True):
        name = spec["name"]
        require(all(evidence[k]==spec[k] for k in ("name","kind","claims")), name)
        command = spec["command"]
        arguments = evidence["command"]
        for pattern,value in zip(command,arguments,strict=True):
            if pattern=="{cli}":
                require(Path(value).name=="cdk-rsx",name)
            elif pattern=="{tlc}":
                require(value.endswith(".jar"),name)
            else:
                require(pattern.replace("{out}",str(folder.resolve()/name))==value,name)
        if spec["kind"]=="custom":
            require(evidence["exitCode"]==0 and evidence["status"]=="app-command-passed", name)
            continue
        path = folder/name/"summary.json"
        summary = read(path)
        cfg = base/command[command.index("--config")+1]
        src = base/command[command.index("--model")+1]
        require(evidence["sha256"]==digest(path) and summary["jarSha256"]==TLC
                and summary["sourceSha256"][src.name]==digest(src)
                and summary["configSha256"]==digest(cfg), name)
        if spec["kind"]=="control":
            require(evidence["status"]=="fault-detected"
                    and summary["counterexample"]["invariant"]==spec["violation"], name)
            controls += 1
        else:
            good,*witnesses = summary["results"]
            expected = [command[i+1] for i,key in enumerate(command) if key=="--witness"]
            require([case["case"] for case in witnesses]==expected and
                    all(case["outcome"]=="witness" for case in witnesses), name)
            require(good["outcome"]==evidence["status"]=="bounded" and good["queuedAtExit"]==0
                    and good["distinctStates"]==evidence["distinctStates"], name)
            actual[name]=(good["distinctStates"],len(witnesses))
    require((actual,controls)==intended,"model coverage")
    return len(report["checks"])


def pins(base, filename):
    for line in (base/"proof"/filename).read_text().splitlines():
        h,name=line.split("  ")
        require(digest(base/name)==h, name)


def runs(folder, archive):
    def entry(log,key):
        row, = [s[len(key)+1:] for s in (folder/(log+".log")).read_text().splitlines()
                if s.startswith(key+" ")]
        return row

    c13 = OUT/"candidate13/rangeswap.manifest.json"
    c14 = OUT/"candidate14/rangeswap.manifest.json"
    keep = OUT/"upgrade1314/rangeswap.manifest.json"
    wasm = archive["candidate"]["wasm"]
    for name,script in [("fresh","installed"),("matrix","coverage"),("keep","upgrade")]:
        result = read(folder/(name+".json"))
        require(result["status"]=="PASS" and result["pocketIc"]["sha256"]==POCKET
                and result["scenario"]==pin(ROOT/"test"/(script+".mjs")),name)
        if name!="keep":
            require(result["assertionsPassed"] is True and result["installedWasmSha256"]==wasm
                    and result["artifact"]==pin(c14),name)
        else:
            stage, = result["stages"]
            pre = stage["preflight"]
            require(stage["verified"] is True and result["baseline"]==pin(c13) and stage["candidate"]==pin(keep)
                    and pre["status"]=="compiler-policy-match" and pre["candidate"]["manifest"]==str(keep)
                    and pre["baseline"]["manifest"]==str(c13) and pre["candidate"]["wasm_sha256"]==wasm
                    and pre["baseline"]["wasm_sha256"]==archive["baseline"]["wasm"],name)
    require(json.loads(entry("width","OWNER_ACTIVITY_WIDTH"))==dict(wasm=wasm,rows=32,requestBytes=34,
            rowWidth=317,replyBytes=10406,responseLimit=2097152),"Wire width")
    require(json.loads(entry("fresh","OWNER_ACTIVITY_PEERS"))==dict(pool=wasm,
            registry=digest(OUT/"reg13-strict/final/build/registry.wasm"),
            ledger=digest(OUT/"ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")), "installed peers")
    mixed = json.loads(entry("fresh","OWNER_ACTIVITY_MIXED"))
    require((mixed["transactions"],mixed["ownerRows"],mixed["records"],mixed["creation"])==(47,46,"81","10")
            and entry("fresh","OWNER_WALLET_MIXED")==
            "funding manual unknown feeHold sparse reconnect paused frozen released retry recovered retired closed",
            "wallet checkpoints")
    require(json.loads(entry("matrix","OWNER_WALLET_COVERAGE"))==
            dict(owners=4,transactions=29,routes=6,commands=9),"controller comparison")
    held = json.loads(entry("keep","OWNER_KEEP"))
    paid = json.loads(entry("keep","OWNER_COLLISIONS"))
    require(held==dict(admissions=32785,records="32853",creation="3",leftBlock="8",heldTransaction=32768)
            and paid["transactions"]==[32786,32785,1] and paid["blocks"]==["4","8"] and paid["held"]=="9"
            and paid["creation"]==held["creation"] and entry("keep","OWNER_WALLET_UPGRADE")=="held unknown settled",
            "retained state")


def verify(folder):
    if folder.resolve()==ROOT/"target/checked":
        require(digest(folder/"report.json")=="a394ff1f244f5f3bd89d8c95748ae498149dd7c6f494cc608eb4885c9fc85883",
                "retained RSX report")
    require(digest(ROOT/"proof/verification.toml")==PLAN and digest(ROOT/"archive.json")==ARCHIVE
            and digest(folder/"archive.log")==ARCHIVE, "build and plan")
    pins(ROOT,"pins.sha256")
    count = models(ROOT,folder,({"good":(116,6),"queue":(448,6)},14))
    require(count==24, "coverage")
    require("116 passed; 0 failed; 1 ignored" in (folder/"native.log").read_text(), "native")
    wallet = (folder/"wallet.log").read_text()
    require("pass 8" in wallet and "fail 0" in wallet, "wallet")
    runs(folder,read(ROOT/"archive.json"))
    supplement = SUP/"target/checked"
    require(digest(supplement/"report.json")==SUP_REPORT, "supplement")
    pins(SUP,"sources.sha256")
    models(SUP,supplement,({"merge":(636,8)},8))
    require("46 safety obligations, 11 witnesses and 20 fault controls" in (supplement/"integer-bounds.log").read_text()
            and "2304 walks matched 9710 pages" in (supplement/"compare-walks.log").read_text(),"supplement logs")
    print("PASS 24 checks, 3 installed cases, 1,200 finite states across 3 models, 46 arithmetic obligations")


if __name__=="__main__":
    verify(Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/"target/checked")

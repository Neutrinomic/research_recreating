"""Read local files only. Bind the independent RSX runs to their inputs and Wasm."""
from pathlib import Path
import hashlib
import json

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
CACHE=APP/"target/index"
INDEX=HERE.parent/"index"
PROOF=HERE/"target/checked"
RAW=HERE/"target/strict"
V1=CACHE/"catalog-growth-v1/build/catalog.manifest.json"
V2=CACHE/"catalog-growth-v2/build/catalog.manifest.json"
PRESSURE=CACHE/"catalog-growth-v2-pressure/catalog.manifest.json"
HOST=Path.home()/".local/bin/pocket-ic"
CLI=Path.home()/".cargo/bin/cdk-rsx"
PREDECESSOR="ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2"
RELEASE="4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161"
PROFILE="a62cafb58158cc04fab9827c3c5a256102763b2d43828fc1c6a9e4ee769dae11"
FRESH="861da8b0a0eafd8f78428a3a8ec2af8dc5d82d82013ba11d3230fddeb17ee2d8"
POOL="ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
REGISTRY="be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
CASES={"installed":"rehearse","registry":"registry","retention":"rehearse","discovery":"discovery",
       "operators":"operators","wallet-consent":"consent","wallet-keep":"consent-keep",
       "growth-installed":"growth"}
KEEP={"retention","operators","wallet-keep"}


def require(test, label):
    if not test:
        raise ValueError(label)


def digest(path):
    require(path.is_file() and path.resolve()==path,path)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def identity(path):
    return dict(path=str(path),bytes=path.stat().st_size,sha256=digest(path))


def plan(root,path,counts):
    data=read(path)
    require(data["schema"]=="cdk-rsx-proof-workspace-v1" and data["cliSha256"]==digest(CLI),path)
    require(not data["qualified"] and data["implementation"]=="unresolved",path)
    require(data["status"]==("design-checked" if data["designOnly"] else "checks-passed"),path)
    for name,pin in data["inputs"].items():
        require((root/name).is_relative_to(root) and digest(root/name)==pin,name)
    expected=dict(model="bounded",control="fault-detected",custom="app-command-passed",
                  build="verified",installed="PASS")
    cases=data["checks"]
    require(len({x["name"] for x in cases})==len(cases),path)
    for row in cases:
        kind=row["kind"]
        require(row["status"]==expected[kind] and row["exitCode"]==int(kind=="control"),row["name"])
        if kind=="control":
            require(row["counterexample"]["invariant"]==row["operator"],row["name"])
        if kind!="custom":
            ref=Path(row["report"])
            require(ref.is_relative_to(path.parent) and digest(ref)==row["sha256"],ref)
    summary=dict(checks=len(cases),states=sum(x.get("distinctStates",0) for x in cases),
                 witnesses=sum(len(x.get("witnesses",[])) for x in cases),
                 controls=sum(x["kind"]=="control" for x in cases))
    require(tuple(summary.values())==counts,(path,summary))
    return dict(report=str(path.relative_to(APP)),sha256=digest(path),**summary)


def installed(path,scenario,image,base=None):
    raw=read(path)
    require(raw["status"]=="PASS" and raw["scenario"]==identity(scenario),path)
    require(raw["pocketIc"]==HOST_ID and raw["ticks"]["submitted"]>0 and
            raw["ticks"]["asynchronous"]==raw["ticks"]["completed"],path)
    if base is None:
        require(raw["artifact"]==identity(image) and raw["assertionsPassed"] is True and
                raw["installedWasmSha256"]==read(image)["wasmSha256"],path)
    else:
        require(raw["baseline"]==identity(base),path)
        stage,=raw["stages"]
        require(stage["candidate"]==identity(image) and stage["verified"] is True and stage["step"]==1
                and stage["check"] and "rejection" not in stage,path)
        pre=stage["preflight"]
        require(pre["status"]=="compiler-policy-match",path)
        for label,target in (("baseline",base),("candidate",image)):
            require(pre[label]["manifest"]==str(target) and
                    pre[label]["wasm_sha256"]==read(target)["wasmSha256"],path)
    return digest(path)


def pressures():
    folder=HERE/"pressure/target/run.MK1YoVUi"
    receipt=installed(folder/"report.json",HERE/"pressure/scenario.mjs",V2,PRESSURE)
    summary=read(folder/"verified.json")
    log=(folder/"profile.log").read_text().splitlines()
    def events(label):
        return [json.loads(s.split(" ",1)[1]) for s in log if s.startswith("PRESSURE14_"+label+" ")]
    points=events("POINT")
    require(points==summary["points"] and all(p["stable"]=="0" for p in points),"pressure samples")
    require(events("PREFERENCES")==[dict(owners=512,keys=65536)]*3,"preferences")
    require(events("FILLS")==[dict(pools=128,count="5161536")]*3,"fills")
    by_phase={p["phase"]:p for p in points}
    full=by_phase["seed"]
    require(full["pools"]==128 and full["module"]==PROFILE and full["fills"]=="5161536" and
            full["visible"]==full["staged"]=="1280000" and full["preferences"]==65536,"pressure totals")
    peak=max(int(p["heap"]) for p in points)
    require(peak==1842872320 and by_phase["final"]["heap"]==str(peak),"heap")
    result={}
    for phase in ("publish","restart"):
        before,after=(by_phase[p+phase] for p in ("before-","after-"))
        require(before["module"]==after["module"]==RELEASE,"wrong candidate")
        result[phase]=int(before["cycles"])-int(after["cycles"])
    require(result==dict(publish=58653482,restart=65965374),"balance delta")
    return dict(receipt=receipt,heapBytes=peak,localCycleDeltas=result)


def main():
    global HOST_ID
    HOST_ID=identity(HOST)
    require(HOST_ID["sha256"]=="9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4","PocketIC")
    fresh=PROOF/"build/catalog.manifest.json"
    for manifest,wasm,pin in (
        (V1,PREDECESSOR,"841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62"),
        (V2,RELEASE,"86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a"),
        (PRESSURE,PROFILE,"548de1c11f16076f7c7810907451a08300e89af84a39bdbfcccf0880e96e0daf"),
        (fresh,FRESH,"ca3c0bb8f89647d1231ebe4187f45b1f660c8da5218ddb7ede7d4455086786fe")):
        require(digest(manifest)==pin and digest(manifest.with_name("catalog.wasm"))==wasm
                and read(manifest)["wasmSha256"]==wasm,manifest)
    require(digest(APP/"target/candidate14/rangeswap.wasm")==POOL and
            digest(APP/"target/reg14-strict/final/build/registry.wasm")==REGISTRY,"managed peer pair")
    store=CACHE/"catalog-growth-v2-sources/services/index"
    for row in read(V2)["sources"]:
        name=Path(row["path"])
        if name.is_relative_to(store):
            require(digest(INDEX/name.relative_to(store))==row["sha256"],name)
    design=APP/"verification/catalog14"
    sync=APP/"verification/catalog_sync"
    wallet=HERE/"wallet"
    roster=APP/"verification/catalog_roster"
    plans=[
        plan(INDEX,PROOF/"report.json",(26,1671,37,8)),
        plan(design,design/"target/complete/report.json",(20,8269,17,18)),
        plan(wallet,wallet/"target/checked2/report.json",(15,108,10,10)),
        plan(sync,sync/"target/design/report.json",(12,549,12,11)),
        plan(roster,roster/"target/final/report.json",(21,25005,13,19)),
    ]
    require("test result: ok. 17 passed; 0 failed" in (PROOF/"native.log").read_text(),"native")
    require("ℹ pass 7" in (PROOF/"discovery-client.log").read_text(),"discovery")
    require("ℹ pass 11" in (HERE/"target/operator.log").read_text(),"operator")
    checked={}
    for case,test in CASES.items():
        script=INDEX/"test"/(test+".mjs")
        for root,image in ((PROOF,fresh),(RAW,V2)):
            result=installed(root/(case+".json"),script,image,image if case in KEEP else None)
            if image==V2:
                checked[case]=result
            if case=="growth-installed":
                log=(root/(case+".log")).read_text().splitlines()
                event,=[json.loads(s.removeprefix("CATALOG_RACE ")) for s in log if s.startswith("CATALOG_RACE ")]
                require(event["registered"]==event["scanned"]==128 and event["visible"]==2
                        and sorted(event["replies"])==[False,True],"race")
    checked["reactor"]=installed(RAW/"reactor.json",HERE.parent/"journeys13/catalog/reactor.mjs",V2,V1)
    log=(RAW/"reactor.log").read_text()
    require(POOL in log and REGISTRY in log,"reactor peers")
    outcome,=[json.loads(line.split(" ",1)[1]) for line in log.splitlines() if line.startswith("CATALOG13_RESULT ")]
    require(outcome==dict(transactions=9,positions=2,fills=4,partialResidual=9031,catalogSaved=4,reactorConfirmed=4),"Reactor")
    e=read(wallet/"evidence.json")
    for item in (e["proof"],e["installed"],e["installed"]["log"]):
        require(digest(wallet/item["file"])==item["sha256"],item["file"])
    require("ℹ pass 17" in (wallet/"target/checked2/native.log").read_text(),"listing tests")
    observed,=[json.loads(line.split(" ",1)[1]) for line in (wallet/e["installed"]["log"]["file"]).read_text().splitlines()
               if line.startswith("CATALOG_READER ")]
    require(observed==e["installed"]["observed"] and observed["quickListings"]==6 and
            observed["onlyQueries"]==326 and observed["physicalCountsOnQuick"] is False
            and observed["hiddenPrefix"]==127 and observed["staleDiscarded"] is True,"listing")
    checked["wallet"]=installed(wallet/e["installed"]["file"],wallet/"scenario.mjs",V2,V1)
    checked["managed"]=installed(HERE/"managed/accepted/report.json",HERE/"managed/keep.mjs",V2,V1)
    checked["continuity"]=installed(HERE/"continuity/target/current/report.json",HERE/"continuity/scenario.mjs",V2,V1)
    require(read(HERE/"managed/result.json")["after"]["replayPaid"] is False,"replay")
    operator=HERE/"sync/test"
    run=operator/"target/current"
    checked["sync"]=installed(run/"report.json",operator/"installed.mjs",V2,V1)
    operator_test=read(operator/"evidence.json")
    require(operator_test["report"]==checked["sync"] and operator_test["log"]==digest(run/"run.log")
            and operator_test["inputs"]["operator.mjs"]==digest(HERE/"sync/operator.mjs"),"operator input")
    visits,=[json.loads(line.split(" ",1)[1]) for line in (run/"run.log").read_text().splitlines()
             if line.startswith("CATALOG14_SYNC ")]
    require(visits==operator_test["observed"] and visits["pending"]==["2","3","4"] and
            visits["saved"]=="1" and len(visits["visits"])==11,"operator prefix")
    require([method for v in visits["visits"] for method in v["updates"]]==
            ["refresh","ingest","refresh","ingest"],"unexpected dispatch")
    require(visits["visits"][-1]["updates"]==[] and visits["visits"][-2]["ingest"]=="uncertain",
            "restart after lost receipt")
    test=HERE/"roster/test"
    rk=test/"target/current"
    checked["roster"]=installed(rk/"report.json",test/"installed.mjs",V2,V1)
    roster_test=read(test/"evidence.json")
    require(roster_test["report"]==checked["roster"] and roster_test["log"]==digest(rk/"run.log")
            and roster_test["inputs"]["reader.mjs"]==digest(test.parent/"reader.mjs"),"roster input")
    found,=[json.loads(line.split(" ",1)[1]) for line in (rk/"run.log").read_text().splitlines()
            if line.startswith("CATALOG14_ROSTER ")]
    require(found==roster_test["observed"] and found["blocked"]==["identity","changed"]
            and found["stale"]==[found["recovery"],found["review"]]==["10","15"],"roster results")
    rotation=HERE/"round/target/current"
    checked["rotation"]=installed(rotation/"report.json",HERE/"round/installed.mjs",V2,V1)
    whole,=[json.loads(line.split(" ",1)[1]) for line in (rotation/"run.log").read_text().splitlines()
            if line.startswith("CATALOG14_ROUND ")]
    require(whole==dict(before="666",after="668",reviewed=128,missingBefore=64,missingAfter=0,
                        excluded=1,visited=128,previewQueries=1024,actions={"idle":256,"planned":0}),
            "128-pool operator preview")
    perf=read(HERE/"profile/target/run.ykxkbPKF/measured.json")
    costs={}
    for variant,expected in [("v1-64",PREDECESSOR),("v2-64",RELEASE),("v2-128",RELEASE)]:
        row=perf[variant]
        require(row["wasm"]==expected,variant)
        costs[variant]=[row["metrics"][m]["cycles"] for m in ("follow","ingest","pair")]
    require(costs["v1-64"]==costs["v2-64"]==[7679236,88371010,176217312]
            and costs["v2-128"]==[7679794,89035042,177386656],"profile")
    bounds=(APP/"verification/catalog14_bounds/target/bounds.log").read_text().splitlines()
    require(len(bounds)==70 and bounds[1::2]==["unsat"]*16+["sat"]*19,"bounds")
    files=["round/target/current/run.log","roster/reader.mjs","roster/reader.test.mjs",
           "roster/test/evidence.json","build.py","build_pressure.py","installed.sh","sync/operator.mjs","sync/operator.test.mjs",
           "sync/test/evidence.json","profile/target/run.ykxkbPKF/measured.json",
           "archive/archive.json","storage/target/run.SEjorRG8/measured.json","managed/result.json",
           "continuity/evidence.json","wallet/evidence.json","pressure/target/run.MK1YoVUi/verified.json"]
    return dict(scope="Pinned local catalog runs. No universal correspondence or release qualification.",
                catalog=dict(ordinary=FRESH,upgrade=RELEASE),plans=plans,installed=checked,
                reactor=outcome,rotation=whole,pressure=pressures(),inputs={f:digest(HERE/f) for f in files})


if __name__=="__main__":
    print(json.dumps(main(),indent=2))

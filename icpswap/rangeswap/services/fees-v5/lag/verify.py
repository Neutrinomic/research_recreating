"""Replay the lag evidence without running installed code."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
RECEIVER = ROOT / "../target/exact/build"
MANIFEST = (RECEIVER / "fees.manifest.json").resolve()
EXPECTED = {
    # start and terminal age (ms), code, deposit, payout, final wallet and
    # staging balance, input and output ledger row counts
    "fresh": (2000000,2361500,0,94,89,0,2,2,1),
    "expired": (86401000,86401000,3,0,0,100,0,0,0),
    "deposited": (86270750,86451500,3,94,0,92,2,3,0),
}


def require(test, name):
    if not test:
        raise ValueError(name)


def digest(p):
    return sha256(p.read_bytes()).hexdigest()


def read(p):
    return json.loads(p.read_bytes())


def pin(p):
    return {"bytes":p.stat().st_size,"path":str(p.resolve()),"sha256":digest(p)}


def marker(lines,name):
    row, = [line[len(name)+1:] for line in lines if line.startswith(name+" ")]
    return json.loads(row)


def validate_report(d, plan, inputs, pins, design):
    d = d.resolve()
    result = read(d/"report.json")
    expected = "design-checked" if design else "checks-passed"
    require(result["implementation"]=="unresolved" and result["status"]==expected
            and result["inputs"]==inputs and result["cliSha256"]==pins["cdk-rsx"]
            and result["designOnly"]==design, "proof status and sources")
    todo = plan["check"][:3] if design else plan["check"]
    omitted = [s["name"] for s in plan["check"][len(todo):]]
    require(result["skipped"]==omitted,"proof checks")
    cmd = result["checks"][0]["command"]
    require(digest(Path(cmd[0]))==pins["cdk-rsx"]
            and digest(Path(cmd[10]))==pins["tla2tools-1.7.4.jar"],"runner and model checker")
    for s, row in zip(todo,result["checks"],strict=True):
        name = s["name"]
        require(all(row[k]==s[k] for k in ("name","kind","claims")),name)
        substitutions = {"{cli}":result["checks"][0]["command"][0],"{out}":str(d/name),
                         "{tlc}":result["checks"][0]["command"][10],
                         "{pocketic}":"/home/devbox/.local/bin/pocket-ic"}
        # RSX retains the app directory spelling with an explicit ../ in --out-dir.
        wanted = [substitutions.get(x,x).replace("{out}",str(d/name)) for x in s["command"]]
        for got,want in zip(row["command"],wanted,strict=True):
            if Path(want).is_absolute():
                require(Path(got).resolve()==Path(want).resolve(),name+" command path")
            else:
                require(got==want,name+" command")
        if s["kind"]=="custom":
            require(row["exitCode"]==0 and row["status"]=="app-command-passed",name)
            continue
        p = d / name / "summary.json"
        data = read(p)
        cfg = "Lag" + (name if s["kind"]=="control" else "") + ".cfg"
        require(data["jarSha256"]==pins["tla2tools-1.7.4.jar"]
                and data["target"]=="ic" and data["standards"]==["icrc"]
                and data["sourceSha256"]["Lag.tla"]==inputs["proof/Lag.tla"]
                and data["configSha256"]==inputs["proof/"+cfg]
                and row["sha256"]==digest(p),"model identity")
        if s["kind"]=="model":
            require(data["status"]==row["status"]=="bounded" and row["distinctStates"]==34
                    and row["loadedModules"]==["ICRules","Lag","Naturals"]
                    and row["witnesses"]==["NeverEarly","NeverLate","NeverBoundary","NeverAdmitted"]
                    and [x["case"] for x in data["results"]]==["Safety"]+row["witnesses"]
                    and data["results"][0]["queuedAtExit"]==0
                    and data["results"][0]["distinctStates"]==34
                    and all(x["expectedViolation"]==x["case"] and x["outcome"]=="witness"
                            for x in data["results"][1:]),name)
        else:
            actions = ["Deposit"] + (["Review"] if name=="SkipSecond" else [])
            require(data["status"]=="refuted" and row["status"]=="fault-detected"
                    and data["counterexample"]["invariant"]=="SafeLag"
                    and row["counterexample"]["actions"]==actions,name)
    return digest(d/"report.json")


def result_check(mode, data, lines, pins):
    require(data["status"]=="PASS" and data["assertionsPassed"] is True
            and data["scenario"]==pin(ROOT/"scenario.mjs") and data["artifact"]==pin(MANIFEST)
            and data["installedWasmSha256"]==pins["fees.wasm"]
            and data["pocketIc"]["sha256"]==pins["pocket-ic"]
            and data["ticks"]["submitted"]>0
            and data["ticks"]["asynchronous"]==data["ticks"]["completed"],mode)
    peers = dict(pool=pins["rangeswap.wasm"],registry=pins["registry.wasm"],
                 ledger=pins["rangeswap_ledger.wasm"],localFixtures=False)
    require(marker(lines,"FEE_RECEIVER_PEERS")==peers,mode+" peers")
    row = marker(lines,"J19_LAG")
    start,end,code,deposit,paid,wallet,staged,issued,credited = EXPECTED[mode]
    expected = dict(mode=mode,hash=pins["fees.wasm"],startMs=start,endMs=end,code=code,quote="94",
                    deposited=str(deposit),paid=str(paid),custody=[str(wallet),str(staged),"0","2"],
                    blocks=[str(issued),str(credited)])
    require(json.dumps(row,sort_keys=True)==json.dumps(expected,sort_keys=True),mode+" balances")
    return row


def verify(folder):
    pins = {}
    report = []
    for line in (ROOT/"inputs.sha256").read_text().splitlines():
        h,key = line.split("  ")
        p = ROOT / key
        require(digest(p)==h,key)
        report.append(key+": OK")
        if p.name in pins and pins[p.name]!=h:
            pins[p.name] = None
        else:
            pins[p.name] = h
    require(len(report)==43,"pin count")
    inputs = {}
    plan = tomllib.loads((ROOT/"proof/verification.toml").read_text())
    for item in plan["inputs"]:
        path = ROOT/item
        for p in (path.rglob("*") if path.is_dir() else [path]):
            if p.is_file():
                inputs[str(p.relative_to(ROOT))] = digest(p)
    full = folder/"checked"
    design = validate_report(folder/"design",plan,inputs,pins,True)
    check = validate_report(full,plan,inputs,pins,False)
    require((full/"dependencies.log").read_text().splitlines()==report,"dependencies")
    require((full/"arithmetic.log").read_bytes()==(ROOT/"proof/expected.txt").read_bytes(),"arithmetic")
    rows = {}
    for mode in EXPECTED:
        data = read(full/(mode+".json"))
        log = (full/(mode+".log")).read_text().splitlines()
        row = result_check(mode,data,log,pins)
        # Reject altered outcomes even with unchanged successful installation status.
        for change in ({"hash":"0"*64},{"paid":"1"},{"code":7},{"mode":"other"},
                       {"custody":["100","2","0","2"]},{"blocks":["0","1"]}):
            altered = ["J19_LAG "+json.dumps({**row,**change}) if s.startswith("J19_LAG ")
                       else s for s in log]
            try:
                result_check(mode,data,altered,pins)
            except ValueError:
                continue
            raise ValueError("altered outcome admitted")
        rows[mode] = row
    records = {name+ext:digest(full/(name+ext)) for name in EXPECTED for ext in (".json",".log")}
    return dict(inputs=inputs,design=design,checked=check,tests=rows,records=records,altered=18)


if __name__ == "__main__":
    if len(sys.argv)==2:
        print(json.dumps(verify(Path(sys.argv[1])),indent=2,sort_keys=True))
    else:
        first = verify(ROOT/"../target/lag/full-FHEbcCQY")
        second = verify(ROOT/"../target/lag/full-8q1eu2zk")
        require(first==read(ROOT/"evidence.json"),"saved evidence")
        require(second==read(ROOT/"repeat.json"),"second run")
        require(all(first[k]==second[k] for k in ("inputs","tests","altered")),"repeat")
        print("Two local runs verified. Three matching installed outcomes and 18 altered records checked per run.")

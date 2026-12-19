"""Verify the model, client tests and exact installed readouts for J19."""
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
SAVED = ROOT.parent/"target/operator-check-deP2PlNf"
MANIFEST = ROOT.parent/"target/exact/build/fees.manifest.json"
ORDER = {
    "fresh":"staged submitted credited swapping paying paid",
    "expired":"unfunded",
    "deposited":"staged submitted credited deposited claimed",
}
# State, recorded deposit, recorded payment, present wallet, staging and pool.
VALUES = {
    "staged":("pending",0,0,0,98,0),
    "submitted":("unknown",0,0,0,2,94),
    "credited":("pending",94,0,0,2,94),
    "swapping":("unknown",94,0,0,2,0),
    "paying":("unknown",94,0,0,2,0),
    "paid":("paid",94,89,0,2,0),
    "unfunded":("unfunded",0,0,100,0,0),
    "deposited":("deposited",94,0,0,2,94),
    "claimed":("deposited",94,0,92,2,0),
}


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(p):
    return sha256(p.read_bytes()).hexdigest()


def read(p):
    return json.loads(p.read_bytes())


def pin(p):
    return dict(path=str(p.resolve()),bytes=p.stat().st_size,sha256=digest(p))


def marker(lines,name):
    row, = [line[len(name)+1:] for line in lines if line.startswith(name+" ")]
    return json.loads(row)


def validate_report(d,inputs,pins,design):
    plan = tomllib.loads((ROOT/"proof/verification.toml").read_text())
    report = read(d/"report.json")
    require(report["implementation"]=="unresolved" and report["designOnly"] is design
            and report["status"]==("design-checked" if design else "checks-passed")
            and report["inputs"]==inputs and report["cliSha256"]==pins["cdk-rsx"],d)
    checks = plan["check"]
    require(len(checks)==18 and report["skipped"]==
            ([s["name"] for s in checks[13:]] if design else []),"check coverage")
    cmd = report["checks"][0]["command"]
    tlc = cmd[cmd.index("--tlc-jar")+1]
    require(digest(Path(cmd[0]))==pins["cdk-rsx"] and
            digest(Path(tlc))==pins["tla2tools-1.7.4.jar"],"toolchain")
    for step, event in zip(checks[:13] if design else checks,report["checks"],strict=True):
        name = step["name"]
        require(all(step[key]==event[key] for key in ("name","kind","claims")),name)
        subs = {"{cli}":cmd[0],"{tlc}":tlc,"{pocketic}":"/home/devbox/.local/bin/pocket-ic",
                "{out}":str(d/name),"{out}.json":str(d/(name+".json"))}
        require(event["command"]==[subs.get(x,x) for x in step["command"]],name+" command")
        if step["kind"]=="custom":
            require(event["status"]=="app-command-passed" and event["exitCode"]==0,name)
            continue
        path = d/name/"summary.json"
        s = read(path)
        config = step["command"]
        cfg = config[config.index("--config")+1] if "--config" in config else "proof/FeeView.cfg"
        require(s["target"]=="ic" and s["jarSha256"]==pins["tla2tools-1.7.4.jar"] and
                s["sourceSha256"]["FeeView.tla"]==inputs["proof/FeeView.tla"] and
                digest(path)==event["sha256"] and s["configSha256"]==inputs[cfg],name)
        if step["kind"]=="model":
            safety, *witness = s["results"]
            cases = [config[i+1] for i,x in enumerate(config) if x=="--witness"]
            require(s["status"]==event["status"]=="bounded" and event["exitCode"]==0 and
                    event["distinctStates"]==safety["distinctStates"]==198 and
                    safety["queuedAtExit"]==0 and len(cases)==14 and
                    cases==event["witnesses"]==[w["case"] for w in witness] and
                    all(w["outcome"]=="witness" and w["case"]==w["expectedViolation"] for w in witness),name)
        else:
            require(event["status"]=="fault-detected" and event["exitCode"]==1 and
                    s["status"]=="refuted" and s["counterexample"]["invariant"]=="SafeFeeView",name)
    return digest(d/"report.json")


def observation(mode,rows):
    expected = []
    for at in ORDER[mode].split():
        state,deposit,paid,wallet,staged,credit = VALUES[at]
        expected.append(dict(at=at,state=state,id="3",deposited=str(deposit),paid=str(paid),
                             wallet=str(wallet),staged=str(staged),credit=str(credit),fee="2"))
    require(rows==expected,mode+" custody")
    return rows


def verify(folder):
    pins = {}
    report = []
    require(digest(ROOT/"inputs.sha256")=="dd27bf8e99c6024a273822f59132de4d30c51c76ab7591dd2a94edb796666c16","inputs")
    for line in (ROOT/"inputs.sha256").read_text().splitlines():
        h,key = line.split("  ")
        p = ROOT/key
        require(digest(p)==h,key)
        report.append(key+": OK")
        pins[p.name]=h
    inputs = {}
    for item in tomllib.loads((ROOT/"proof/verification.toml").read_text())["inputs"]:
        path = ROOT/item
        for p in (path.rglob("*") if path.is_dir() else [path]):
            if p.is_file():
                inputs[str(p.relative_to(ROOT))] = digest(p)
    full = folder/"checked"
    design = validate_report(folder/"design",inputs,pins,True)
    check = validate_report(full,inputs,pins,False)
    require((full/"inputs.log").read_text().splitlines()==report,"dependencies")
    unit = (full/"unit.log").read_text()
    for label,count in {"pass":43,"tests":43,"fail":0,"cancelled":0,"skipped":0,"todo":0}.items():
        require(re.findall("^ℹ "+label+r" (\d+)$",unit,re.M)==[str(count)],label)
    original = read(ROOT/"../lag/evidence.json")["tests"]
    observations = {}
    rejected = 0
    for mode in ORDER:
        test = read(full/(mode+".json"))
        log = (full/(mode+".log")).read_text().splitlines()
        require(test["status"]=="PASS" and test["assertionsPassed"] is True and
                test["installedWasmSha256"]==pins["fees.wasm"] and
                test["pocketIc"]["sha256"]==pins["pocket-ic"] and
                test["artifact"]==pin(MANIFEST) and test["scenario"]==pin(ROOT/"scenario.mjs") and
                test["ticks"]["submitted"]>0 and test["ticks"]["asynchronous"]==test["ticks"]["completed"],mode)
        peers = dict(pool=pins["rangeswap.wasm"],registry=pins["registry.wasm"],
                     ledger=pins["rangeswap_ledger.wasm"],localFixtures=False)
        require(marker(log,"FEE_RECEIVER_PEERS")==peers and
                marker(log,"J19_LAG")==original[mode],mode+" peers and underlying receipts")
        entry = marker(log,"J19_OPERATOR")
        require(entry["mode"]==mode and entry["hash"]==pins["fees.wasm"],mode+" observer")
        rows = observation(mode,entry["checks"])
        observations[mode] = rows
        for i in range(len(rows)):
            for field in ("state","credit","deposited","paid"):
                bad = rows.copy()
                bad[i] = {**rows[i],field:"incorrect"}
                try:
                    observation(mode,bad)
                except ValueError:
                    rejected+=1
                else:
                    raise ValueError("altered observation accepted")
    records = {mode+ext:digest(full/(mode+ext)) for mode in ORDER for ext in (".json",".log")}
    return dict(inputs=inputs,design=design,checked=check,tests=observations,records=records,altered=rejected)


if __name__=="__main__":
    if len(sys.argv)==2:
        print(json.dumps(verify(Path(sys.argv[1]).resolve()),indent=2,sort_keys=True))
    else:
        require(verify(SAVED)==read(ROOT/"evidence.json"),"saved evidence")
        print("Checked 18 RSX tasks, 43 unit tests and 12 installed observations. Rejected 48 alterations.")

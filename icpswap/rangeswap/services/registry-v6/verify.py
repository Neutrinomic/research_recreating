"""Audit the local J18 registry evidence without running scenarios or accessing a replica."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[1]
SAVED = ROOT/"target"
EXACT = SAVED/"exact"
CHECKED = SAVED/"checked"
OLD = APP/"target/reg14-strict/final/build/registry.manifest.json"
NEW = EXACT/"build/registry.manifest.json"
WASM = "d90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2"
STATES = {"Events":88,"Pages":138}
def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def unique(items):
    require(len(dict(items)) == len(items), "duplicate JSON key")
    return dict(items)


def read(path):
    return json.loads(path.read_bytes(),object_pairs_hook=unique)


def same(a,b):
    return json.dumps(a,sort_keys=True,allow_nan=False)==json.dumps(b,sort_keys=True,allow_nan=False)


def pin(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def report(folder, plan, inputs, pins, design):
    path = folder / "report.json"
    r = read(path)
    require(r["inputs"] == inputs and r["cliSha256"] == pins["cdk-rsx"], "proof inputs")
    require(r["status"] == ("design-checked" if design else "checks-passed")
            and r["designOnly"] is design and r["implementation"] == "unresolved", path)
    checks = plan["check"]
    require(len(checks) in (22,37) and r["skipped"] == (
        [c["name"] for c in checks[22:]] if design else []), "omitted checks")
    cmd = r["checks"][0]["command"]
    tlc = cmd[cmd.index("--tlc-jar")+1]
    require(digest(Path(cmd[0])) == pins["cdk-rsx"] and
            digest(Path(tlc)) == pins["tla2tools-1.7.4.jar"], "model tools")
    for step, event in zip(checks[:22] if design else checks, r["checks"], strict=True):
        name = step["name"]
        require(all(step[key] == event[key] for key in ("name", "kind", "claims")), name)
        subs = {"{cli}": cmd[0], "{tlc}": tlc, "{pocketic}": "/home/devbox/.local/bin/pocket-ic",
                "{out}": str(folder/name), "{out}.json": str(folder/(name+".json"))}
        args = step["command"]
        require(event["command"] == [subs.get(x,x) for x in args], name+" command")
        if step["kind"] == "custom":
            require(event["status"] == "app-command-passed" and event["exitCode"] == 0, name)
            continue
        model = Path(args[args.index("--model")+1])
        cfg = args[args.index("--config")+1] if "--config" in args else str(model.with_suffix(".cfg"))
        module = model.stem
        summary = folder/name/"summary.json"
        s = read(summary)
        require(s["target"] == "ic" and s["module"] == module and
                s["jarSha256"] == pins["tla2tools-1.7.4.jar"] and
                s["sourceSha256"][model.name] == inputs[str(model)] and
                s["configSha256"] == inputs[cfg] and digest(summary) == event["sha256"]
                and event["report"] == str(summary) and event["operator"] == step["claims"][0], name)
        if module == "Pages":
            require({"ICRules","ICQuery","Rechain"} <= set(s["loadedModules"]), name+" imports")
        if step["kind"] == "model":
            safety, *witnesses = s["results"]
            cases = [args[i+1] for i,x in enumerate(args) if x == "--witness"]
            require(s["status"] == event["status"] == safety["outcome"] == "bounded" and
                    event["exitCode"] == 0 and safety["queuedAtExit"] == 0 and
                    event["distinctStates"] == safety["distinctStates"] == STATES[module] and
                    len(cases) == (9 if module == "Events" else 7) and
                    cases == event["witnesses"] == [w["case"] for w in witnesses] and
                    all(w["outcome"] == "witness" and w["case"] == w["expectedViolation"]
                        for w in witnesses), name)
        else:
            require(event["status"] == "fault-detected" and event["exitCode"] == 1 and
                    s["status"] == "refuted" and s["counterexample"] == event["counterexample"] and
                    s["counterexample"]["invariant"] == step["violation"] and
                    s["counterexample"]["actions"] and not s["counterexample"]["initial"], name)
    return digest(path)



def trusted_script(file, expected):
    require(digest(file) == expected, file)
    return runpy.run_path(str(file))


def archive():
    # The V5 archive verifier streams nested exact-source archives, including
    # their path labels and contents. It does not import any archived file.
    audit = trusted_script(ROOT.parent/"registry14/registry-archive/verify.py",
        "3289323caf6197e711f5feb9cddbbbd61717042ec2871b8c73d50977f316b1af")
    stages = trusted_script(ROOT/"stage.py","b07ea95b2f8a267b42222b8e7be4facb26ce77fda182e843bd29d40b218443fd")
    require(digest(NEW) == "151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a",
            "final V6 manifest")
    files, shared = stages["inputs"]()
    stages["boundary"](files,shared)
    manifest = read(NEW)
    outputs = {Path(r["path"]):r for r in manifest["outputs"]}
    require(len(outputs)==len(manifest["outputs"])==19 and manifest["wasmSha256"]==WASM,"outputs")
    for p,r in outputs.items():
        require(p.parent==NEW.parent and r==audit["file_record"](p),p)
    a = audit["image"](OLD.parent, audit["V5_MANIFEST"], audit["V5_WASM"])
    b, text = audit["archive_sources"](NEW.parent,manifest)
    require(manifest["sources"]==read(NEW.parent/"registry.source-before.json"),"source list")
    require(len(b)==709 and all(b[Path(row["path"])]==row for row in a.files.values()),"V5 archive")
    require(audit["layout"](a.memory)==audit["layout"](read(NEW.parent/"registry.memory.json")),
            "KEEP boundary, platform, raw methods and memory")
    label = APP/"services/registry"
    src = label/"src"
    base = {p for p in a.sources if p.is_relative_to(src)}
    require({p for p in b if p.is_relative_to(src)} == base|{
        src/"book/activity.rs",src/"book/activity_tests.rs"}, "added Rust files")
    delta = {p for p in base if a.sources[p]!=b[p]}
    key = "src/book/mod.rs"
    require(delta=={label/key} and text[key].replace("mod activity;\n","",1)==a.text[key],
            "sole historical edit is a module declaration")
    pre = read(EXACT/"preflight.log")
    require(pre["status"]=="compiler-policy-match" and pre["baseline"]==read(EXACT/"prior.verify")
            ==read(EXACT/"prior.after")==read(OLD.parent.parent/"candidate.verify")
            and pre["candidate"]==dict(pre["baseline"],manifest=str(NEW),wasm_sha256=WASM)
            ==read(EXACT/"verified.log") and pre==read(CHECKED/"compiled.log")
            ==read(SAVED/"stage-checked.log"),"preflight")
    return pre, dict(outputs=len(outputs),sources=len(b),priorSources=len(a.sources),
        old=pin(OLD),new=pin(NEW),publicMethods=60,preserved=59,addedQuery="manager_log",
        bytes=[a.files["wasm"]["bytes"],outputs[NEW.parent/"registry.wasm"]["bytes"]])


def proof():
    pins = {}
    manifest = ROOT/"proof/inputs.sha256"
    require(digest(manifest) == "1ede333f0f0afd24e61c771e637454f8fd55a0696223ace0ca60228c00e0d418",
            "dependency list")
    files = []
    for line in manifest.read_text().splitlines():
        h,key = line.split("  ")
        p = ROOT/key
        require(digest(p) == h,key)
        pins[p.name] = h
        files.append(key+": OK")
    require((CHECKED/"pins.log").read_text().splitlines() == files,"checked paths")
    config = ROOT/"proof/verification.toml"
    require(digest(config) == "d2922e1c48270d1b175c18b24b0ce8bcc6f68923fff993cb01d02a58957423fe",
            "plan")
    plan = tomllib.loads(config.read_text())
    inputs = {}
    for key in plan["inputs"]:
        path = ROOT/key
        for p in path.rglob("*") if path.is_dir() else [path]:
            if p.is_file():
                inputs[str(p.relative_to(ROOT))] = digest(p)
    reports = {kind:report(SAVED/kind, plan, inputs, pins, kind=="design")
               for kind in ("design","checked")}
    first = SAVED/"initial/report.json"
    require(digest(first)=="6c9f4c5172bdee0a44c1f9935a41fcea909dafffdd85918fdac92e94d7e66b62",
            "before implementation")
    earlier = read(first)["inputs"]
    require(all(v==inputs[k] for k,v in earlier.items() if k not in (
        "proof/verification.toml","src/book/mod.rs")) and
        earlier["src/book/mod.rs"]==digest(ROOT.parent/"registry/src/book/mod.rs"), "first models")
    reports["initial"]=report(first.parent,{"check":plan["check"][:22]},earlier,pins,True)
    require((CHECKED/"bounds.log").read_text().strip()==
            "Safe ranges and progress. Witnessed u16 crossing, short last page and off-by-one control.",
            "Z3 bounds")
    native = (CHECKED/"native.log").read_text()
    prior = (SAVED/"prior.log").read_text()
    def cases(log,n):
        rows = re.findall(r"^test (\S+) \.\.\. ok$",log,re.M)
        require(len(set(rows))==len(rows)==n and
            f"ok. {n} passed; 0 failed; 0 ignored; 0 measured; 0 filtered out" in log,"native tests")
        return set(rows)
    new = cases(native,58)-cases(prior,54)
    require(len(new)==4 and all(k.startswith("book::activity::tests::") for k in new),"native delta")
    unit = (SAVED/"unit.log").read_text()
    for label,n in (("pass",73),("tests",73),("fail",0),("skipped",0),("cancelled",0),("todo",0)):
        require(re.findall("^ℹ "+label+r" (\d+)$",unit,re.M) == [str(n)],label)
    return plan, pins, dict(reports=reports,states=STATES,witnesses=16,faults=20,checks=37,
        native=58,reader=73,implementation="unresolved")


def expected(pre, pins):
    return dict(
        exits=dict(revision=["40","42"],ordinary=19,maxRequest=str(2**64-1),tickets=["13","19"],
                   pending=["withdraw","exit"],blocks=["7","8"],unchangedHeight="9",stale=True),
        prices=dict(revision=["20","22"],price=["3","5"],fee=["2","3"],issuedTickets=["2","7"],
                    returnedLink="7",credited="8",block="6",unchangedHeight="7",stale=True),
        treasury=dict(prior=pre["baseline"]["wasm_sha256"],current=WASM,market=pins["rangeswap.wasm"],
                      ledger=pins["rangeswap_ledger.wasm"],denied=7,before="32",after="33",
                      created=3,existing=1,gross="3",block="7",credit="13",net="1"),
        window=dict(wasm=WASM,first="16",end="5016",recent=5000,calls=625,
                    maxBytes=1412,retained=5016,free="8",unchanged="8"),
        controls=dict(revision="79",batches=30,results=[True,False,True]),
        review=dict(revision=["40","42"],queries=dict(before=5,owner=1,switch=1,interrupted=2,
                    after=6,tail=2),pending=["withdraw","exit"],paid=["withdraw","exit"],
                    blocks=["7","8"],refused="refused",owner="unauthorized",signer="changed",
                    interrupted="stale",partial=False,tailComplete=False,unchangedHeight="9"),
        spend=dict(calls=17,before=[["admission","pending",None]],
                   after=[["admission","done",None],["confirmed","done","7"]],balance="13"))


def observations(name, log, expect):
    marks={}
    for line in log.splitlines():
        if line.startswith("MANAGER_"):
            tag, raw = line.split(" ",1)
            key=tag[8:].lower()
            require(key not in marks,tag)
            marks[key]=json.loads(raw,object_pairs_hook=unique)
    needed = {name:expect[name]} if name in expect else {}
    if name=="review":
        needed["exits"]=expect["exits"]
    if name=="spend":
        needed["treasury"]=expect["treasury"]
    require(same(marks,needed),name+" checkpoints")
    return marks


def installed(data, name, ticks, scenario, pre, pic):
    require(data["status"]=="PASS" and same(data["scenario"],pin(scenario)) and
            same(data["pocketIc"],pic) and
            same(data["ticks"],dict(submitted=ticks,asynchronous=0,completed=0)),name)
    if name in ("manager","manager-repeat","window","controls","continuity","controller-race","exit-race"):
        require(same(data["artifact"],pin(NEW)) and data["assertionsPassed"] is True and
                "stages" not in data and data["installedWasmSha256"]==WASM,name)
    else:
        stage, = data["stages"]
        require(same(data["baseline"],pin(OLD)) and stage["verified"] is True and
                same(stage["step"],1) and same(stage["candidate"],pin(NEW)) and
                same(stage["preflight"],pre) and isinstance(stage["check"],str) and
                len(stage["check"])>50,name)


def scenarios(plan,pre,pins):
    pic=pin(Path("/home/devbox/.local/bin/pocket-ic"))
    require(pic["sha256"]==pins["pocket-ic"],"PocketIC")
    expect=expected(pre,pins)
    files={}
    for check in plan["check"][28:]:
        args=check["command"]
        files[check["name"]]=(ROOT/args[args.index("--scenario")+1]).resolve()
    files.update(review=ROOT/"review/scenario.mjs",spend=ROOT/"review/treasury.mjs")
    ticks={"exits":124,"prices":80,"treasury":123,"keep":168,"window":5055,"controls":572,
           "continuity":192,"controller-race":142,"exit-race":102,"review":124,"spend":123}
    require(files.keys()==ticks.keys(),"scenario inventory")
    reports={}
    for name,file in files.items():
        folder=SAVED if name in ("review","spend") else CHECKED
        path, log = folder/(name+".json"),folder/(name+".log")
        data=read(path)
        installed(data,name,ticks[name],file,pre,pic)
        lines=log.read_text()
        observations(name,lines,expect)
        require(lines.rstrip().endswith("passed. Report: "+str(path)),name+" report path")
        reports[name]=dict(report=digest(path),log=digest(log))
    return dict(reports=reports,checkpoints=expect),files,pic


def controls(pre,pins,files,pic):
    failures=[]
    def reject(label,f):
        try:
            f()
        except ValueError:
            failures.append(label)
            return
        raise ValueError("accepted changed evidence "+label)
    for name,keys,value in [
        ("window",["installedWasmSha256"],pre["baseline"]["wasm_sha256"]),
        ("window",["assertionsPassed"],1), ("controls",["ticks","completed"],1),
        ("exits",["pocketIc","sha256"],"wrong"), ("exits",["scenario","bytes"],2),
        ("prices",["baseline","sha256"],digest(NEW)), ("keep",["stages",0,"verified"],False),
        ("treasury",["stages",0,"preflight","candidate","wasm_sha256"],"wrong")]:
        d=read(CHECKED/(name+".json"))
        turns=d["ticks"]["submitted"]
        field=d
        for k in keys[:-1]:
            field=field[k]
        field[keys[-1]]=value
        reject(name+"/"+str(keys[-1]),lambda:installed(d,name,turns,files[name],pre,pic))
    expect=expected(pre,pins)
    for name,key,value in [
        ("window","recent",4999),("window","retained",5000),("controls","results",[1,0,1]),
        ("exits","unchangedHeight","10"),("prices","credited","9"),("treasury","denied",6),
        ("review","partial",True),("spend","after",[["confirmed","done","0"]])]:
        marks=deepcopy(expect[name])
        marks[key]=value
        line="MANAGER_"+name.upper()+" "+json.dumps(marks)
        if name in ("review","spend"):
            related="exits" if name=="review" else "treasury"
            line+="\nMANAGER_"+related.upper()+" "+json.dumps(expect[related])
        reject(name+"/"+key,lambda:observations(name,line,expect))
    return failures


def manager(pic):
    source = Path("/tmp/icpswap-research.gI7CAjfA/icpswap-v3-service/src/PasscodeManager.mo")
    require(digest(source)=="176bd5f21643a259e3ac099f6a36170eaa69d6077f2773e5314433d4f7cd3147",
            "upstream manager")
    methods = re.findall(r"^    public (shared|query)(?: \(\{ caller \}\))? func (\w+)\(",
                         source.read_text(),re.M)
    mapping = {
        "deposit":"move_funds","depositFrom":"move_funds","withdraw":"move_funds",
        "requestPasscode":"issue","destoryPasscode":"return_code",
        "transferValidate":"transfer_validate","transfer":"transfer_surplus",
        "getCycleInfo":"service_info","balanceOf":"wallet","balances":"balances",
        "metadata":"metadata","getLogs":"manager_log","getVersion":"service_info",
    }
    require([name for _,name in methods]==list(mapping),"all manager methods in source order")
    modes={r["name"]:r["mode"] for r in read(NEW.parent/"registry.wire.json")["methods"]}
    for kind,name in methods:
        expected = "query" if kind=="query" or name=="getCycleInfo" else "update"
        require(modes[mapping[name]]==expected,name)
    scenario=ROOT/"review/manager.mjs"
    require(digest(scenario)=="f41f58b5215d984f0a8802a6dc78114e0cde9748d04e734be3101c391a7b7cff",
            scenario)
    observations = dict(revision="34",owners=2,blocks=["1","2","4","6","7"],
        confirms=dict(stage=1,pull=2,withdraw=1,treasury=1),refusals=1,free="13",
        backing="13",refunds="9",earned="3",paid="3",tip="8",net="1")
    reports={}
    for name in ("manager","manager-repeat"):
        path=SAVED/(name+".json")
        installed(read(path),name,115,scenario,None,pic)
        data=SAVED/(name+".log")
        lines=data.read_text().splitlines()
        require(len(lines)==3 and lines[0].endswith("cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b")
                and lines[1].startswith("MANAGER_COMPARE ") and same(
                    json.loads(lines[1].split(" ",1)[1],object_pairs_hook=unique),observations)
                and lines[2]=="Local fresh-install test passed. Report: "+str(path),name)
        reports[name]=dict(report=digest(path),log=digest(data))
    require(reports["manager"]["report"]==reports["manager-repeat"]["report"],"two fresh managers")
    return dict(observed=observations,reports=reports,upstream=pin(source),paths=mapping)


def regression():
    r=trusted_script(ROOT/"regress.py","d9842b699d1d1f85a218131c0f746a43e606ffea322ecb3082f996a6532a0eb3")
    result=r["replay"](*r["prepare"]()[1:])
    require(same(read(SAVED/"regression.json"),result) and result["wasm"]==WASM,"prior matrix")
    ledger=ROOT/"registered/evidence.json"
    require(digest(ledger)=="06c73c6ddc3a7d55bb93cb221781e52ab43ebc0c3699fb1dca6c876e08d0ff56",
            "registered report")
    script=trusted_script(ROOT/"registered/verify.py",
        "93aea70d7a7fb588c8d93d9d190123468bb9b367782e065f4e30750246af1900")
    from types import SimpleNamespace
    import contextlib
    with contextlib.redirect_stdout(sys.stderr):
        script["main"](SimpleNamespace(prepare=False,capture=False,run=False))
    for folder in ("test","review"):
        require((ROOT/folder/"node_modules").resolve(strict=True)==ROOT.parent/"registry/test/node_modules",
                "dependency path "+folder)
    market=trusted_script(ROOT/"market/verify.py",
        "1eee84cc2da268ea3ce4730792ddcc7a1a508cc7be0d1b3a786d147939bcfa20")
    peers,templates=market["inputs"]()
    market["check"](market["RECORDS"],templates)
    require(peers["registry"]["wasm"]==WASM,"market registry")
    integrated=dict(images=peers,report=market["REPORT"],
        logs={name:digest(market["RECORDS"]/(name+".log")) for name in templates})
    return dict(matrix=digest(SAVED/"regression.json"),fresh=result["fresh"],selfKeep=result["selfKeep"],
                integrated=integrated,
                registered=digest(ledger),registeredCases=5,repeats=5)


def verify():
    plan,pins,models=proof()
    pre,images=archive()
    campaign,files,pic=scenarios(plan,pre,pins)
    return dict(scope="Local registry V6. No deployment clearance.",images=images,checks=models,
        installed=campaign,manager=manager(pic),rejected=controls(pre,pins,files,pic),regression=regression(),
        review={p.name:digest(p) for p in sorted((ROOT/"review").glob("*.mjs"))})


if __name__=="__main__":
    result=verify()
    saved=json.dumps(result,sort_keys=True,indent=2,allow_nan=False)+"\n"
    if sys.argv[1:]==["--json"]:
        print(saved,end="")
    elif len(sys.argv)==1:
        require((ROOT/"evidence.json").read_text()==saved,"summary")
        print("PASS exact sources, historical clients, bounded models, reader, upgrades and ledger evidence")
    else:
        raise SystemExit("use verify.py [--json]")

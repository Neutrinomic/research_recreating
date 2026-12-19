"""Bind the regression plan and new bounded checks to the exact V5 source archive.

Read local proof reports and compiler outputs. Never execute archived commands.
"""
from collections import Counter
from hashlib import sha256
from pathlib import Path
import json
import re
import runpy

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
REG=APP/"services/registry"
AREA=APP/"target/reg14-strict"
MODEL=APP/"verification/rotation14"
READER=REG/"tools/recheck_archive.py"
PRE="886206bb3720331d75a1fad0bf94539a8b872cae1a34ddd67701ff3eac3ebc16"
POST="34e4b449ab2e81b58a8abe582c2777b063fe5ddcdf61b5c98225d1ebd260331b"
TRACE="3a2fa00d4cdb4fc0bfbe745fb07280b5a55be75cab0349e0728187c745b4fd49"
PLAN="2272ccd306ce63bdfdc54976e686ad561821ecc4ad5fe940918c19bd891fe038"
MANIFEST="4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1"
WASM="be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch or missing evidence for {label}")


def digest(path):
    require(path.is_file() and not path.is_symlink(),path)
    h=sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):
            h.update(chunk)
    return h.hexdigest()


def read(path, pin=None):
    if pin:
        require(digest(path)==pin,path)
    return json.loads(path.read_bytes())


def reports(root, pin, design):
    data=read(root/"report.json",pin)
    require(data["status"]==("design-checked" if design else "checks-passed") and data["designOnly"]==design,root)
    checked={}
    for row in data["checks"]:
        name=row["name"]
        require(name not in checked,name)
        if "report" in row:
            path=Path(row["report"])
            require(path.resolve().is_relative_to(root) and digest(path)==row["sha256"],name)
        checked[name]=row
    return data,checked

def new_model():
    first, design=reports(MODEL/"target/design",PRE,True)
    base=MODEL/"target/checked-tests"
    data, checks=reports(base,POST,False)
    require(set(design)=={k for k,r in checks.items() if r["kind"] in {"model","control"}},"design coverage")
    for k,row in design.items():
        new=checks[k]
        # The plan gained custom checks after design. Every original model command,
        # result and controlled failure must be identical except for the run path.
        normalized=json.dumps(row,sort_keys=True).replace("/target/design/","/target/checked-tests/")
        require(normalized==json.dumps(new,sort_keys=True),k)
    require(len(design)==12 and len(checks)==15 and checks["rotate"]["distinctStates"]==2040 and
            len(checks["rotate"]["witnesses"])==10 and checks["rotate"]["status"]=="bounded","model")
    require(sum(c["status"]=="fault-detected" for c in checks.values())==11,"controls")
    require({k for k,c in checks.items() if c["status"]=="app-command-passed"}==
            {"pins","arithmetic","release-graph"},"extra checks")
    for report in (first,data):
        for file,pin in report["inputs"].items():
            source=MODEL/file
            if report is first and file=="proof/verification.toml":
                source=HERE/"design-plan.toml"
            require(digest(source)==pin,file)
    pins={}
    for file in ("artifacts.sha256","sources.sha256"):
        for line in (MODEL/file).read_text().splitlines():
            pin,name=line.split("  ",1)
            path=(MODEL/name).resolve()
            require(path.is_relative_to(APP) and digest(path)==pin and path not in pins,name)
            pins[path]=pin
    require(len(pins)==47,"build and graph pins")
    require(len((base/"pins.log").read_text().splitlines())==47,"pin checks")
    for name in ("arithmetic","release-graph"):
        require(digest(base/(name+".log"))==digest(MODEL/"target/checked"/(name+".log")),name)
    return dict(design=PRE,checked=POST,states=2040,witnesses=10,controls=11,
                inputs=len(pins),logs={name:digest(base/(name+".log"))
                                     for name in ["pins","arithmetic","release-graph"]},
                implementation=data["implementation"])


def regression():
    run=AREA/"regression/run"
    require(digest(READER)=="9e326777c33562bbb116370b060efc773159d4770f059c057c86f1eba33ddc10",READER)
    detail=runpy.run_path(str(READER))["validate"](run, PLAN)
    data,checks=reports(run,PLAN,False)
    require(len(checks)==120 and detail["scenarios"]==30,"registry coverage")
    require(len(data["inputs"])==len(set(data["inputs"])) and data["inputs"]["src/book/guarded13.trace"]==TRACE,TRACE)
    exact=AREA/"final/build"
    image=read(exact/"registry.manifest.json",MANIFEST)
    require(image["wasmSha256"]==digest(exact/"registry.wasm")==WASM,"KEEP image")
    bound={Path(row["path"]):row["sha256"] for row in image["sources"]}
    for name,pin in data["inputs"].items():
        require(bound[REG/name]==pin and digest(REG/name)==pin,name)
    require(digest(exact/"registry.wire.json")==digest(run/"build/registry.wire.json"),"Wire API")
    require(not data["skipped"] and data["implementation"]=="unresolved","proof limits")
    for row in checks.values():
        if row["kind"]=="installed":
            result=read(Path(row["report"]))
            require(result["pocketIc"]["sha256"]=="9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",row["name"])
            path=Path(result["scenario"]["path"])
            require(path.is_relative_to(REG/"test") and result["scenario"]["sha256"]==bound[path],path)
        elif row["kind"]=="model":
            require(row["status"]=="bounded",row["name"])
        elif row["kind"]=="control":
            require(row["status"]=="fault-detected",row["name"])
    native=(run/"native.log").read_text()
    require(re.search(r"^test result: ok\. 54 passed; 0 failed; 0 ignored;",native,re.M),"native result")
    for case in ("guarded13_admits_the_fifth_upgrade_only_on_the_original_approved_chain",
                 "build14_checks_every_post_enrollment_deployment_on_all_fifteen_paths"):
        require(f"::{case} ... ok" in native,case)
    captures=[]
    for name in ("capture","replay"):
        root=Path((HERE/"target"/(name+".log")).read_text().splitlines()[0])
        require(root.parent==HERE/"target" and digest(root/"guarded13.trace")==TRACE,root)
        captures.append(root)
    require(captures[0]!=captures[1],"independent captures")
    return dict(detail,native=digest(run/"native.log"),nativePassed=54,fixture=TRACE,
                verifiedPrefixes=42,kinds=dict(Counter(r["kind"] for r in checks.values())),
                keepManifest=MANIFEST,keepWasm=WASM,implementation=data["implementation"])


if __name__=="__main__":
    print(json.dumps(dict(rotation=new_model(),regression=regression()),sort_keys=True,indent=2))

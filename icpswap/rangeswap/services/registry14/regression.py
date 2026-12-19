"""Exercise the 30 existing installed checks on the strict KEEP binary on local PocketIC.

The archived plan selects the reviewed scenarios. No command line is evaluated.
"""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import argparse
import json
import os
import subprocess

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
ROOT=APP/"target/reg14-strict"
OLD=ROOT/"regression/run"
REG=APP/"services/registry"
IMAGE=ROOT/"final/build/registry.manifest.json"
CLI=Path("/home/devbox/.local/bin/cdk-rsx")
PIC=CLI.with_name("pocket-ic")
NODE=Path("/run/current-system/sw/bin/node")
PLAN="2272ccd306ce63bdfdc54976e686ad561821ecc4ad5fe940918c19bd891fe038"
MANIFEST="4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1"
WASM="be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch or missing evidence for {label}")


def digest(p):
    return sha256(p.read_bytes()).hexdigest()


def read(p,pin):
    raw=p.read_bytes()
    require(sha256(raw).hexdigest()==pin,p)
    return json.loads(raw)


def prepare():
    plan=read(OLD/"report.json",PLAN)
    manifest=read(IMAGE,MANIFEST)
    require(manifest["wasmSha256"]==digest(IMAGE.with_name("registry.wasm"))==WASM,"KEEP")
    require(digest(CLI)==plan["cliSha256"],CLI)
    require(digest(PIC)=="9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",PIC)
    require(digest(NODE)=="8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",NODE)
    reviewed={Path(x["path"]):x["sha256"] for x in manifest["sources"]}
    for p,pin in plan["inputs"].items():
        require(reviewed[REG/p]==digest(REG/p)==pin,p)
    checked={}
    for row in plan["checks"]:
        if row["kind"]!="installed":
            continue
        name=row["name"]
        old=read(OLD/(name+".json"),row["sha256"])
        path=Path(old["scenario"]["path"])
        require(path.parent==REG/"test" and reviewed[path]==old["scenario"]["sha256"] and old["status"]=="PASS",name)
        if "stages" in old:
            require(len(old["stages"])==1 and old["stages"][0]["verified"] is True,name)
        else:
            require(old["assertionsPassed"] is True,name)
        checked[name]=(path,old)
    require(len(checked)==30 and sum("stages" in r for _,r in checked.values())==3,"coverage")
    return checked


def exercise(out,cases):
    env=dict(PATH="/run/current-system/sw/bin",POCKET_IC_BIN=str(PIC),POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib",
             HOME=str(Path.home()),CARGO_NET_OFFLINE="true",npm_config_offline="true")
    for key,path in (("POOL_DIR","candidate9"),("POOL_FRESH_DIR","candidate10"),("POOL_SUCCESSOR_DIR","upgrade910")):
        env["RANGESWAP_"+key]=str(APP/"target"/path)
    for n in ("11","12","13"):
        env["RANGESWAP_C"+n]=str(APP/"target"/("candidate"+n))
    for n in ("1011","911","1112","101112","91112","1213","111213","10111213","9111213"):
        env["RANGESWAP_U"+n]=str(APP/"target"/("upgrade"+n))
    out.mkdir()
    def one(name):
        scenario,old=cases[name]
        operation=(["upgrade","rehearse","--baseline",IMAGE,"--candidate",IMAGE] if "stages" in old
                   else ["test","--artifact",IMAGE])
        with (out/(name+".log")).open("xb") as stream:
            subprocess.run([CLI,*operation,"--scenario",scenario,"--pocket-ic",PIC,"--output",out/(name+".json")],
                           cwd=REG,stdout=stream,stderr=subprocess.STDOUT,env=env,check=True)
    with ThreadPoolExecutor(max_workers=4) as threads:
        list(threads.map(one,cases))


def check(out,cases):
    identity=dict(path=str(IMAGE),sha256=MANIFEST,bytes=IMAGE.stat().st_size)
    data=dict(manifest=MANIFEST,wasm=WASM,previousPlan=PLAN,reports={})
    for name,(_,expected) in cases.items():
        p=out/(name+".json")
        report=json.loads(p.read_bytes())
        if "stages" in expected:
            expected["baseline"]=identity
            stage=expected["stages"][0]
            stage["candidate"]=identity
            for key in ("baseline","candidate"):
                stage["preflight"][key]=dict(compiler=dict(scope="compiler/wasm64-unknown-unknown",
                    raw="3719e18494b6967cd5c64ea6a668e63c9f2ebeadb3afe8c0235fb6f5df7b2932",
                    identity="3719e18494b6967cd5c64ea6a668e63c9f2ebeadb3afe8c0235fb6f5df7b2932"),
                    manifest=str(IMAGE),wasm_sha256=WASM)
        else:
            expected["artifact"]=identity
            expected["installedWasmSha256"]=WASM
        require(report==expected,name)
        data["reports"][name]=digest(p)
    return data


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--run",metavar="NEW_DIRECTORY",help="new output name below services/registry14/target")
    args=parser.parse_args()
    name=args.run if args.run is not None else "exact"
    require(name and name.isascii() and name.isalnum(),"directory name")
    out=HERE/"target"/name
    cases=prepare()
    if args.run:
        exercise(out,cases)
    print(json.dumps(check(out,cases),indent=2,sort_keys=True))

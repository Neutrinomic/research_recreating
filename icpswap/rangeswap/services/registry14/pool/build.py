"""Prepare one additional local pool KEEP image using its original compiler path."""
from hashlib import sha256
from pathlib import Path
import argparse
import json
import os
import runpy
import shutil
import signal
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
APP=HERE.parents[2]
OUT=APP/"target"
COMMON=HERE.parents[1]/"owner-activity/build_local.py"
PAIRS={
    "upgrade1213":(12,"a8d4d1fbd8d87b6651f22ff0086de629a9120dea3251b4d6365b4a37fada3764"),
    "upgrade111213":(11,"6babb68f3bdff969139389f04e31618297455a286063cc93585e7ff1dc5a32c7"),
    "upgrade10111213":(10,"262895931be653b1aae2ef4841be1b40fde93b90fb709127930ce8eae8855f74"),
    "upgrade9111213":(9,"644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0"),
}
FRESH=OUT/"candidate14/rangeswap.manifest.json"


def require(ok, label):
    if not ok:
        raise ValueError(label)


def build(name):
    require(sha256(COMMON.read_bytes()).hexdigest()=="0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05",COMMON)
    util=runpy.run_path(str(COMMON))
    digest,identity,exchange=(util[k] for k in ("digest","identity","exchange"))
    base=OUT/name/"rangeswap.manifest.json"
    target=OUT/(name+"14")
    candidate=target/base.name
    depth,pin=PAIRS[name]
    original=OUT/("src-candidate"+str(depth))
    require(digest(base)==pin and not target.exists(),name)
    require(original.resolve()==original and original.is_dir(),original)
    require(digest(FRESH)=="98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a",FRESH)
    def sources(image,root):
        return {Path(v["path"]).relative_to(root):v["sha256"]
                for v in json.loads(image.read_bytes())["sources"] if Path(v["path"]).is_relative_to(root)}
    reference=util["validate"]()
    require(sources(base,original)==reference,"unexpected build 13 input")
    before=identity(original)
    previous=digest(original/"Cargo.toml")
    stage=Path(tempfile.mkdtemp(prefix=name+"-",dir=HERE.parent/"target"))
    print(stage,flush=True)
    copy=stage/"candidate"
    for src in [*reference,Path("src/book/owner_activity.rs")]:
        dest=copy/src
        dest.parent.mkdir(parents=True,exist_ok=True)
        origin=APP if str(src) in util["CHANGES"] else util["ORIGINAL"]
        shutil.copyfile(origin/src,dest)
    intended=sources(FRESH,util["ORIGINAL"])
    require({p.relative_to(copy):digest(p) for p in copy.rglob("*") if p.is_file()}==intended,"successor source set")
    def run(label,*args):
        env={**os.environ,"CARGO_NET_OFFLINE":"true","CARGO_BUILD_JOBS":"14","CARGO_TARGET_DIR":str(original/"target")}
        with (stage/(label+".log")).open("x") as log:
            subprocess.run(["cdk-rsx",*args],cwd=original,env=env,stdout=log,stderr=subprocess.STDOUT,check=True)
    signals=signal.SIGINT,signal.SIGTERM,signal.SIGHUP
    for sig in signals:
        signal.signal(sig,util["stop"])
    try:
        exchange(original,copy)
        args=["build","--offline","--locked","--name","rangeswap","--archive-sources"]
        for file in util["EXTRAS"]:
            args+=["--source-file",file]
        run("keep",*args,"--upgrade-from",str(base),"--out-dir",str(target))
        require(sources(candidate,original)==intended,"compiled program")
        run("verified-keep","verify",str(candidate))
        run("preflight","upgrade","preflight","--baseline",str(base),"--candidate",str(candidate))
        receipt=json.loads((stage/"preflight.log").read_text())
        require(receipt["status"]=="compiler-policy-match","compiler check")
        print(digest(candidate),digest(target/"rangeswap.wasm"),flush=True)
    finally:
        for sig in signals:
            signal.signal(sig,signal.SIG_IGN)
        if identity(copy)==before:
            exchange(original,copy)
        require(identity(original)==before and digest(original/"Cargo.toml")==previous,"restore")
        print("original restored",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("predecessor",choices=PAIRS)
    build(parser.parse_args().predecessor)

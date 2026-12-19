"""Generate a third disposable pressure image. Keep the two releases unmodified."""
from pathlib import Path
import hashlib
import json
import os
import runpy
import shutil
import signal
import subprocess
import tempfile
import tomllib

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
CACHE=APP/"target/index"
BASE=CACHE/"catalog-growth-v2-measurement"
CANDIDATE=CACHE/"catalog-growth-v2/build/catalog.manifest.json"
OUT=CACHE/"catalog-growth-v2-pressure"
SRC=CACHE/"catalog-growth-v2-pressure-sources"
SEED=HERE/"pressure/positions_seed.rs"
COMMON=HERE.parent/"owner-activity/build_local.py"


def require(ok, label):
    if not ok:
        raise ValueError(label)


def build():
    require(hashlib.sha256(COMMON.read_bytes()).hexdigest()=="0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05",COMMON)
    helper=runpy.run_path(str(COMMON))
    digest,identity,exchange=(helper[k] for k in ("digest","identity","exchange"))
    orig=BASE/"catalog.manifest.json"
    require(CACHE.resolve()==CACHE and digest(orig)=="ddac42a6bb06a785fc1d7eb651ff2c86438a1cac5d16ebdbfcb8f738ec5bc872",orig)
    require(digest(CANDIDATE)=="86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a",CANDIDATE)
    require(digest(SEED)=="6ca3268e7ed6a457c4696030d8d8ec49162bc49f8c0b68a932d10542a9bce0d5",SEED)
    stage=Path(tempfile.mkdtemp(prefix="pressure-",dir=HERE/"target"))
    print(stage,flush=True)
    require(not OUT.exists() and not SRC.exists(),"fresh pressure paths")
    cwd=SRC/"services/index"
    old=BASE.with_name(BASE.name+"-sources")
    for item in json.loads(orig.read_bytes())["sources"]:
        name=Path(item["path"])
        if name.is_relative_to(old):
            require(digest(name)==item["sha256"],name)
            dest=SRC/name.relative_to(old)
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(name,dest)
    shutil.copyfile(SEED,cwd/"test/positions_seed.rs")
    with (cwd/"src/lib.rs").open("a") as f:
        f.write('\n#[path = "../test/positions_seed.rs"]\nmod positions_seed;\n')
    plan=cwd/"proof/verification.toml"
    require(digest(plan)=="6b43663ddbccde977d29a557d37e7c9f227ccc94c7619ecd114ce1ab178147be",plan)
    cmd=next(c["command"] for c in tomllib.loads(plan.read_text())["check"] if c["name"]=="build")
    extras=[cmd[i+1] for i,v in enumerate(cmd) if v=="--source-file"]
    args=["build","--offline","--locked","--name","catalog","--archive-sources"]
    for file in extras+["test/positions_seed.rs"]:
        args+=["--source-file",file]
    def run(label,*command):
        print(label,flush=True)
        with (stage/label).open("x") as stream:
            subprocess.run(["cdk-rsx",*command],cwd=cwd,stdout=stream,stderr=subprocess.STDOUT,check=True,
                           env={**os.environ,"CARGO_NET_OFFLINE":"true","CARGO_TARGET_DIR":str(CACHE),
                                "CARGO_BUILD_BUILD_DIR":str(stage/"fresh")})
    run("seed.verify","verify",str(orig))
    run("candidate.verify","verify",str(CANDIDATE))
    parts=["release","wasm64-unknown-unknown",".cdk-rsx-compat-aliases",".rustc_info.json","cdk-rsx-wire-descriptor"]
    before={n:identity(CACHE/n) for n in parts}
    for n in parts:
        src=CACHE/n
        require(src.resolve()==src,src)
        if src.is_dir():
            (stage/n).mkdir()
        else:
            shutil.copy2(src,stage/n)
    signals=signal.SIGINT,signal.SIGTERM,signal.SIGHUP
    for sig in signals:
        signal.signal(sig,helper["stop"])
    image=OUT/"catalog.manifest.json"
    try:
        for n in parts:
            exchange(CACHE/n,stage/n)
        run("build.log",*args,"--out-dir",str(OUT))
        run("fixture.verify","verify",str(image))
        run("preflight.log","upgrade","preflight","--baseline",str(image),"--candidate",str(CANDIDATE))
        require(json.loads((stage/"preflight.log").read_bytes())["status"]=="compiler-policy-match","policy")
    finally:
        for sig in signals:
            signal.signal(sig,signal.SIG_IGN)
        for n in reversed(parts):
            if identity(stage/n)==before[n]:
                exchange(CACHE/n,stage/n)
        require(before=={n:identity(CACHE/n) for n in parts},"restore")
    run("candidate.after","verify",str(CANDIDATE))
    print(digest(image),digest(OUT/"catalog.wasm"),flush=True)


if __name__=="__main__":
    build()

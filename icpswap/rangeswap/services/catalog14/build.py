"""Build the offline catalog upgrade and a separate, local-only storage fixture."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import signal
import subprocess
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
CACHE = APP / "target/index"
BASE = CACHE / "catalog-growth-v1/build/catalog.manifest.json"
OUT = CACHE / "catalog-growth-v2"
PROOF = APP / "services/index/proof/verification.toml"
COMMON = APP / "services/owner-activity/build_local.py"
FIXTURE = CACHE / "catalog-growth-v2-measurement"


def require(ok, label):
    if not ok:
        raise ValueError(label)


def build():
    require(hashlib.sha256(COMMON.read_bytes()).hexdigest()=="0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05",COMMON)
    helper=runpy.run_path(str(COMMON))
    digest,identity,exchange=(helper[k] for k in ("digest","identity","exchange"))
    require(CACHE.resolve()==CACHE and digest(BASE)=="841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62", BASE)
    require(digest(PROOF)=="6b43663ddbccde977d29a557d37e7c9f227ccc94c7619ecd114ce1ab178147be", PROOF)
    checks=tomllib.loads(PROOF.read_text())["check"]
    cmd=next(c["command"] for c in checks if c["name"]=="build")
    extras=[cmd[i+1] for i,v in enumerate(cmd) if v=="--source-file"]
    args=["build","--offline","--locked","--name","catalog","--archive-sources"]
    paths=[]
    for f in extras:
        path=(PROOF.parents[1]/f).resolve()
        require(path.is_relative_to(APP) and path.is_file(),path)
        paths.append(path.relative_to(APP))
        args+=["--source-file",f]
    require(digest(PROOF.parents[1]/"test/growth_seed.rs")=="5d21acc9d433da807dec40898231bdfbd2e0d581da38d3e690892a9d7d1652a2","seed")
    require(not OUT.exists() and not FIXTURE.exists(), "Use fresh outputs")
    OUT.mkdir()
    def prepare(destination):
        path=destination.with_name(destination.name+"-sources")
        path.mkdir()
        for rel in paths+[Path("services/index")/f for f in ("Cargo.lock","Cargo.toml","rust-toolchain.toml")]:
            target=path/rel
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(APP/rel,target)
            require(digest(target)==digest(APP/rel),target)
        return path/"services/index"
    prod=prepare(OUT)
    fixture=prepare(FIXTURE)
    with (fixture/"src/lib.rs").open("a") as f:
        f.write('\n#[path = "../test/growth_seed.rs"]\nmod growth_seed;\n')
    stage=Path(tempfile.mkdtemp(prefix="cache-",dir=OUT))
    parts=["release","wasm64-unknown-unknown",".cdk-rsx-compat-aliases",".rustc_info.json","cdk-rsx-wire-descriptor"]
    before={n:identity(CACHE/n) for n in parts}
    for n in parts:
        src=CACHE/n
        require(src.resolve()==src,src)
        if src.is_dir():
            (stage/n).mkdir()
        else:
            shutil.copy2(src,stage/n)
    def run(cwd,label,*cmd):
        print(label,flush=True)
        with (OUT/label).open("x") as stream:
            subprocess.run(["cdk-rsx",*cmd],cwd=cwd,stdout=stream,stderr=subprocess.STDOUT,check=True,
                           env={**os.environ,"CARGO_NET_OFFLINE":"true","CARGO_TARGET_DIR":str(CACHE),
                                "CARGO_BUILD_BUILD_DIR":str(stage/("fixture" if cwd==fixture else "release_build"))})
    run(prod,"prior.verify","verify",str(BASE))
    signals=signal.SIGINT,signal.SIGTERM,signal.SIGHUP
    for sig in signals:
        signal.signal(sig,helper["stop"])
    image=OUT/"build/catalog.manifest.json"
    try:
        for n in parts:
            exchange(CACHE/n,stage/n)
        run(prod,"build.log",*args,"--upgrade-from",str(BASE),"--out-dir",str(image.parent))
        run(prod,"candidate.verify","verify",str(image))
        run(prod,"preflight.log","upgrade","preflight","--baseline",str(BASE),"--candidate",str(image))
        require(json.loads((OUT/"preflight.log").read_bytes())["status"]=="compiler-policy-match","policy")
        print(digest(image),digest(image.with_name("catalog.wasm")),flush=True)
        run(fixture,"measurement.log",*args,"--out-dir",str(FIXTURE))
        run(fixture,"measurement.verify","verify",str(FIXTURE/"catalog.manifest.json"))
        run(prod,"measurement.preflight","upgrade","preflight","--baseline",str(FIXTURE/"catalog.manifest.json"),"--candidate",str(image))
    finally:
        for sig in signals:
            signal.signal(sig,signal.SIG_IGN)
        for n in reversed(parts):
            if identity(stage/n)==before[n]:
                exchange(CACHE/n,stage/n)
        require(before=={n:identity(CACHE/n) for n in parts},"restore")
        print("original compiler cache restored",flush=True)
    run(prod,"prior.after","verify",str(BASE))
    require((OUT/"prior.after").read_bytes()==(OUT/"prior.verify").read_bytes(),"predecessor")
    run(prod,"candidate.after","verify",str(image))


if __name__=="__main__":
    build()

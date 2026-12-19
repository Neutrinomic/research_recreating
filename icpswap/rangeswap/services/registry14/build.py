"""Prepare the local registry KEEP in a copy of the predecessor's compiler cache."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import runpy
import shutil
import signal
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
REG=APP/"services/registry"
BASE=APP/"target/reg13-strict/final/build/registry.manifest.json"
CACHE=APP/"target/registry"
PIN="3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"
COMMON=HERE.parent/"owner-activity/build_local.py"
EXTERNAL=["../../src/ledger.rs","../../test/chunked.mjs","../../peers/ledger/idl.mjs",
          "../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"]


def require(ok, label):
    if not ok:
        raise ValueError(label)


def build(out):
    require(out.parent.resolve()==APP/"target/reg14-strict" and not out.exists(),out)
    require(hashlib.sha256(COMMON.read_bytes()).hexdigest()=="0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05", COMMON)
    helper=runpy.run_path(str(COMMON))
    digest,identity,exchange=(helper[k] for k in ("digest","identity","exchange"))
    require(digest(BASE)==PIN and CACHE.resolve()==CACHE,BASE)
    expected=Path(json.loads(BASE.with_name("registry.build.json").read_bytes())["raw_wasm"])
    require(expected==CACHE/"wasm64-unknown-unknown/release/registry.wasm",expected)
    extras=EXTERNAL+["../registry14/test/"+f.name for f in sorted((HERE/"test").glob("*.mjs"))]
    require(len(extras)==19 and all((REG/f).is_file() for f in extras),"external sources")
    out.mkdir()
    stage=Path(tempfile.mkdtemp(prefix="cache-",dir=out))
    parts=["release","wasm64-unknown-unknown",".cdk-rsx-compat-aliases",".rustc_info.json"]
    before={n:identity(CACHE/n) for n in parts}
    for n in parts:
        src=CACHE/n
        require(src.resolve()==src,src)
        if src.is_dir():
            shutil.copytree(src,stage/n,symlinks=True,copy_function=shutil.copy2)
        else:
            shutil.copy2(src,stage/n)
    def run(label, *cmd):
        with (out/label).open("x") as stream:
            subprocess.run(cmd,cwd=REG,stdout=stream,stderr=subprocess.STDOUT,check=True,
                           env={**os.environ,"CARGO_NET_OFFLINE":"true","CARGO_TARGET_DIR":str(CACHE)})
    def prior(label):
        run(label,"python3","-I","-B",str(HERE/"verify_v4.py"))
        require((out/label).read_bytes()==(BASE.parent.parent/"candidate.verify").read_bytes(),label)
    prior("prior.verify")
    signals=signal.SIGINT,signal.SIGTERM,signal.SIGHUP
    for sig in signals:
        signal.signal(sig,helper["stop"])
    image=out/"build/registry.manifest.json"
    try:
        for n in parts:
            exchange(CACHE/n,stage/n)
        args=["build","--offline","--locked","--name","registry","--archive-sources","--upgrade-from",str(BASE)]
        for f in extras:
            args+=["--source-file",f]
        run("build.log","cdk-rsx",*args,"--out-dir",str(image.parent))
        run("candidate.verify","cdk-rsx","verify",str(image))
        run("preflight.log","cdk-rsx","upgrade","preflight","--baseline",str(BASE),"--candidate",str(image))
        require(json.loads((out/"preflight.log").read_bytes())["status"]=="compiler-policy-match","policy")
    finally:
        for sig in signals:
            signal.signal(sig,signal.SIG_IGN)
        for n in reversed(parts):
            if identity(stage/n)==before[n]:
                exchange(CACHE/n,stage/n)
        require(before=={n:identity(CACHE/n) for n in parts},"restore")
        print("original compiler cache restored",flush=True)
    prior("prior.after")
    print(digest(image),digest(image.with_name("registry.wasm")),flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("out",type=Path)
    out=p.parse_args().out
    require(not out.is_symlink(),out)
    build(out.resolve())

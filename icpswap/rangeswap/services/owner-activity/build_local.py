"""Build the two J17 pool artifacts locally under the predecessor compiler paths.

Use a separate reviewed source copy and an atomic exchange. Never write into
the retained build directory. No installation, fetching or network actions.
"""
from pathlib import Path
import ctypes
import hashlib
import json
import os
import shutil
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
OUT = APP/"target"
ORIGINAL = OUT/"src-candidate13"
BASE = OUT/"candidate13/rangeswap.manifest.json"
PIN = "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1"
FRESH = OUT/"candidate14"
KEEP = OUT/"upgrade1314"
CHANGES = {"src/owner_history.rs","src/book/mod.rs","src/book/owner_activity.rs"}
EXTRAS = ["target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm","target/trusted_cycles.wasm"]


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(p):
    require(p.resolve()==p and p.is_file(),p)
    return hashlib.sha256(p.read_bytes()).hexdigest()


def identity(p):
    s=p.stat()
    return s.st_dev,s.st_ino


def stop(sig,frame):
    raise InterruptedError(sig)


def exchange(a,b):
    lib = ctypes.CDLL(None,use_errno=True)
    if lib.renameat2(-100,os.fsencode(a),-100,os.fsencode(b),2)!=0:
        n=ctypes.get_errno()
        raise OSError(n,os.strerror(n))


def run(label,*args):
    print(label,flush=True)
    env={**os.environ,"CARGO_NET_OFFLINE":"true","CARGO_TARGET_DIR":str(ORIGINAL/"target")}
    with (stage/(label+".log")).open("x") as log:
        subprocess.run(["cdk-rsx",*args],cwd=ORIGINAL,env=env,stdout=log,stderr=subprocess.STDOUT,check=True)


def validate():
    require(digest(BASE)==PIN,BASE)
    sources={Path(x["path"]).relative_to(ORIGINAL):x["sha256"]
             for x in json.loads(BASE.read_bytes())["sources"] if Path(x["path"]).is_relative_to(ORIGINAL)}
    require(len(sources)==583 and all(digest(ORIGINAL/k)==h for k,h in sources.items()),"C13 original sources")
    return sources


if __name__=="__main__":
    require(not (FRESH.exists() or KEEP.exists()),"Require new output paths")
    sources=validate()
    stage=Path(tempfile.mkdtemp(dir=HERE/"target",prefix="build-"))
    print(stage,flush=True)
    new=stage/"candidate"
    for name in sources:
        target=new/name
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(ORIGINAL/name,target)
    for name in CHANGES:
        shutil.copyfile(APP/name,new/name)
    changed={str(name) for name in sources if digest(new/name)!=sources[name]}
    require(changed==CHANGES-{"src/book/owner_activity.rs"},"unexpected delta")
    for folder in ("src","design"):
        matches=lambda base:{p.relative_to(base):digest(p) for p in (base/folder).rglob("*") if p.is_file()}
        require(matches(new)==matches(APP),folder)
    for name in ("Cargo.lock","Cargo.toml","rust-toolchain.toml","build.rs"):
        require(digest(new/name)==digest(APP/name),name)
    args=["build","--offline","--locked","--name","rangeswap","--archive-sources"]
    for file in EXTRAS:
        args+=["--source-file",file]
    signals=(signal.SIGINT,signal.SIGTERM,signal.SIGHUP)
    original=identity(ORIGINAL)
    for s in signals:
        signal.signal(s,stop)
    try:
        exchange(ORIGINAL,new)
        run("fresh",*args,"--out-dir",str(FRESH))
        run("verified-fresh","verify",str(FRESH/"rangeswap.manifest.json"))
        run("keep",*args,"--upgrade-from",str(BASE),"--out-dir",str(KEEP))
        run("verified-keep","verify",str(KEEP/"rangeswap.manifest.json"))
        run("preflight","upgrade","preflight","--baseline",str(BASE),"--candidate",str(KEEP/"rangeswap.manifest.json"))
    finally:
        for s in signals:
            signal.signal(s,signal.SIG_IGN)
        if identity(new)==original:
            exchange(ORIGINAL,new)
        require(identity(ORIGINAL)==original and validate()==sources,"restore")
        print("restored and checked",flush=True)

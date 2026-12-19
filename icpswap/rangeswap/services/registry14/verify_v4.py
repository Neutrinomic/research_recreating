"""Run the CLI's strict V4 file check at its original path and restore the development tree."""
from pathlib import Path
import hashlib
import json
import runpy
import signal
import subprocess

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
REG=APP/"services/registry"
BASE=APP/"target/reg13-strict/final/build/registry.manifest.json"
PIN="3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"
COMMON=HERE.parent/"owner-activity/build_local.py"


def verify():
    if hashlib.sha256(COMMON.read_bytes()).hexdigest()!="0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05":
        raise ValueError(COMMON)
    helper=runpy.run_path(str(COMMON))
    digest,identity,exchange=(helper[k] for k in ("digest","identity","exchange"))
    if digest(BASE)!=PIN:
        raise ValueError(BASE)
    dev=REG/"src"
    frozen=HERE/"target/v4-source/services/registry/src"
    if any(p.resolve()!=p or not p.is_dir() for p in (dev,frozen)):
        raise ValueError("unexpected source roots")
    expected={Path(x["path"]).relative_to(dev):x["sha256"] for x in json.loads(BASE.read_bytes())["sources"]
              if Path(x["path"]).is_relative_to(dev)}
    def files(root):
        return {p.relative_to(root):digest(p) for p in root.rglob("*") if p.is_file()}
    if not expected or files(frozen)!=expected:
        raise ValueError("V4 input")
    current=identity(dev),files(dev)
    signals=signal.SIGINT,signal.SIGTERM,signal.SIGHUP
    for sig in signals:
        signal.signal(sig,helper["stop"])
    try:
        exchange(dev,frozen)
        subprocess.run(["cdk-rsx","verify",str(BASE)],cwd=REG,check=True)
    finally:
        for sig in signals:
            signal.signal(sig,signal.SIG_IGN)
        if identity(frozen)==current[0]:
            exchange(dev,frozen)
        if (identity(dev),files(dev))!=current or files(frozen)!=expected:
            raise ValueError("restore")


if __name__=="__main__":
    verify()

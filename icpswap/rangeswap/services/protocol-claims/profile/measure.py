"""Replay local registered pool claims. No tool or artifact downloads."""
from pathlib import Path
from hashlib import file_digest
import argparse
import json
import os
import shutil
import socket
import subprocess
import tempfile

HERE=Path(__file__).resolve().parent
PINS=json.loads((HERE/'inputs.json').read_bytes())
CLI='aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727'
PIC='9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4'
NODE='8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c'

def sha(path):
    with open(path,'rb') as f:
        return file_digest(f,'sha256').hexdigest()

def check(value, label):
    if not value:
        raise ValueError(label)

def inputs():
    for name,pin in PINS.items():
        check(sha(HERE/name)==pin,name)

def run(image: str, mode: str):
    inputs()
    node=shutil.which("node")
    cli=shutil.which("cdk-rsx")
    pic=os.environ.get("POCKET_IC_BIN",str(Path.home()/".local/bin/pocket-ic"))
    for name,pin in ((node,NODE),(cli,CLI),(pic,PIC)):
        check(name and sha(name)==pin,name)
    link=HERE/'node_modules'
    if not link.exists():
        link.symlink_to('../../../test/node_modules',target_is_directory=True)
    check(link.samefile(HERE/'../../../test/node_modules'),link)
    dest=Path(tempfile.mkdtemp(prefix=f"run-{image}-{mode}-",dir=HERE))
    print(dest,flush=True)
    env=dict(PATH=os.environ["PATH"],HOME=str(Path.home()),TMPDIR=str(dest),
             POCKET_IC_LIBRARY_PATH=os.getenv("POCKET_IC_LIBRARY_PATH","/run/current-system/sw/lib"),
             PROFILE_DIR=str(dest),PROFILE_MODE=mode,PROFILE_IMAGE=image,
             RANGESWAP_POOL_DIR=str((HERE / ("../../../target/candidate14" if image=="c14" else "../target/exact/fresh")).resolve()),
             CARGO_NET_OFFLINE="true",npm_config_offline="true")
    if mode=='trace':
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            port=sock.getsockname()[1]
        env.update(POCKET_IC_MEMORY_ACCESS_VIEWER_PORT=str(port),
                   POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES="1",
                   POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB="256")
    with (dest/'run.log').open('xb') as log:
        subprocess.run([cli,"test","--artifact","../registry-v6/target/exact/build/registry.manifest.json",
                        "--pocket-ic",pic,"--scenario","profile/claims.mjs","--output",dest/"report.json"],
                       env=env,cwd=HERE.parent,stdout=log,stderr=subprocess.STDOUT,check=True)
    print((dest/'run.log').read_text(),end='')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image",choices=("c14","c15"))
    parser.add_argument("mode",choices=("ordinary","trace"))
    args=parser.parse_args()
    run(args.image,args.mode)

"""Capture the two-action tail from the reviewed local V4 registry tests."""
from pathlib import Path
import tempfile
import hashlib
import json
import os
import subprocess

HERE=Path(__file__).resolve().parent
APP=HERE.parents[1]
REG=APP/"services/registry"
BASE=APP/"target/reg13-strict/final/build/registry.manifest.json"
PIN="3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915"


def capture():
    if hashlib.sha256(BASE.read_bytes()).hexdigest()!=PIN:
        raise ValueError("V4 manifest")
    work=Path(tempfile.mkdtemp(prefix="v4-",dir=HERE/"target"))
    old=work/"services/registry"
    # Restrict the snapshot to unchanged, previously reviewed local inputs.
    files={}
    for item in json.loads(BASE.read_bytes())["sources"]:
        src=Path(item["path"])
        if src in [REG/x for x in ("Cargo.toml","Cargo.lock","rust-toolchain.toml")] or src.is_relative_to(REG/"src") or src==APP/"src/ledger.rs":
            files[src.relative_to(APP)]=item["sha256"]
    for file,pin in files.items():
        src=HERE/"target/v4-source"/file
        if not src.is_file() or src.resolve()!=src or hashlib.sha256(src.read_bytes()).hexdigest()!=pin:
            raise ValueError(file)
        dst=work/file
        dst.parent.mkdir(exist_ok=True,parents=True)
        dst.write_bytes(src.read_bytes())
    print(work,flush=True)
    file=old/"src/book/tests.rs"
    text=file.read_text()
    at="    apply(d, next);\n}"
    if text.count(at)!=1:
        raise ValueError("commit hook")
    file.write_text(text.replace(at,'''    apply(d, next);
    let hex:String=encoded.iter().map(|b|format!("{b:02x}")).collect();
    println!("PREVIOUS {hex} {}",release12_projection(d));
}'''))
    log=work/"native.log"
    with log.open("x") as stream:
        subprocess.run(["cargo","test","--offline","--locked","--lib","book::tests::guarded12_admits_the_fourth_upgrade_only_on_the_original_approved_chain","--","--exact","--nocapture"],
            cwd=old,env={**os.environ,"CARGO_NET_OFFLINE":"true","CARGO_TARGET_DIR":str(HERE/"target/v4-compile")},
            check=True,stdout=stream,stderr=subprocess.STDOUT)
    records=[s.removeprefix("PREVIOUS ") for s in log.read_text().splitlines() if s.startswith("PREVIOUS ")]
    if len(records)!=2 or not records[-1].startswith("13"):
        raise ValueError("tail")
    prefix=(old/"src/book/guarded12.trace").read_text().splitlines()
    if len(prefix)!=40:
        raise ValueError("prefix")
    (work/"guarded13.trace").write_text("\n".join([*prefix,*records])+"\n")
    if hashlib.sha256((work/"guarded13.trace").read_bytes()).hexdigest()!="3a2fa00d4cdb4fc0bfbe745fb07280b5a55be75cab0349e0728187c745b4fd49":
        raise ValueError("V4 trace comparison")
    print("verified V4 actions",len(records))


if __name__=="__main__":
    capture()

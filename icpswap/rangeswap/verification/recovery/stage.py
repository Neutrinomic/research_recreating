"""Copy the J5 plan, sources and installed test inputs into a fresh workspace.

No project command runs here. Run the reviewed plan from the printed directory.
"""
from pathlib import Path
import argparse
import shutil
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]


def stage():
    plan = tomllib.loads((HERE / "proof/verification.toml").read_text())
    target = APP / "target"
    target.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="foreign-", dir=target))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--official", action="store_true", help="Include local DFINITY archive test fixtures")
    inputs = [*plan["inputs"], "test/node_modules"]
    if parser.parse_args().official:
        inputs += ["test/official/scenario.mjs", "test/official/release.mjs"]
        inputs += [
            "target/official/2026-03-09-" + asset
            for asset in ["SHA256SUMS", "ic-icrc1-ledger.wasm.gz", "ledger.did"]
        ]
    for item in inputs:
        name = Path(item)
        if name.is_absolute() or ".." in name.parts:
            raise ValueError(f"Expected a relative input inside the application, got {item}")
        src = (HERE if item == "proof" else APP) / name
        dst = work / name
        dst.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
    print(work)


if __name__ == "__main__":
    stage()

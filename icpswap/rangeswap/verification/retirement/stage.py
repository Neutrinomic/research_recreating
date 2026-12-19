"""Copy the J22 plan, sources and installed test inputs into a fresh workspace.

No project command runs here. Run the reviewed plan from the printed directory.
"""
from pathlib import Path
import shutil
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]


def stage():
    plan = tomllib.loads((HERE / "proof/verification.toml").read_text())
    target = APP / "target"
    target.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="retirement-", dir=target))
    for item in [*plan["inputs"], "test/node_modules"]:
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

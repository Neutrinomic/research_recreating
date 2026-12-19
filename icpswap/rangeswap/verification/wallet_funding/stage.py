"""Copy the reviewed proof inputs and existing local artifact into a fresh test directory."""
from pathlib import Path
import shutil
import tempfile
import tomllib


here = Path(__file__).resolve().parent
app = here.parents[1]
plan = tomllib.loads((here / "proof/verification.toml").read_text())
work = Path(tempfile.mkdtemp(prefix="funding-", dir=app / "target"))
for item in [*plan["inputs"], "test/node_modules"]:
    path = Path(item)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Expected an application-relative proof input, got {item}")
    source = (here if item == "proof" else app) / path
    destination = work / path
    destination.parent.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        shutil.copytree(source, destination)
    else:
        shutil.copy2(source, destination)
print(work)

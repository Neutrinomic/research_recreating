"""Copy an unseeded pool into a fresh local test directory, reducing two row ceilings."""
from pathlib import Path
from shutil import copy2, copytree
import sys

base = Path(__file__).resolve().parent
app = base.parent.parent
if len(sys.argv) != 2 or not sys.argv[1].isalnum():
    raise SystemExit("Pass one alphanumeric directory name under target/")
sandbox = base / "target" / sys.argv[1]
sandbox.mkdir(parents=True, exist_ok=False)
for name in ("Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs"):
    copy2(app / name, sandbox / name)
copytree(app / "src", sandbox / "src")
(sandbox / "design").mkdir()
for name in ("payment.takt.json", "swap.takt.json"):
    copy2(app / "design" / name, sandbox / "design" / name)
for path, original, reduced in (
    ("memory/v1.rs", "const GENERAL: usize = 32768;", "const GENERAL: usize = 4;"),
    ("capacity.rs", "const MAX_ORDINARY: usize = 1_000_000;", "const MAX_ORDINARY: usize = 5;"),
):
    out = sandbox / "src" / "book" / path
    data = out.read_text()
    if data.count(original) != 1:
        raise SystemExit(f"Review original ceiling in {out}")
    out.write_text(data.replace(original, reduced))
    print(path, original, "->", reduced)

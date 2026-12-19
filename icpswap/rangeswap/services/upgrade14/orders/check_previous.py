"""Recheck the sealed empty-book rehearsal from the preceding pass."""
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "target/registered-base"


def retained():
    with tempfile.TemporaryDirectory(prefix=".check-registered-", dir=ROOT.parent) as tmp:
        stage = Path(tmp)
        shutil.copytree(BASE, stage, dirs_exist_ok=True)
        shutil.copytree(ROOT / "proof", stage / "proof")
        for recorded in ("design-confirmed", "batch-6gtdlq9u"):
            shutil.copytree(ROOT / "target" / recorded, stage / "target" / recorded)
        (stage / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "SHA256SUMS"], cwd=stage, check=True)
        subprocess.run(["bash", "recheck.sh"], cwd=stage, check=True)


if __name__ == "__main__":
    retained()

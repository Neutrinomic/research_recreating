"""Recheck the sealed 90-check rehearsal and its predecessor offline."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "target/registered-orders"
MANIFEST = "d6c51453fdd23e239b46a0f88f82f7430c7e4daff6fc541ce3baaea13378b27b"


def retained():
    sums = (BASE / "SHA256SUMS").read_bytes()
    if hashlib.sha256(sums).hexdigest() != MANIFEST:
        raise ValueError("changed order rehearsal manifest")
    with tempfile.TemporaryDirectory(prefix=".check-orders-", dir=ROOT.parent) as tmp:
        stage = Path(tmp)
        # Leave the private directory's permissions intact. Copy only the
        # sealed top-level scripts and the order files named by the manifest.
        (stage / "SHA256SUMS").write_bytes(sums)
        for line in sums.decode().splitlines():
            path = Path(line.split("  ", 1)[1])
            if path.parent == Path("."):
                shutil.copyfile(BASE / path, stage / path)
            elif path.parent == Path("orders") or path.parent == Path("orders/target/standalone.XxPMoR"):
                (stage / path.parent).mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / path, stage / path)
        for folder in ("proof", "orders/proof", "orders/target/design-confirmed",
                       "target/registered-base", "target/design-confirmed",
                       "target/batch-6gtdlq9u", "target/batch-9iyupidq"):
            shutil.copytree(ROOT / folder, stage / folder)
        (stage / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        env = dict(os.environ, CARGO_NET_OFFLINE="true", npm_config_offline="true")
        env.pop("BASH_ENV", None)
        subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "SHA256SUMS"],
                       cwd=stage, env=env, check=True)
        subprocess.run(["bash", "recheck.sh"], cwd=stage, env=env, check=True)


if __name__ == "__main__":
    retained()

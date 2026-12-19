"""Recheck the sealed 119-check rehearsal and its two predecessors offline."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "target/registered-connected"
MANIFEST = "187e6d4c734d61c8427fa72d6de59c203feead681dc9f94fd5b658a7904de7f4"


def retained():
    sums = (BASE / "SHA256SUMS").read_bytes()
    if hashlib.sha256(sums).hexdigest() != MANIFEST:
        raise ValueError("changed connected rehearsal manifest")
    with tempfile.TemporaryDirectory(prefix=".check-connected-", dir=ROOT.parent) as tmp:
        stage = Path(tmp)
        # Keep the stage private and import only the sealed scripts. The
        # predecessor checks build their own stages from the retained data.
        (stage / "SHA256SUMS").write_bytes(sums)
        for line in sums.decode().splitlines():
            path = Path(line.split("  ", 1)[1])
            if path.parent == Path("."):
                shutil.copyfile(BASE / path, stage / path)
            elif path.parent in (Path("orders"), Path("connected"), Path("connected/target"),
                                 Path("orders/target/standalone.XxPMoR")):
                (stage / path.parent).mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / path, stage / path)
        for folder in ("proof", "orders/proof", "orders/target/design-confirmed",
                       "connected/proof", "connected/target/design-confirmed",
                       "target/registered-base", "target/registered-orders", "target/design-confirmed",
                       "target/batch-6gtdlq9u", "target/batch-9iyupidq", "target/batch-v96bs5zf"):
            shutil.copytree(ROOT / folder, stage / folder)
        (stage / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        env = dict(os.environ, CARGO_NET_OFFLINE="true", npm_config_offline="true")
        env.pop("BASH_ENV", None)
        subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "SHA256SUMS"],
                       cwd=stage, env=env, check=True)
        subprocess.run(["bash", "recheck.sh"], cwd=stage, env=env, check=True)


if __name__ == "__main__":
    retained()

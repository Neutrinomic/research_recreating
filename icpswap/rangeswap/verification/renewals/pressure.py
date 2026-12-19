"""Run one native pressure test in a throwaway copy of the exact C12 pool program."""
from pathlib import Path
from hashlib import sha256
import json
import os
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "target"
SRC = OUT / "src-candidate12"
MANIFEST = OUT / "candidate12/rangeswap.manifest.json"
PIN = "52c1d136ba6a5a4c7e3883d69587dbc6aee8e97c4b114728d4e8dfe356b4b7f6"
CASE = "book::renewal::tests::pressure_all_owner_and_shared_allowances"


def checked(path, expected):
    data = path.read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError(f"unverified {path}")
    return data


def main():
    m = json.loads(checked(MANIFEST, PIN))
    paths = {Path(s["path"]): s["sha256"] for s in m["sources"]}
    with tempfile.TemporaryDirectory(dir=OUT) as scratch:
        tmp = Path(scratch)
        for src, value in paths.items():
            if not src.is_relative_to(SRC):
                continue
            rel = src.relative_to(SRC)
            if rel.parts[0] not in ("src", "design", "Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs"):
                continue
            dst = tmp / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(checked(src, value))
        test = (HERE / "pressure.rs").read_bytes()
        with (tmp / "src/book/renewal/tests.rs").open("ab") as f:
            f.write(b"\n" + test)
        print(f"Manifest {PIN}, native test {sha256(test).hexdigest()}", flush=True)
        args = ["cargo", "test", "--offline", "--locked", "--lib", CASE, "--", "--exact", "--nocapture"]
        result = subprocess.run(args, cwd=tmp, env=dict(os.environ, CARGO_TARGET_DIR=str(OUT),
                                CARGO_NET_OFFLINE="true"), stdout=subprocess.PIPE, text=True)
        print(result.stdout)
        result.check_returncode()
        if "test result: ok. 1 passed" not in result.stdout or "Verified 131072 renewals" not in result.stdout:
            raise ValueError("incomplete terminal ledger pressure run")


if __name__ == "__main__":
    main()

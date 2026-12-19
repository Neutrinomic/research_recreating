"""Recheck one local claims fixture or an ordered sequence of its cuts.

python3 -I -B history.py run <directory-or-history.bin> [<later-cut> ...]

Run after stage.py builds target/exact. The private root, clock and observed
balances come from a trusted local run. Keep its separately logged SHA-256
receipts for comparison. No part of this tool installs a canister or contacts
a replica. Only the scratch test module and native build cache are written.
"""
import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
TARGET = HERE / "target"
STAGE = TARGET / "exact"
LABEL = HERE.parents[1] / "target/src-candidate13"
C14 = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
BIN = Path("/run/current-system/sw/bin")
RUST = Path.home() / ".rustup/toolchains/nightly-2026-10-15-x86_64-unknown-linux-gnu/bin"
CACHE = TARGET / "history-dev-native"
TEST = "book::audit::tests::claim_history"


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve() == path, path)
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def environment():
    return dict(PATH=f"{RUST}:{Path.home() / '.cargo/bin'}:{BIN}", HOME=str(Path.home()),
                CARGO_NET_OFFLINE="true", RUSTUP_NO_UPDATE_CHECK="1",
                RUSTC=str(RUST / "rustc"), CARGO_TARGET_DIR=str(CACHE),
                RUST_MIN_STACK="16777216", LANG="C.UTF-8")


def checked_build():
    # Validate the SDK receipts and the complete C14 -> C15 source delta
    # before copying a single compiler input into the scratch crate.
    result = subprocess.check_output(
        [sys.executable, "-I", "-B", HERE / "stage.py", "--verify-only"],
        cwd=HERE, env=environment())
    receipt = json.loads(result)
    require(receipt == json.loads((HERE / "pins.json").read_bytes()), "C15 build pins")
    manifest = STAGE / "build/rangeswap.manifest.json"
    require(digest(manifest) == receipt["keep"], "C15 manifest")
    image = json.loads(manifest.read_bytes())
    require(image["wasmSha256"] == receipt["wasm"] != C14, "C15 module")
    return image


def snapshot(work, image):
    for entry in image["sources"]:
        recorded = Path(entry["path"])
        if not recorded.is_relative_to(LABEL):
            continue
        key = recorded.relative_to(LABEL)
        require(".." not in key.parts, key)
        if key.parts[0] not in {"Cargo.lock", "Cargo.toml", "build.rs", "rust-toolchain.toml",
                                 "src", "design"}:
            continue
        src, dest = STAGE / "source" / key, work / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
        require(digest(dest) == entry["sha256"], key)
    audit = work / "src/audit.rs"
    original = audit.read_text().rstrip()
    require(original.endswith("}") and "fn reduce(" in original and "fn take<" in original,
            "canonical auditor")
    audit.write_text(original[:-1] + (HERE / "history.rs").read_text() + "\n}\n")


def sandbox(work, native=False):
    flags = [BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
             "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    if native:
        flags.extend(["--bind", CACHE, CACHE])
    return [*flags, "--chdir", work]


def native(work, file, receipt, refusal=None):
    cmd = [*sandbox(work, True), RUST / "cargo", "test", "--offline", "--locked", "-j4",
           "--lib", TEST, "--", "--ignored", "--exact", "--nocapture"]
    result = subprocess.run(cmd, capture_output=True, text=True,
                            env=dict(environment(), CLAIM_HISTORY=str(file)))
    if refusal:
        require(result.returncode and "1 failed" in result.stdout and refusal in result.stderr,
                "changed " + refusal)
        return
    expected = f"Verified {receipt['revision']} canonical records, {receipt['claims']} protocol claims"
    if result.returncode:
        # Do not echo private balances or application data from an assertion.
        for line in result.stderr.splitlines():
            if "panicked at src/" in line or " --> src/" in line or line.startswith("error"):
                print(line[:200], file=sys.stderr)
    require(result.returncode == 0 and "test result: ok. 1 passed" in result.stdout and
            expected in result.stderr, TEST)
    entries = []
    for line in result.stderr.splitlines():
        if line.startswith("PUBLIC_CLAIM "):
            key, stamp, left, right = map(int,line.split()[1:])
            require(key == len(entries)+1 and 0 < stamp < 2**64 and left+right > 0
                    and min(left,right) >= 0 and max(left,right) < 2**64, "public claim")
            entries.append(dict(sequence=key, timestamp_ns=str(stamp), amount0=str(left), amount1=str(right)))
    require(len(entries) == receipt["claims"], "complete public projection")
    return dict(native=expected, entries=entries)


def private_file(path):
    file = (path / "history.bin" if path.is_dir() else path).absolute()
    require(file.name == "history.bin" and file.resolve() == file, file)
    require(0 < file.stat().st_size <= 256 * 1024 * 1024, "fixture size")
    for item in (file, file.with_name("anchor.json")):
        require(item.is_file() and item.resolve() == item and item.stat().st_mode & 0o777 == 0o600,
                "private local fixture")
    return file


def controls(work, file, receipt):
    # Alter only disposable copies. An incorrect observation can leave all
    # Rechain hashes valid, so the pure reducer must also challenge it.
    data = bytearray(file.read_bytes())
    index = 0
    for frame in range(14):
        size = int.from_bytes(data[index:index+4], "little")
        index += 4
        if frame in (10, 13):  # first collection hash and amount0
            data[index + size - 1] ^= 128
            bad = work / f"changed-{frame}.bin"
            with os.fdopen(os.open(bad, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as stream:
                stream.write(data)
            native(work, bad, receipt, "collection hash" if frame == 10 else "realized fees")
            data[index + size - 1] ^= 128
        index += size


def replay_groups(groups, test_controls):
    require(digest(BW) == "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4", BW)
    require(digest((BIN / "node").resolve()) ==
            "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c", "Node")
    image = checked_build()
    CACHE.mkdir(mode=0o700, exist_ok=True)
    require(CACHE.resolve() == CACHE, "private build path")
    with tempfile.TemporaryDirectory(prefix="history-dev-", dir=TARGET) as name:
        work = Path(name)
        snapshot(work, image)
        rebuild = work / "src/book/upgrade/rebuild.rs"
        with rebuild.open("a") as out:
            out.write("\n" + (HERE / "restore_tests.rs").read_text())
        cmd = [*sandbox(work, True), RUST / "cargo", "test", "--offline", "--locked", "-j4",
               "--lib", "book::upgrade::rebuild::restore_tests"]
        result = subprocess.run(cmd, capture_output=True, text=True, env=environment())
        checks = [line for line in result.stdout.splitlines()
                  if line.startswith("test book::upgrade::rebuild::restore_tests::") and line.endswith(" ... ok")]
        if result.returncode:
            print(result.stderr[-2000:], file=sys.stderr)
        require(not result.returncode and len(checks) == 3, "restore probes")
        for line in checks:
            print(line,file=sys.stderr,flush=True)
        for paths in groups:
            verify_group(paths, test_controls, image, work)
            test_controls = False


def verify_group(paths, test_controls, image, work):
    files = [private_file(path) for path in paths]
    verify = [*sandbox(HERE), BIN / "node", HERE / "history.mjs", "verify",
              *(f.parent for f in files)]
    result = subprocess.check_output(verify, env=environment())
    receipts = [json.loads(line) for line in result.splitlines()]
    require(len(receipts) == len(files), "capture count")
    seen_successor = False
    for file, receipt in zip(files, receipts):
        seen_successor |= receipt["wasm"] == image["wasmSha256"]
        require(receipt["wasm"] == (image["wasmSha256"] if seen_successor else C14), "image order")
        require(digest(file) == receipt["sha256"], "certified capture")
        report = dict(receipt, **native(work, file, receipt))
        if test_controls and receipt["claims"]:
            controls(work, file, receipt)
            report["refused"] = ["collection hash", "realized fees"]
            test_controls = False
        require(digest(file) == receipt["sha256"], "unchanged capture")
        print(json.dumps(report, sort_keys=True), flush=True)
    require(not test_controls, "controls require a nonempty collection")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["run"])
    parser.add_argument("paths", nargs="+", type=Path)
    parser.add_argument("--controls", action="store_true", help="reject changes to observed claims")
    options = parser.parse_args()
    replay_groups([options.paths], options.controls)

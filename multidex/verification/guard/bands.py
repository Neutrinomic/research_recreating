#!/usr/bin/env python3
"""Compare the compiled Rust price predicate with the pinned Motoko run.

--check needs only the local Rust toolchain and retained fixtures. It uses
the Rust decisions to reconstruct every byte of the original actor's output.
Add --upstream PATH to also rerun Motoko and its ten fault controls offline.
"""
import argparse
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "exchange"
RUST = APP / "src/venue/guard/math.rs"
FIXTURE = ROOT / "verification/priceadmission/motoko"
RUST_SHA = "c1796e868a328e0fc41202c289a764ff757a6d65cb39abae06148fb858db5dda"
REPLAY_SHA = "fb8d084b2b341d32229340a02aa4ff0e949fdcef03f6862cf897b5c2b2e758be"
TOOLCHAIN_SHA = "b45c5acc6aee83d0ef635a4d57dbe5936ac86b64d68133b9d7d9b71f3fdf0b39"
COMPILER = "7df81381d027710708209f36b98d11b1c88f8d2e"
CODES = {"ok": 0, "high": 24, "low": 25, "collar": 26}

RUNNER = """
mod math;
use std::io::{stdin, stdout, Write};
fn main() {
    let mut out = Vec::new();
    for line in stdin().lines() {
        let line = line.unwrap();
        let mut v = line.split_whitespace();
        let side = v.next().unwrap().parse().unwrap();
        let mut n = v.map(|s| s.parse().unwrap());
        out.push(math::band(side, n.next().unwrap(), n.next().unwrap(), n.next().unwrap()));
        assert!(n.next().is_none());
    }
    stdout().write_all(&out).unwrap();
}
"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def checked(path, digest):
    data = path.read_bytes()
    require(sha256(data).hexdigest() == digest, f"Unexpected input {path.name}")
    return data


def build(work):
    (work / "math.rs").write_bytes(checked(RUST, RUST_SHA))
    (work / "main.rs").write_text(RUNNER)
    checked(APP / "rust-toolchain.toml", TOOLCHAIN_SHA)
    compiler = os.environ.get("RUSTC")
    if not compiler and shutil.which("rustup"):
        compiler = subprocess.check_output(["rustup", "which", "rustc"], cwd=APP, text=True).strip()
    compiler = compiler or "rustc"
    version = subprocess.check_output([compiler, "-vV"], cwd=APP, text=True)
    require(f"commit-hash: {COMPILER}" in version.splitlines(), "Use the pinned exchange Rust compiler")
    exe = work / "run-bands"
    subprocess.run([compiler, "--edition=2024", "-Coverflow-checks=yes", work / "main.rs",
                    "-o", exe], cwd=APP, check=True)
    return exe


def row(buy, mark, limit, touch):
    return f"{int(not buy)} {limit} {mark or 0} {touch or 0}\n".encode()


def grid(exe, boundaries):
    # Record the same ordered grid that the TLA+ design runner compares,
    # taking expected results from the unbounded product formula.
    cases, expected = bytearray(), bytearray()
    original = boundaries.original

    def collect(*case):
        result = original(*case)
        cases.extend(row(*case))
        expected.append(CODES[result])
        return result

    with patch.object(boundaries, "original", collect):
        summary = boundaries.compare()
    observed = subprocess.check_output([exe], input=cases)
    require(len(observed) == summary["cases"] == 330_752 and observed == expected,
            "Rust differs from the full arbitrary-precision grid")
    return summary


def message(code, mark):
    # Exact UTF-8 output of fixture.mo.in. Only the ten cases with no
    # positive mark intentionally use different acceptance semantics.
    if not mark:
        require(code == 22, "Missing publication must stop guarded trading")
        return "ok"
    if code == 0:
        return "ok"
    amount = f"${mark//10**8}.{mark//10**6%100:02d}"
    if code in (24, 25):
        direction = "above" if code == 24 else "below"
        return f"Price rejected: more than 100× {direction} the mark ({amount}) — likely an input error"
    require(code == 26, f"Unexpected price decision {code}")
    return ("Price rejected: an order that executes immediately must be within "
            f"5% of the mark ({amount}). Rest it as a limit order at this price instead "
            "— it will fill if the market reaches you.")


def observations(exe, replay, pin):
    cases = list(replay.cases())
    require(len(cases) == pin["samples"], "Motoko fixture size")
    # The last two histories add, partially fill, exhaust, and cancel a
    # better opposite quote. Each generates eight observations.
    for side, price, worse in (("buy", 1052, 1053), ("sell", 950, 949)):
        for touch in (None, None, worse, price, price, worse, price, worse):
            cases.append((side, 1001, price, touch))
    requests = b"".join(row(side == "buy", m, p, t) for side, m, p, t in cases)
    results = subprocess.check_output([exe], input=requests)
    output = sha256()
    verdicts = Counter()
    for case, code in zip(cases, results, strict=True):
        _, mark, _, touch = case
        line = f"{touch or '-'} {message(code, mark)}"
        output.update((line + "\n").encode())
        seen = replay.read(case, line)
        verdicts[seen if mark else "bypass"] += 1
    require(len(cases) == pin["samples"] + pin["history"]
            and output.hexdigest() == pin["output"] and verdicts == pin["verdicts"],
            "Rust decisions did not reproduce the pinned Motoko transcript")
    return dict(matched=len(cases) - verdicts["bypass"], missing=verdicts["bypass"],
                verdicts=verdicts, output=output.hexdigest())


def check(upstream=None):
    pin = json.loads(checked(FIXTURE / "replay.json", REPLAY_SHA))
    for name, digest in pin["inputs"].items():
        folder = FIXTURE.parent / "model" if name == "boundaries.py" else FIXTURE
        checked(folder / name, digest)
    with patch.object(sys, "path", [str(FIXTURE), *sys.path]), patch.dict(sys.modules):
        sys.modules.pop("replay", None)
        sys.modules.pop("boundaries", None)
        import replay
    require(Path(replay.__file__).resolve() == FIXTURE / "replay.py"
            and Path(replay.boundaries.__file__).resolve() == FIXTURE.parent / "model/boundaries.py",
            "Unexpected comparison modules")
    with tempfile.TemporaryDirectory() as path:
        work = Path(path)
        if upstream is not None:
            require(replay.replay(upstream, work) == pin, "Changed upstream Motoko replay")
        exe = build(work)
        return dict(rust=RUST_SHA, compiler=COMPILER, replay=REPLAY_SHA,
                    reranMotoko=upstream is not None,
                    observations=observations(exe, replay, pin), grid=grid(exe, replay.boundaries))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", required=True)
    parser.add_argument("--upstream", type=Path, help="Local MULTI/DEX checkout for a fresh Motoko run")
    print(json.dumps(check(parser.parse_args().upstream), sort_keys=True))

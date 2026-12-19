#!/usr/bin/env python3
"""Compare the pinned Motoko actor's price guard to the proposed integer formula offline."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "model"))
import boundaries

REVISION = "087d668bfece20ccdc0646e284c55848b8d407ec"
MOPS = Path(os.environ.get("XDG_CACHE_HOME", Path.home()/".cache")) / "mops"
MOC = Path(os.environ.get("MOC", MOPS/"moc/1.9.0/moc"))
CORE = Path(os.environ.get("MOTOKO_CORE", MOPS/"packages/core@2.5.0/src"))
SLICES = [[993, 997], [13900, 13900], [13929, 13929], [13933, 13970]]
TOP = 2**128 - 1


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def run(*cmd, cwd):
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, timeout=90,
                          env=dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL=""))
    require(proc.returncode == 0, proc.stderr.decode(errors="replace")[-2000:])
    return proc.stdout


def actor(src, work):
    blobs = {}

    def blob(name):
        path = "src/backend/" + name
        data = run("git", "--no-replace-objects", "show", REVISION + ":" + path, cwd=src)
        require(data == (src/path).read_bytes(), "Different working copy of " + path)
        blobs[path] = digest(data)
        return data

    lines = blob("main.mo").decode().splitlines(keepends=True)
    for name in ("AMM", "OrderBook", "Fixed", "SafeMath", "Types"):
        (work/(name + ".mo")).write_bytes(blob("lib/" + name + ".mo"))
    require(boundaries.SOURCES.items() <= blobs.items(), "Different reference sources")
    guard = "".join("".join(lines[a-1:b]) for a, b in SLICES)
    require(guard.count("transient let") == 2, "Actor constants changed")
    return guard.replace("transient let", "let"), blobs


def cases():
    # The source skips the gate without a positive mark. Such cases are
    # excluded from the positive-mark formula and counted separately.
    for side in ("buy", "sell"):
        for mark in (None, 0):
            for limit in (1, TOP):
                yield side, mark, limit, limit
        for mark in (1, 19, 20, 99, 100, 101, 1000, 1001, 1_234_000_000,
                     2**64-1, TOP//500+1, TOP//100+1, TOP*20//21+1, TOP):
            pivots = (mark, (mark+99)//100, mark*100, mark-mark//20, mark+mark//20)
            limits = {n for x in pivots for n in (x-1, x, x+1) if 0 < n <= TOP}
            for limit in sorted(limits | {1, TOP}):
                for touch in (None, limit, limit-1, limit+1):
                    if touch is None or 0 < touch <= TOP:
                        yield side, mark, limit, touch
    # Additional opposing quotes from the model's examples. The predicate
    # sees the best price only, independent of how many makers are behind it.
    for limit in (950, 951, 1051, 1052):
        yield "buy", 1001, limit, 900
        yield "sell", 1001, limit, 1100
    for mark, limit in ((19, 19), (19, 20), (20, 19), (20, 21)):
        yield "buy", mark, limit, 17
    yield "buy", 1001, 1052, 1000
    yield "sell", 1001, 950, 1000
    yield "buy", 1001, 100101, 1
    yield "sell", 1001, 10, 1100
    yield "buy", None, 100101, 1
    yield "sell", 0, 1, 1100
    # A distant opposite quote does not itself fail an in-band limit.
    yield "buy", 1001, 1001, 11
    yield "sell", 1001, 1001, 100100


def call(case):
    def opt(n):
        return "null" if n is None else f"?{n}"
    side, mark, limit, touch = case
    return f"sample(#{side}, {opt(mark)}, {limit}, {opt(touch)});"


def expected(case):
    side, mark, limit, touch = case
    return boundaries.bounded(side == "buy", mark, limit, touch) if mark else "ok"


def read(case, line):
    _, mark, _, touch = case
    best, message = line.split(" ", 1)
    require(best == ("-" if touch is None else str(touch)), f"Unexpected best quote {best} at {case}")
    if message == "ok":
        return "ok"
    require(mark is not None, f"Unexpected refusal without a pool at {case}")
    amount = f"${mark//10**8}.{mark//10**6%100:02d}"
    for verdict, phrase in (("high", "more than 100× above"), ("low", "more than 100× below"),
                            ("collar", "an order that executes immediately must be within 5% of")):
        if message.startswith(f"Price rejected: {phrase} the mark ({amount})"):
            return verdict
    raise ValueError(f"Unknown refusal at {case}: {message}")


# A single change in an isolated copy must produce the specified different verdict.
CONTROLS = [
    ("bidTouch", "price >= best.price", "price > best.price", ("buy", 1001, 1052, 1052), "ok"),
    ("askTouch", "price <= best.price", "price < best.price", ("sell", 1001, 950, 950), "ok"),
    ("highEdge", "price > p.refPrice", "price >= p.refPrice", ("sell", 1001, 100100, None), "high"),
    ("lowEdge", "PRICE_BAND_FACTOR <", "PRICE_BAND_FACTOR <=", ("buy", 1000, 10, None), "low"),
    ("upperEdge", "price > hi", "price >= hi", ("buy", 1001, 1051, 1051), "collar"),
    ("lowerEdge", "price < lo", "price <= lo", ("sell", 1001, 951, 951), "collar"),
    ("roundUp", "p.refPrice * MARKETABLE_BAND_BPS /", "(p.refPrice * MARKETABLE_BAND_BPS + 9999) /",
     ("buy", 19, 20, 20), "ok"),
    ("emptyBook", "case null { false }", "case null { true }", ("sell", 1001, 950, None), "collar"),
    ("disabled", "if (p.refPrice == 0)", "if (not p.enabled or p.refPrice == 0)",
     ("buy", 1001, 1052, 1000), "ok"),
    ("zero", "if (p.refPrice == 0)", "if (false)", ("sell", 0, 1, 1100), "high"),
]


def replay(src, work):
    version = run(MOC, "--version", cwd=work).decode().strip()
    require(version.startswith("Motoko compiler 1.9.0 "), "Expected moc 1.9.0")
    guard, blobs = actor(src, work)
    template = (HERE/"fixture.mo.in").read_text()
    program = template.replace("// @predicate", guard)
    samples = list(cases())
    require(len(set(samples)) == len(samples), "Repeated price scenario")
    calls = [call(c) for c in samples]
    scenarios = list(samples)
    for side, other, price, worse in (("buy", "sell", 1052, 1053), ("sell", "buy", 950, 949)):
        calls.append(f"history(#{side}, #{other}, {price}, {worse});")
        for touch in (None, None, worse, price, price, worse, price, worse):
            scenarios.append((side, 1001, price, touch))

    def execute(program):
        (work/"Replay.mo").write_text(program)
        return run(MOC, "--package", "core", CORE, "--implicit-package=core", "-r", "Replay.mo", cwd=work)

    full = program.replace("// @calls", "\n".join(calls))
    output = execute(full)
    verdicts = Counter()
    for case, line in zip(scenarios, output.decode().splitlines(), strict=True):
        seen = read(case, line)
        require(expected(case) == seen, f"Expected {expected(case)}, observed {seen} at {case}")
        verdicts[seen if case[1] else "bypass"] += 1
    require(set(verdicts) == {"high", "low", "collar", "ok", "bypass"}, "Missing branch")
    controls = {}
    for name, old, new, case, wrong in CONTROLS:
        require(case in samples and guard.count(old) == 1, "Missing control site " + name)
        changed = program.replace(old, new).replace("// @calls", call(case))
        line, = execute(changed).decode().splitlines()
        seen = read(case, line)
        require(seen == wrong and seen != expected(case), "Missed control " + name)
        controls[name] = dict(case=list(case), expected=expected(case), observed=seen)
    core = {str(p.relative_to(CORE)):digest(p.read_bytes()) for p in CORE.rglob("*.mo")}
    require(len(core) > 30, "Incomplete core package")
    return dict(reference=REVISION, compiler=version, coreDigest=digest(json.dumps(core, sort_keys=True).encode()),
                blobs=blobs, slices=SLICES, program=digest(full.encode()), output=digest(output),
                inputs={p.name:digest(p.read_bytes()) for p in (HERE/"fixture.mo.in", Path(__file__),
                                                               Path(boundaries.__file__))},
                samples=len(samples), history=len(scenarios)-len(samples), verdicts=dict(verdicts),
                controls=controls)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", type=Path, default=Path("/tmp/public-multidex"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as path:
        result = replay(args.upstream, Path(path))
    if args.check:
        require(result == json.loads((HERE/"replay.json").read_text()), "Price replay changed")
    print(json.dumps(result, indent=2))

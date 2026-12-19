"""Reproduce the exact market-price corpus, local SMT obligations and Rust comparison."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tomllib

sys.dont_write_bytecode = True
from corpus import ROOT, ORDER, PERMUTATION, SEED, LIMIT, U64, aggregate, populations, anchors, thresholds

HERE = Path(__file__).resolve().parent
MATH = ROOT / "exchange/src/prices/math.rs"
TOOLCHAIN = "nightly-2026-10-15"
QUERIES = []


def prove(name, domain, claim, example):
    QUERIES.append(("proof", name, f"{domain} (not (and {claim}))"))
    QUERIES.append(("witness", name, f"{domain} {claim} {example}"))


def fault(name, example):
    QUERIES.append(("control", name, example))


prove("median_and_distance",
      """(valid a) (valid b) (<= a b) (valid x) (= m2 (+ a b))
         (= q (div m2 2)) (= d2 (dist (* 2 x) m2))""",
      """(valid q) (<= (* 2 q) m2) (< m2 (* 2 (+ q 1))) (<= a q) (<= q b)
         (bounded d2 (* 2 M)) (fit m2) (fit (* d2 200)) (fit (* d2 10000000))""",
      "(= a 1) (= b 2) (= x M)")
prove("inclusive_trim",
      """(bounded a (* 2 M)) (bounded b (* 2 M)) (= mad4 (+ a b))
         (bounded d2 (* 2 M)) (<= 2 m2) (<= m2 (* 2 M)) (<= 1129 c) (<= c 1495)""",
      """(fit (* mad4 14826 c)) (fit (* d2 10000000)) (fit (* m2 50000))
         (= (or (<= (* d2 200) m2) (<= (* d2 10000000) (* mad4 14826 c)))
            (<= (* d2 10000000)
                (ite (> (* m2 50000) (* mad4 14826 c)) (* m2 50000) (* mad4 14826 c))))""",
      "(= a 0) (= b 0) (= d2 100002) (= m2 20000400) (= c 1363)")
prove("pairwise_step",
      """(bounded n 7) (bounded s (* n M)) (bounded t (* n M M)) (valid x)""",
      """(= (spread (+ n 1) (+ s x) (+ t (* x x)))
            (+ (spread n s t) (* n x x) (- (* 2 x s)) t))
         (fit (+ s x))""",
      "(= n 1) (= s 1) (= t 1) (= x M)")
prove("narrow_variance",
      """(= a 100000000000000) (<= 2 n) (<= n 8) (bounded s (* n a)) (bounded t (* n a a))
         (>= (spread n s t) 0) (<= 2 m2) (<= m2 (* 2 a))
         (= num (* 400000000 (spread n s t))) (= den (* n (- n 1) m2 m2))""",
      """(fit (* n t)) (fit (* s s)) (fit num) (fit den) (> den 0)
         (fit (* 160000 (spread n s t))) (= (<= num (* 2500 den)) (<= (* 160000 (spread n s t)) den))""",
      """(= n 8) (= s (* 4 (+ a 1))) (= t (* 4 (+ (* a a) 1))) (= m2 (+ a 1))""")
prove("wide_variance",
      """(<= 2 n) (<= n 8) (bounded s (* n M)) (bounded t (* n M M))
         (>= (spread n s t) 0) (<= 2 m2) (<= m2 (* 2 M))
         (= num (* 400000000 (spread n s t))) (= den (* n (- n 1) m2 m2))""",
      f"""(bounded num {2**188-1}) (>= den 1) (< den {2**161})
          (< (* 2500 den) {2**173})""",
      "(= n 2) (= s (+ M 1)) (= t (+ (* M M) 1)) (= m2 s)")
prove("display",
      f"""(bounded num {2**188-1}) (>= den 1) (>= q 0)
          (<= (* q q den) num) (< num (* (+ q 1) (+ q 1) den))""",
      f"""(fit q) (< q {2**94}) (=> (<= num (* 2500 den)) (<= q 50))
          (=> (< q 50) (<= num (* 2500 den)))""",
      "(= den 2) (= num 5001) (= q 50)")
prove("gap",
      """(<= 2 a) (<= a (* 2 M)) (<= 2 b) (<= b (* 2 M))
         (= num (* 10000 (dist a b))) (>= q 0) (= num (+ (* q a) r)) (<= 0 r) (< r a)""",
      """(fit num) (bounded (limit q) cap) (= (> (limit q) 100) (>= num (* 101 a)))""",
      "(= a 200000000) (= b 202020000) (= q 101)")
prove("anchor_scale",
      "(bounded x R) (= y (* 100000000 x))",
      "(fit y) (< y 10000000000000000000000000000) (<= (div y 1000000000000000000000000000) 1)",
      "(= x R)")
for band in (250, 50, 300):
    prove(f"band_{band}",
          f"""(<= 1 x) (<= x X) (<= 1 y) (<= y X) (= c {band})
              (= num (* (dist x y) 10000)) (>= q 0) (<= num (* q y)) (> num (* (- q 1) y))""",
          """(fit num) (fit (* y c)) (fit (+ num (- y 1))) (= (within x y c) (<= q c))""",
          "(= y 100000000) (= x (+ y (* 10000 c))) (= q c)")
    fault(f"floor_band_{band}",
          f"""(= y 100000000) (= c {band}) (= x (+ y (* 10000 c) 1))
              (not (within x y c)) (= c (div (* 10000 (dist x y)) y))""")

fault("strict_trim", "(= d2 100002) (= m2 20000400) (<= (* d2 200) m2) (not (< (* d2 200) m2))")
fault("integer_center", """(= m2 3) (= x 2) (= (div (* 10000 (dist (* 2 x) m2)) m2) 3333)
      (= (div (* 10000 (dist x (div m2 2))) (div m2 2)) 10000)""")
fault("wide_required", "(= x M) (> (* x x) U) (> (spread 2 (+ x 1) (+ (* x x) 1)) U)")
fault("display_gate", "(= den 2) (= num 5001) (> num (* den 2500)) (< num (* den 51 51))")
fault("population_gate", """(= m2 20000) (= n 3) (= s 30000) (= t (+ 300000000 (* 2 60 60)))
      (= num (* 400000000 (spread n s t))) (> num (* n (- n 1) m2 m2 2500)) (<= num (* n n m2 m2 2500))""")
fault("wrong_currency", """(= a 100000000) (= b 101010000) (= num (* 10000 (dist a b)))
      (> (div num a) 100) (<= (div num b) 100)""")
fault("gap_cap", "(= x (* 10000 (- M 1))) (> x R) (= (limit x) cap)")
fault("anchor_primary_limit", "(= x X) (fit x) (> x M)")
fault("anchor_early_division", "(= x 1) (= (* 100000000 (div x 10)) 0) (= (div (* 100000000 x) 10) 10000000)")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def solve(out):
    solver = subprocess.check_output(["z3", "-version"], text=True).strip()
    if solver.split()[:3] != ["Z3", "version", "4.15.4"]:
        raise SystemExit(f"Expected Z3 4.15.4, found {solver}")
    rows, counts, failed = {}, Counter(), []
    model = (HERE / "rules.smt2").read_text()
    for kind, name, terms in QUERIES:
        key = f"{kind}-{name}"
        query = out / (key + ".smt2")
        query.write_text(model + f"\n(assert (and {terms}))\n(check-sat)\n")
        run = subprocess.run(["z3", "-T:5", query], text=True, capture_output=True, timeout=10)
        (out / (key + ".txt")).write_text(run.stdout + run.stderr)
        answer = run.stdout.strip()
        if run.returncode or run.stderr or answer != ("unsat" if kind == "proof" else "sat"):
            failed.append(key)
        rows[key] = dict(result=answer, query_sha256=digest(query))
        counts[kind] += 1
    if failed:
        raise SystemExit(f"Unexpected result for {failed} in {out}")
    return dict(solver=solver, counts=counts, cases=rows)


def require(value, message):
    if not value:
        raise ValueError(message)


def write_vectors(out):
    data = out / "vectors.txt"
    oracle = out / "oracle.txt"
    counts = Counter()
    with data.open("w") as inputs, oracle.open("w") as answers:
        for family, prices in populations():
            seen = counts[family]
            counts[family] += 1
            r = aggregate(prices)
            require(r.survivor_mask.bit_count() == r.survivors, "bad survivor mask")
            require(r.usd_count <= 2 and r.usdt_count <= 6, "bad quote-currency count")
            require(0 <= r.price < LIMIT and 0 <= r.gap_bps <= 10**15, "reading out of range")
            require(not r.quality or (r.survivors >= 3 and r.dispersion_bps <= 50), "bad quorum")
            if family == "mask":
                require(r.survivor_mask == seen, "a well-clustered subset was trimmed")
            if family == "quality":
                require((r.dispersion_bps, r.quality) == [(49, True), (50, True), (50, False)][seen % 3],
                        "rounded a quality test before comparing")
            if family == "gap":
                require(r.gap_bps == [101, 100, 101, 10**15, 9999, 10**15-10000, 10**15, 10**15][seen],
                        "USD gap rounding")
            if family in ("mad", "floor"):
                n = sum(p > 0 for p in prices)
                removed = (1 if family == "mad" else 2) if seen % 3 == 2 else 0
                require(r.survivors == n - removed, "trim comparison error")
            if family == "edge" and seen == 9:
                require(r.dispersion_bps > U64 and r.price == 1, "lost wide display case")
            if family == "edge" and 12 <= seen <= 13:
                require(r.survivors == (4 if seen == 12 else 3), "0.5% trim regression")
            if family == "edge" and seen >= 14:
                require(r.survivors == 8 and r.quality, "narrow branch boundary changed")
            print("P", *prices, file=inputs)
            print(*map(int, r), file=answers)
        total = sum(counts.values())
        for rate, decimals, expected in anchors():
            counts["anchors"] += 1
            require(0 <= expected <= U64 * 10**8, "anchor out of range")
            print("A", rate, decimals, file=inputs)
            print(expected, file=answers)
        for price, base, band, inside, ceiling in thresholds():
            require(inside == (counts["thresholds"] % 3 != 2), "bad threshold edge")
            require((ceiling <= band) == bool(inside), "ceiling threshold differs")
            counts["thresholds"] += 1
            print("B", price, base, band, file=inputs)
            print(inside, ceiling, file=answers)
    return dict(seed=SEED, order=ORDER, permutation=PERMUTATION, counts=counts, aggregates=total,
                vectors_sha256=digest(data), output_sha256=digest(oracle))


def toolchain():
    compiler = subprocess.check_output(
        ["rustup", "which", "--toolchain", TOOLCHAIN, "rustc"], text=True).strip()
    return Path(compiler).parent


def prepare(out):
    project = out / "checker"
    (project / "src").mkdir(parents=True)
    shutil.copyfile(HERE / "harness.rs", project / "src/main.rs")
    cargo_toml = ROOT / "exchange/Cargo.toml"
    cargo_lock = ROOT / "exchange/Cargo.lock"
    dep = tomllib.loads(cargo_toml.read_text())["dependencies"]["candid"]
    require(dep == dict(package="cdk-rsx-candid", version="=0.10.43"), "unexpected Candid dependency")
    (project / "Cargo.toml").write_text("""[package]
name = "prices-check"
version = "0.0.0"
edition = "2024"
[workspace]
[dependencies]
candid = { package = "cdk-rsx-candid", version = "=0.10.43" }
[profile.dev]
debug = 0
incremental = false
overflow-checks = true
""")
    # Cargo removes dependencies unused by the smaller crate. Verify every
    # dependency against the exchange lock before compiling the reduced graph.
    lock = project / "Cargo.lock"
    shutil.copyfile(cargo_lock, lock)
    tools = toolchain()
    env = dict(os.environ, RUSTC=str(tools / "rustc"), RUSTDOC=str(tools / "rustdoc"),
               CARGO_TARGET_DIR=str(project / "target"), CARGO_NET_OFFLINE="true", TMPDIR=str(out))
    cargo = tools / "cargo"
    subprocess.run([cargo, "tree", "--offline", "--quiet"], env=env, cwd=project, check=True,
                   stdout=subprocess.DEVNULL, timeout=30)

    def packages(path):
        return {(p["name"], p["version"], p.get("source"), p.get("checksum"))
                for p in tomllib.loads(path.read_text())["package"]}

    local = {("prices-check", "0.0.0", None, None)}
    require(packages(lock) - packages(cargo_lock) == local, "unexpected Rust dependency")
    return project, tools, env


def compare(out):
    project, tools, env = prepare(out)
    shutil.copyfile(MATH, project / "src/math.rs")
    subprocess.run([tools / "cargo", "build", "--locked", "--offline", "--quiet", "--jobs=2"],
                   env=env, cwd=project, check=True, timeout=240)
    compiler = subprocess.check_output([tools / "rustc", "-V"], text=True).strip()
    actual, oracle, inputs = (out / f"{stem}.txt" for stem in ["actual", "oracle", "vectors"])
    with inputs.open("rb") as data, actual.open("wb") as result:
        subprocess.run([project / "target/debug/prices-check"], stdin=data, stdout=result, check=True, timeout=30)
    if actual.read_bytes() != oracle.read_bytes():
        for i, (row, want, got) in enumerate(zip(inputs.read_text().splitlines(), oracle.read_text().splitlines(),
                                                actual.read_text().splitlines(), strict=True), 1):
            if want != got:
                raise SystemExit(f"Vector {i} {row}\nExpected {want}\nActual   {got}")
        raise SystemExit(f"Check output format in {actual}")
    require(digest(MATH) == digest(project / "src/math.rs"), "exchange math changed during comparison")
    return dict(rust=compiler, toolchain=TOOLCHAIN, lock_sha256=digest(project / "Cargo.lock"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="require the checked-in full summary")
    mode.add_argument("--design-only", action="store_true", help="omit Rust and do not compare the summary")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    sources = {f: digest(HERE / f) for f in ("check.py", "corpus.py", "rules.smt2", "harness.rs")}
    sources["reference/oracle.py"] = digest(ROOT / "reference/oracle.py")
    report = solve(out)
    sample = write_vectors(out)
    if not args.design_only:
        for source in (MATH, ROOT / "exchange/Cargo.toml", ROOT / "exchange/Cargo.lock"):
            sources[str(source.relative_to(ROOT))] = digest(source)
        sample.update(compare(out))
        require(digest(MATH) == sources[str(MATH.relative_to(ROOT))], "price module changed")
    report.update(sources=sources, differential=sample)
    summary = out / "summary.json"
    summary.write_text(json.dumps(report, indent=2) + "\n")
    if args.check and summary.read_bytes() != (HERE / "summary.json").read_bytes():
        raise SystemExit(f"Review differences in {summary}")
    print(json.dumps(dict(**report["counts"], aggregates=sample["aggregates"], **sample["counts"],
                          rust=sample.get("rust", "not run"))))


if __name__ == "__main__":
    main()

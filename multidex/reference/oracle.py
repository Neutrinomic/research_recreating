"""Replay the eight-source SOL aggregator against the pinned Motoko modules."""

import argparse
from hashlib import sha256
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile


REVISION = "087d668bfece20ccdc0646e284c55848b8d407ec"
MATH = Path(__file__).resolve().parents[1] / "multidex/src/oracle/math.rs"
MOPS = Path.home() / ".cache/mops"
CORE = Path(os.environ.get("MOTOKO_CORE", MOPS / "packages/core@2.5.0/src"))
MOC = Path(os.environ.get("MOC", MOPS / "moc/1.9.0/moc"))
FIELDS = ("price", "survivors", "dispersion_bps", "quality", "usd_count", "usdt_count", "gap_bps")

# The eight configured source IDs map to two USD and six USDT quotes. Kind
# only affects HTTP parsing, which these deterministic fixtures do not use.
MOTOKO = '''
import PriceFeed "PriceFeed";
import Fixed "Fixed";
import Debug "mo:core/Debug";
import Nat "mo:core/Nat";
import Float "mo:core/Float";
import Int "mo:core/Int";
import Array "mo:core/Array";

let sources = Array.tabulate<PriceFeed.Source>(8, func(i) {
    { id = Nat.toText(i); urlTemplate = ""; kind = #coinbase; maxResponseBytes = 8192;
      quote = if (i < 2) #usd else #usdt }
});

func one(xs : [Nat]){
    let rs = Array.tabulate<PriceFeed.Reading>(8, func(i) {
        { sourceId = sources[i].id; asset = "SOL"; price = Fixed.toFloat(xs[i]);
          fetchedAtNs = 100; ok = xs[i] > 0; errMessage = null }
    });
    let r = PriceFeed.aggregateByQuote("SOL", rs, sources, 100, 100, 3);
    let ok = PriceFeed.quorumReached(r.agg, 3, 50.0);
    Debug.print(Nat.toText(Fixed.fromFloat(r.agg.price)) # " " # Nat.toText(r.agg.sourceCount)
        # " " # Int.toText(Float.toInt(r.agg.stddevBps)) # " " # debug_show(ok)
        # " " # Nat.toText(r.usdCount) # " " # Nat.toText(r.usdtCount)
        # " " # Nat.toText(r.depegBps));
};
'''

RUST = '''
const MAX_SOURCE: u64 = 100_000_000_000_000;
mod math;

fn main() {
    for line in std::io::stdin().lines() {
        let v: Vec<u64> = line.unwrap().split_whitespace().map(|x| x.parse().unwrap()).collect();
        let a = math::aggregate(&v.try_into().unwrap(), 255);
        println!("{} {} {} {} {} {} {}", a.price, a.survivors, a.dispersion_bps,
            a.quality, a.usd_count, a.usdt_count, a.gap_bps);
    }
}
'''


def vectors():
    u = 100_000_000
    yield [0] * 8
    yield [100*u] * 8
    yield [100*u] * 2 + [102*u] * 6
    yield [100*u] * 2 + [101*u] * 6
    for extra in (0, 1):
        yield [100*u-u//2, 100*u, 100*u+u//2+extra] + [0] * 5
    rand = random.Random(18100)
    for count in range(1, 9):
        for j in range(64):
            base = rand.randint(u*2, u*70_000)
            values = [base + rand.randint(-base//100, base//100) for _ in range(count)]
            if j % 3 == 0:
                values[0] = base * 10
            values += [0] * (8-count)
            rand.shuffle(values)
            yield values


def run(argv, directory, body=None):
    return subprocess.run(argv, input=body, check=True, stdout=subprocess.PIPE,
                          text=True, cwd=directory).stdout


def compare(path, source, exact):
    for name in ("PriceFeed.mo", "Fixed.mo"):
        upstream = run(["git", "show", f"{REVISION}:src/backend/lib/{name}"], source)
        (path / name).write_text(upstream)
    compiler = run([MOC, "--version"], path)
    if not compiler.startswith("Motoko compiler 1.9.0 "):
        raise SystemExit(f"Expected moc 1.9.0, found {compiler}")
    samples = list(vectors())
    (path / "Oracle.mo").write_text(MOTOKO + "".join(f"one({v});\n" for v in samples))
    mo = run([MOC, "--package", "core", CORE, "--implicit-package=core",
              "-r", "Oracle.mo"], path).splitlines()
    shutil.copy(MATH, path)
    (path / "oracle.rs").write_text(RUST)
    run(["rustc", "--edition=2024", "oracle.rs"], path)
    rows = "".join(" ".join(map(str, v)) + "\n" for v in samples)
    rust = run(["./oracle"], path, rows).splitlines()

    # Lock the identities, signs and sizes of all observed Float differences.
    # A new one-atom difference must be reviewed even if the total is unchanged.
    differences = []
    for i, (values, original, current) in enumerate(zip(samples, mo, rust, strict=True)):
        for field, a, b in zip(FIELDS, original.split(), current.split(), strict=True):
            if a == b:
                continue
            if field != "price" or abs(int(a)-int(b)) != 1:
                raise SystemExit(f"Case {i} {field} differs, {a} versus {b} for {values}")
            differences.append(f"{i} {a} {b} {current.split()[3]}")
    eligible = [diff for diff in differences if diff.endswith("true")]
    print(f"{len(samples)} cases, {len(differences)} one-atom price differences "
          f"including {len(eligible)} with passing aggregate quality.")
    digest = sha256("\n".join(differences).encode()).hexdigest()
    if digest != "2e8a7f232264e93afa64bedb9bf4386c80d7041fc4833b20cb9bfc1757e8a6a4":
        raise SystemExit(f"Rounding differences changed ({digest})\n" + "\n".join(differences))
    if exact and differences:
        raise SystemExit("Exact price parity failed. Columns are case, Motoko, RSX, quality.\n"
                         + "\n".join(differences))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("/tmp/public-multidex"))
    parser.add_argument("--exact", action="store_true", help="Fail on known Float differences too")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        compare(Path(work), args.source.resolve(), args.exact)

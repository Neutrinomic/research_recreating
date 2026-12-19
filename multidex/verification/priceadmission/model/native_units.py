#!/usr/bin/env python3
"""Check model lot sizes against the pinned exchange's Rust reserve arithmetic."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
APP = ROOT / "exchange"
MANIFEST = APP / "artifacts/staged-replace/exchange.manifest.json"
PIN = "03645db9798638c04abc0e27b2c0eaf8d09aed2bc492b46ff1624e637201d558"
SCALES = (8, 18, 8, 9)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def source(manifest, name):
    """Match the file to exactly one application input, also on a relocated checkout."""
    data = (APP / "src" / name).read_bytes()
    matches = [item["sha256"] for item in manifest["sources"]
               if item["path"].endswith("/exchange/src/" + name)]
    require(matches == [sha256(data).hexdigest()], f"Unexpected Rust input for {name}")
    return data.decode()


def fixture(manifest):
    state = source(manifest, "state.rs")
    spot = source(manifest, "spot.rs")
    book = source(manifest, "venue/staging.rs")
    source(manifest, "spot/units.rs")
    quote = source(manifest, "spot/query/stages.rs")
    require("units::admit(a.asset, a.side, a.amount, a.price)" in quote, "Stage arithmetic changed")
    constants = []
    for name in ("ASSETS", "DECIMALS", "PRICE", "BUY", "SELL"):
        line, = [line for line in (state + "\n" + spot).splitlines() if f"const {name}:" in line]
        constants.append(line)
    # Copy the application functions verbatim, using only the fields they read.
    begin = book.index("    fn input(&self)")
    index = book[begin:book.index("\n    }", begin) + 6]
    begin = book.index("fn reserve(next: &mut Data, stage: &Stage)")
    reserve = book[begin:book.index("\n}", begin) + 2]
    return "\n".join(constants) + '''
mod units;
struct Stage { owner:u8, side:u8, asset:u8, reserved:u128 }
#[derive(Clone, Debug, PartialEq, Eq)]
struct Data { free:[u128; ASSETS], held:[u128; ASSETS] }
impl Data {
    fn user_mut(&mut self, owner:u8) -> &mut Self { assert_eq!(owner,1); self }
}
impl Stage {
''' + index + "\n}\n" + reserve + "\n"


def main():
    data = MANIFEST.read_bytes()
    require(sha256(data).hexdigest() == PIN, "Use the reviewed v13 local manifest")
    manifest = json.loads(data)
    checks = []
    for asset, digits in enumerate(SCALES, 1):
        unit = 10 ** digits
        # The abstract model uses 100 whole base tokens per lot. With the
        # six-decimal quote this gives one quote atom per submitted E8 tick.
        vectors = [(100 * unit, p) for p in (10, 11, 19, 20, 951, 1001, 1051, 1052, 20000, 100100)]
        vectors += [(q, 105 * 10**8 + delta) for q in (unit - 1, unit, unit + 1)
                    for delta in (-1, 0, 1)]
        for amount, price in vectors:
            scale = unit * 100
            ceiling = (amount * price + scale - 1) // scale
            debit = ceiling + (ceiling + 999) // 1000
            if amount == unit and price == 105 * 10**8:
                require(debit == 105_105_000, "Wrong whole-token cost")
            for side, expected in enumerate((debit, amount)):
                checks.append(f"({asset},{side},{amount},{price},{expected}),")
    test = '''
fn main() {
    for (asset,side,amount,price,expected) in [
''' + "\n".join(checks) + '''
    ] {
        let reserved = units::admit(asset, side, amount, price).unwrap();
        assert_eq!(reserved, expected);
        let stage = Stage{owner:1, side, asset, reserved};
        let slot = if side == 0 { 0 } else { asset as usize };
        for cash in [reserved - 1, reserved, reserved + 1] {
            let mut wallet = Data{free:[0; ASSETS],held:[17; ASSETS]};
            wallet.free[slot] = cash;
            let mut wanted = wallet.clone();
            let result = reserve(&mut wallet, &stage);
            if cash < reserved {
                assert_eq!(result,Err(6));
            } else {
                assert_eq!(result,Ok(()));
                wanted.free[slot] -= expected;
                wanted.held[slot] += expected;
            }
            assert_eq!(wallet,wanted);
        }
    }
}
'''
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory)
        (path / "main.rs").write_text(fixture(manifest) + test)
        (path / "units.rs").write_text(source(manifest, "spot/units.rs"))
        subprocess.run(["rustc", "--edition=2024", "-Adead_code", "-Coverflow-checks=yes",
                        "main.rs", "-o", "units"], cwd=path, check=True)
        subprocess.run([path / "units"], cwd=path, check=True)
    print(f"{len(checks)} native reserve cases, {3 * len(checks)} reserve decisions across four markets")


if __name__ == "__main__":
    main()


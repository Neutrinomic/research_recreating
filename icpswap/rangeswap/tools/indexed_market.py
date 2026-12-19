"""Prepare the previous registered-market rehearsal with the new pinned inputs.

The original test remains immutable. The new test exercises guarded owner
withdrawals as well as economic replay through the original client.
"""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
UP = ROOT / "services/upgrades"
PINS = {
    "candidate10/rangeswap": "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5",
    "upgrade1011/rangeswap": "c57eccba9cc3e47c253fe6c226351631ce361c3d92a1ddc8ff5a429c263df447",
    "reg11/qualified1/build/registry": "7a659d288a7f632dd7bdbaffa080078f7873ca0ff3e05944451fadabb286e116",
    "index/catalog-growth-v1/build/catalog": "841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62",
    "fees/guarded9/build/fees": "523f988d5f5a21569e03aef56825ab4171d695b753c55e8aa857954ea3320231",
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare(growth=False, strict=False):
    registry = "reg11/qualified1/build"
    pins = PINS
    name = "market-indexed.mjs"
    if growth or strict:
        registry = "reg11-strict/release/build" if strict else "registry-growth/integrated/qualified1/build"
        digest = ("32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739" if strict else
                  "48af7361ba63e83739bfe50d72dfec53c4218c8273d8223ff685543be7d2febf")
        pins = dict((registry + "/registry", digest) if k.endswith("/registry") else (k, v)
                    for k, v in PINS.items())
        name = "market-indexed-strict.mjs" if strict else "market-indexed-growth.mjs"
    source = UP / "market-keep.mjs"
    if sha(source) != "f2e283d3e4faba880421001aaaa2155f66e9e8df10b38733e373d6e1533a3063":
        raise ValueError("unreviewed market template")
    for path, digest in pins.items():
        manifest = OUT / (path + ".manifest.json")
        if sha(manifest) != digest or sha(OUT / (path + ".wasm")) != json.loads(manifest.read_bytes())["wasmSha256"]:
            raise ValueError(path)
    text = source.read_text()
    for old, new in [
        ("candidate8", "candidate10"), ("upgrade89", "upgrade1011"),
        ("registry/guarded9-main/build", registry),
        ("index/consent/build", "index/catalog-growth-v1/build"),
        ("fees/joined9/build", "fees/guarded9/build"),
        ("island.artifacts(8,9)", "island.artifacts(10,11)"),
        ("assert.equal(await lp('submit',payout),0);", """const cap=await lp('admission_capacity'), terms=await lp('pool_terms');
    const guarded={
      id:payout.id,zero_for_one:i===0,ledger:bytes(coin.id),amount,
      fee0:a.fee,fee1:b.fee,expires:payout.expires,storage_mode:0,attempts:8,
      available:amount,reserved:0n,pending:cap.pending,epoch:terms.epoch
    };
    assert.deepEqual([cap.extended,cap.exit_only,cap.pending],[false,false,0]);
    const stale=await lp('withdraw_guarded',{...guarded,available:amount+1n});
    assert.equal(stale.reason,'stale_exit_terms');
    assert.deepEqual(await lp('balances'),balance);
    assert.equal((await lp('withdraw_guarded',guarded)).code,0);"""),
    ]:
        if old not in text:
            raise ValueError(old)
        text = text.replace(old, new)
    for old, new in zip([
        "candidate8/rangeswap", "upgrade89/rangeswap", "registry/guarded9-main/build/registry",
        "index/consent/build/catalog", "fees/joined9/build/fees"
    ], pins, strict=True):
        original = sha(OUT / (old + ".manifest.json"))
        if text.count(original) != 1:
            raise ValueError(old)
        text = text.replace(original, pins[new])
    text = text.replace("'../", "'../../").replace("'./coordinator.mjs'", "'../coordinator.mjs'")
    text = text.replace("'./pocket.mjs'", "'../pocket.mjs'")
    dest = UP / "target" / name
    dest.parent.mkdir(exist_ok=True)
    if dest.exists():
        if dest.read_text() != text:
            raise ValueError("existing scenario differs")
    else:
        with dest.open("x") as stream:
            stream.write(text)
    print(sha(dest), dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group()
    options.add_argument('--growth', action='store_true', help='use the initial V2 registry')
    options.add_argument('--strict', action='store_true', help='use V2 with two-way entitlement checks')
    prepare(**vars(parser.parse_args()))

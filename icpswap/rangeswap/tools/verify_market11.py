"""Recheck the registered-market reports and ledger accounting from local files."""
from hashlib import sha256
import json
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
OUT = APP / "target"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
FIXTURE = "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"
IMAGES = {
    "from": ("candidate10/rangeswap", "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5"),
    "to": ("upgrade1011/rangeswap", "c57eccba9cc3e47c253fe6c226351631ce361c3d92a1ddc8ff5a429c263df447"),
    "fresh": ("candidate11/rangeswap", "d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64"),
    "v1": ("reg11/qualified1/build/registry", "7a659d288a7f632dd7bdbaffa080078f7873ca0ff3e05944451fadabb286e116"),
    "v2": ("registry-growth/integrated/qualified1/build/registry", "48af7361ba63e83739bfe50d72dfec53c4218c8273d8223ff685543be7d2febf"),
    "strict": ("reg11-strict/release/build/registry", "32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739"),
    "catalog": ("index/catalog-growth-v1/build/catalog", "841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62"),
    "fees": ("fees/guarded9/build/fees", "523f988d5f5a21569e03aef56825ab4171d695b753c55e8aa857954ea3320231"),
}
CASES = {
    "liquidity": ("v2", "liquidity-client/scenario"),
    "positions": ("v2", "liquidity-client/positions-scenario"),
    "replacement": ("v2", "liquidity-client/replacement-scenario"),
    "market": ("fees", "fees/test/market"),
    "overflow": ("fees", "fees/test/overflow"),
    "consent": ("catalog", "index/test/consent"),
    "discovery": ("catalog", "index/test/discovery"),
}


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(p):
    return sha256(p.read_bytes()).hexdigest()


def ref(p):
    return dict(path=str(p), bytes=p.stat().st_size, sha256=digest(p))


def images():
    hashes = {}
    for key, (base, pin) in IMAGES.items():
        path = OUT / (base + ".manifest.json")
        require(digest(path) == pin, path)
        wasm = digest(OUT / (base + ".wasm"))
        require(wasm == json.loads(path.read_bytes())["wasmSha256"], key)
        hashes[key] = wasm
    require(digest(OUT / "ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm") == FIXTURE, "fixture")
    return hashes


def read(stem, key, scenario, hashes, checks):
    report = OUT / (stem + ".json")
    log = OUT / (stem + ".log")
    data = json.loads(report.read_bytes())
    script = APP / "services" / (scenario + ".mjs")
    require(data["status"] == "PASS" and data["assertionsPassed"] is True, stem)
    require(data["scenario"] == ref(script) and data["pocketIc"]["sha256"] == HOST, stem)
    require(data["artifact"] == ref(OUT / (IMAGES[key][0] + ".manifest.json")), key)
    require(data["installedWasmSha256"] == hashes[key], stem)
    checks[stem] = dict(report=digest(report), log=digest(log), scenario=digest(script))
    return log.read_text()


def result(hashes, registry):
    return {**{k: hashes[k] for k in ("from", "to", "fees", "catalog")},
            "ledger": FIXTURE, "registry": hashes[registry], "atFreeze": 22, "records": 35,
            "gross": ["49939", "10099"], "receiver": "9", "redeemed": [[1, "19900"]],
            "retained": ["2", "1"]}


def run(hashes, registries):
    checks = {}
    for registry, tag in registries:
        name = "market-indexed" + tag
        log = read(name + "11", "fees", "upgrades/target/" + name, hashes, checks)
        evidence = [json.loads(row.removeprefix("MARKET_KEEP ")) for row in log.splitlines()
                    if row.startswith("MARKET_KEEP ")]
        require(evidence == [result(hashes, registry)], name)
    for target, tag in [("v2", ""), ("strict", "strict-")]:
        for name, (key, script) in CASES.items():
            text = read("joined11-" + tag + name, target if key == "v2" else key, script, hashes, checks)
            require(hashes["fresh"] in text and FIXTURE in text, name)
            require(key == "v2" or hashes[target] in text, name)
            require(name != "market" or hashes["catalog"] in text, name)
    root = APP / "services/creator/growth"
    template = root / "scenario.mjs"
    require(digest(template) == "6f319d2f7193fe44e86d6a8e7d65aef7018a843494e864ba2db295cc71d2940f", template)
    client = (template.read_text().replace("'../", "'../../").replace("'./client.mjs'", "'../client.mjs'")
              .replace(hashes["v2"], hashes["strict"]).replace(hashes["from"], hashes["fresh"])
              .replace(IMAGES["from"][1], IMAGES["fresh"][1]).replace("target/candidate10", "target/candidate11"))
    require((root / "target/strict11.mjs").read_text() == client, "new client bindings")
    text = read("joined11-strict-creator", "strict", "creator/growth/target/strict11", hashes, checks)
    require(FIXTURE in text, "creator ledger")
    return checks


if __name__ == "__main__":
    pins = images()
    trials = run(pins, [("v1", ""), ("v2", "-growth"), ("strict", "-strict")])
    print(json.dumps(dict(scope="PocketIC, fixture ledgers, registered market", pocket_ic=HOST,
                          images=pins, economics=result(pins, "strict"), checks=trials),
                     sort_keys=True, indent=2))

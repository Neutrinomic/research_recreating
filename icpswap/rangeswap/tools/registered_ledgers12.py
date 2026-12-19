"""Verify the stored C12/strict V2 receipt trio, or repeat it in a fresh local directory."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

APP = Path(__file__).resolve().parents[1]
OUT = APP / "services/receipts/registered12"
OLD = OUT.with_name("registered")
EVIDENCE = APP / "evidence/registered12.json"
POOL = "14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a"
REGISTRY = "17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a"
POOL_PIN = "52c1d136ba6a5a4c7e3883d69587dbc6aee8e97c4b114728d4e8dfe356b4b7f6"
REG_PIN = "32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739"
IMAGES = {
    "pool": ("candidate12/rangeswap", POOL_PIN, POOL),
    "registry": ("reg11-strict/release/build/registry", REG_PIN, REGISTRY),
}
TESTS = {"official": "pool", "receipts": "pool", "route": "registry"}
HOST = {
    "pocket-ic": "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
    "node": "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
    "cdk-rsx": "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
}
WALLET = {
    "accounting": "68587bff8117a1fb71e36ff956e2cdb0f8852c6271a591f7737a2d045e28728f",
    "funding": "2c707288f8466964d26b31cd9856e24161fd73b951cd0cbd79f220d2cadb8a45",
    "funding-journal": "073cc58bc31b99eded0f3b3cff0fad643dd96982a4eed4625b24972a0bf2fdc1",
    "prices": "920b7301930cbf20d4135da500cf792969af2a9997e65e7fe2345a011dc02211",
    "wallet": "a62376135556742d448c9b50b8d278b77050e7597a4eaf068cb5e903f70eec74",
}
SUMS = {
    "2026-03-09": "4d0d9b3648e30672a3157ad47085f8c2ea2004a8087c89caae8f0137d1168104",
    "2026-02-02": "4fd36cc254279fd3a24ce81bcefb3cf7781a0950ca071eb1ed727b7738797d01",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def ref(path):
    return dict(path=str(path), bytes=path.stat().st_size, sha256=digest(path))


def manifest(key):
    return APP / "target" / (IMAGES[key][0] + ".manifest.json")


def inputs():
    # The reviewed C11 templates are data. Do not execute their preparation script.
    old = OLD / "bindings.json"
    require(digest(old) == "1af7a49a85419d49e155ccd5d321c6ec28bead8faffa7e38137d11c5b8f7b89d", old)
    prior = json.loads(old.read_bytes())
    pins = dict(prior["inputs"])
    pins.update({f"test/wallet/{k}.mjs": v for k, v in WALLET.items()})
    pins[str(old.relative_to(APP))] = digest(old)
    for name in TESTS:
        template = OLD / f"{name}.mjs"
        pins[str(template.relative_to(APP))] = prior["tests"][name]["scenario"]
        expected = (template.read_text().replace(prior["pool"], POOL)
                    .replace("target/candidate11/", "target/candidate12/")
                    .replace("d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64", POOL_PIN))
        require((OUT / template.name).read_bytes() == expected.encode(), name)
    for key, (base, pin, wasm) in IMAGES.items():
        path = manifest(key)
        require(digest(path) == pin, path)
        m = json.loads(path.read_bytes())
        require(m["wasmSha256"] == wasm and m["features"] == [] and m["sourceUnchangedDuringBuild"] is True, key)
        for ext in ("wasm", "wire.json", "wire.ts", "wire.codec.mjs", "wire.runtime.mjs"):
            f = APP / "target" / (base + "." + ext)
            item = ref(f)
            rows = [o for o in m["outputs"] if o["path"] == item["path"]]
            require(len(rows) == 1 and all(rows[0][k] == v for k, v in item.items()), f)
            if ext == "wasm":
                require(item["sha256"] == wasm, key)
    fixture = prior["fixture"]
    pins["target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"] = fixture
    for release in prior["ledgerHashes"]:
        tag = release["tag"]
        path = f"target/official/{tag}-"
        pins[path + "SHA256SUMS"] = SUMS[tag]
        require(digest(APP / (path + "SHA256SUMS")) == SUMS[tag], tag)
        lines = (APP / (path + "SHA256SUMS")).read_text().splitlines()
        assets = {asset: sha for sha, asset in (line.split() for line in lines)}
        require(len(lines) == len(assets) and assets["ic-icrc1-archive.wasm.gz"] == release["archiveHash"], tag)
        require(assets["ic-icrc1-ledger.wasm.gz"] == release["ledger"], tag)
        for asset in ("ledger.did", "ic-icrc1-ledger.wasm.gz"):
            pins[path + asset] = assets[asset]
    for path, pin in pins.items():
        require(digest(APP / path) == pin, path)
    pins["tools/registered_ledgers12.py"] = digest(Path(__file__))
    return dict(pool=POOL, registry=REGISTRY, fixture=fixture, ledgerHashes=prior["ledgerHashes"],
                manifests={k: v[1] for k, v in IMAGES.items()}, inputs=pins)


def check(name, row, log, data):
    key = TESTS[name]
    require(row["status"] == "PASS" and row["assertionsPassed"] is True, name)
    require(row["scenario"] == ref(OUT / (name + ".mjs")), "scenario")
    require(row["artifact"] == ref(manifest(key)), "artifact")
    require(row["installedWasmSha256"] == IMAGES[key][2], "installed Wasm")
    require(row["pocketIc"]["sha256"] == HOST["pocket-ic"], "PocketIC")

    def event(label):
        matches = [line[len(label) + 1:] for line in log.splitlines() if line.startswith(label + " ")]
        require(len(matches) == 1, label)
        return json.loads(matches[0])

    joined = dict(pool=POOL, registry=REGISTRY, creation="9")
    releases = [dict(tag=r["tag"], ledger=r["ledger"], sums=SUMS[r["tag"]]) for r in data["ledgerHashes"]]
    if name == "route":
        require(event("STANDARD") == dict(**joined, ledger=releases[0]["ledger"], stagingCredit=98,
                pullCredit=100, newAllowance=102, wallet=9794, vault=198, reservedOther=70,
                admissionCalls=3, retries=0), "funding route")
        return
    require(event("REGISTERED_ICRC") == dict(**joined, priceLedger=data["fixture"]), "strict registration")
    opened = event("Activated empty pool")
    require(opened["pool"] == POOL and opened["initialInventory"] == opened["initialVaults"] == [0, 0]
            and opened["lpAmount"] == 2996 and opened["liquidity"] == 1000215, "activation")
    require(event("Official ICRC ledgers") == dict(pool=POOL, releases=releases, ledgerBlocks=[14, 4],
            heldAfterForeignReceipt=198), "official ledger history")
    if name == "receipts":
        require(event("Certified recovery") == dict(pool=POOL, index=5, credit=100, replay=False,
                controls=22, archivedA=10), "certified recovery")
        require(log.splitlines().count("Verified February archive " + data["ledgerHashes"][1]["archiveHash"]) == 1,
                "February archive")


def verify(directory):
    data = inputs()
    results = {}
    for name in TESTS:
        report = directory / f"{name}.json"
        log = directory / f"{name}.log"
        row = json.loads(report.read_bytes())
        check(name, row, log.read_text(), data)
        results[name] = dict(report=digest(report), log=digest(log), scenario=row["scenario"]["sha256"],
                             submittedTicks=row["ticks"]["submitted"])
    return dict(**data, tests=results)


def repeat():
    inputs()
    commands = {}
    for name, pin in HOST.items():
        binary = (os.environ.get("POCKET_IC_BIN") if name == "pocket-ic" else None) or shutil.which(name)
        require(binary and digest(Path(binary)) == pin, name)
        commands[name] = str(Path(binary).absolute())
    directory = Path(tempfile.mkdtemp(dir=OUT / "target", prefix="repeat-"))
    env = dict(os.environ, TMPDIR=str(directory), npm_config_offline="true", CARGO_NET_OFFLINE="true")
    print(f"Fresh local run in {directory}", flush=True)
    for name, key in TESTS.items():
        with (directory / f"{name}.log").open("xb") as log:
            subprocess.run([commands["cdk-rsx"], "test", "--artifact", manifest(key),
                            "--scenario", OUT / f"{name}.mjs", "--pocket-ic", commands["pocket-ic"],
                            "--output", directory / f"{name}.json"], check=True,
                           cwd=APP, env=env, stdout=log, stderr=subprocess.STDOUT)
    result = verify(directory)
    with (directory / "bindings.json").open("x") as dest:
        print(json.dumps(result, indent=2), file=dest)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--run", action="store_true", help="repeat all three tests with local PocketIC")
    mode.add_argument("--json", action="store_true", help="emit freshly computed bindings for the stored reports")
    args = parser.parse_args()
    checked = repeat() if args.run else verify(OUT / "target")
    if args.json:
        print(json.dumps(checked, indent=2))
    else:
        if not args.run:
            require(checked == json.loads(EVIDENCE.read_bytes()), EVIDENCE)
        print("PASS C12 and strict V2", ", ".join(checked["tests"]))

"""Replay the two four-service market checks on isolated local PocketIC."""
import argparse
from hashlib import file_digest, sha256
import json
from pathlib import Path
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
OLD = APP / "services/fees-v5/market"
DRIVER = OLD.parent / "test/market.mjs"
RECORDS = HERE / "records"
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PIC = Path("/home/devbox/.local/bin/pocket-ic")
NODE = Path("/run/current-system/sw/bin/node")
BW = Path("/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap")
REPORT = "d8b76ae22d3f8b629f4db74de6619f5c8112f430c3fea1cb36d1d93df62c5de6"
LOGS = {
    "market": "5ab93a09d9cf40c5c245cd37e0aa42e1306985ca8722398727a0c385c39ad46a",
    "market_repeat": "ef2db41c3b1e70573dedec1501757cb3f24fdccc785ac2c8d6f34f50f94ef9a2",
}
V6 = dict(file="services/registry-v6/target/exact/build/registry.manifest.json",
          manifest="151dc0c0f2473a528e18443b6a0cb8db073e620a0f0520ea87c174b3e943861a",
          wasm="d90e2bcbb9c16f2ffca3b0e804c12c5b4afe6afeb6794cf965751296f1832cf2")


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(path):
    require(path.is_file() and path.resolve(strict=True) == path, path)
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def checked(path, pin):
    require(digest(path) == pin, path)
    return path.read_bytes()


def inputs():
    old = json.loads(checked(OLD / "evidence.json",
                             "5d8dd22ee4492baa84571bc84725612d5f13a1f0184beb0de410b01a2c981a5e"))
    require(digest(CLI) == old["cli"] and digest(PIC) == old["pocketIc"], "local CLI and PocketIC")
    require(digest(BW) == "3d619661c3c86317b436eb3074712e3a92eb9392a8231623fb4bc30df4175ea4", BW)
    require(digest(NODE.resolve()) == "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c", NODE)
    ledger = APP / "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"
    require(digest(ledger) == old["fixtureLedger"], ledger)
    pins = {k: old["inputs"][k] for k in ("pool", "catalog", "feesV5")}
    pins["registry"] = V6
    for key, pin in pins.items():
        path = APP / pin["file"]
        manifest = json.loads(checked(path, pin["manifest"]))
        require(manifest["sourceUnchangedDuringBuild"] is True and manifest["wasmSha256"] ==
                pin["wasm"] == digest(path.with_name(path.name.replace(".manifest.json", ".wasm"))), key)
        for row in manifest["outputs"]:
            file = Path(row["path"])
            require(file.parent == path.parent and digest(file) == row["sha256"]
                    and file.stat().st_size == row["bytes"], file)
        if key == "feesV5":
            # The pinned receiver manifest uses the historical build label services/fees.
            files = [DRIVER.parent / (s + ".mjs") for s in ("market", "registry", "protocol", "rehearse")]
            files += [APP / p for p in ("services/registry/test/rehearse.mjs", "services/registry/test/wallet.mjs",
                                       "test/chunked.mjs", "peers/ledger/idl.mjs")]
            sources = {s["path"]: s["sha256"] for s in manifest["sources"]}
            for file in files:
                require(digest(file) == sources[str(file).replace("/fees-v5/", "/fees/")], file)
    for key, pin in {
        "services/fees-v5/test": "b4eef6a0ec5755d1690a6d0380d477af5eba01002a8cbbdc28c030860c513c12",
        "services/registry/test": "8a01d84fe2cf6e7d6c6fbd40cc4eed9fd2e17eeae30dc0b6ce17649751b0d512",
        "test": "6df784ec4bcf5d8de588beda5e7c08704915f1d8d3fb234a336abddce8efc460",
    }.items():
        root = (APP / key / "node_modules").resolve(strict=True)
        files = {str(f.relative_to(root)): digest(f) for f in root.rglob("*") if f.is_file()}
        require(sha256(json.dumps(files, sort_keys=True).encode()).hexdigest() == pin, root)
    templates = {}
    for name, pin in LOGS.items():
        checked(OLD / "records" / (name + ".json"), REPORT)
        text = checked(OLD / "records" / (name + ".log"), pin).decode().splitlines()
        require(text.pop().endswith("/" + name + ".json"), name)
        templates[name] = [s.replace(old["inputs"]["registry"]["wasm"], V6["wasm"]) for s in text]
    require(templates["market"] == templates["market_repeat"], "old market repeat")
    return pins, templates


def run(out, pins):
    env = dict(PATH=str(NODE.parent), HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               npm_config_offline="true", POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib")
    for key in ("pool", "catalog", "registry"):
        env["RANGESWAP_" + key.upper() + "_DIR"] = str((APP / pins[key]["file"]).parent)
    for name in LOGS:
        with (out / (name + ".log")).open("xb") as log:
            subprocess.run([BW, "--unshare-net", "--die-with-parent", "--ro-bind", "/", "/",
                            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
                            "--bind", out, out, "--chdir", OLD, CLI, "test",
                            "--artifact", APP / pins["feesV5"]["file"], "--scenario", DRIVER,
                            "--pocket-ic", PIC, "--output", out / (name + ".json")],
                           env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, check=True)


def check(out, templates):
    require(out.parent == HERE and out.resolve() == out and {p.name for p in out.iterdir()} ==
            {name + suffix for name in LOGS for suffix in (".log", ".json")}, "market records")
    for name in LOGS:
        path = out / (name + ".json")
        checked(path, REPORT)
        log = out / (name + ".log")
        expected = templates[name] + [f"Local fresh-install test passed. Report: {path}"]
        require(digest(log) == sha256(("\n".join(expected) + "\n").encode()).hexdigest(), log)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--capture", action="store_true", help="create the retained reports once")
    mode.add_argument("--run", action="store_true", help="also repeat both tests in fresh scratch space")
    mode.add_argument("--verify", action="store_true", help="check the retained records only (default)")
    args = parser.parse_args()
    pins, templates = inputs()
    if args.capture:
        RECORDS.mkdir()
        run(RECORDS, pins)
    check(RECORDS, templates)
    if args.run:
        with tempfile.TemporaryDirectory(dir=HERE) as directory:
            run(Path(directory), pins)
            check(Path(directory), templates)
    print("PASS market and market_repeat match the pinned V5 results with registry V6")

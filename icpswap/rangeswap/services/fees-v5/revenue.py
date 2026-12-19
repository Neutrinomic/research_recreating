"""Replay both archived-revenue journeys unchanged except the receiver pins."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
import sys
sys.path.insert(0, str(ROOT))
from verify_archive import digest, read, require, APP, OLD, NEW, NEXT, BASE

PRODUCT = ROOT.parent / "receipts/revenue"
REGISTRY = APP / "target/reg14-strict/final/build/registry.manifest.json"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
SCRIPTS = ("market", "payments", "registered", "controls", "rows", "select", "recovery")
CASES = ("checkpoint", "genesis")


def inputs():
    require(digest(PRODUCT / "SHA256SUMS") ==
            "868723d0d27d867cfe649b59043a2bf97d064a25bb2d236b7b6fe5cdd5d9183b", "prior receipts")
    for file in ("SHA256SUMS", "dependencies.sha256"):
        for line in (PRODUCT/file).read_text().splitlines():
            h, name = line.split("  ")
            require(digest(PRODUCT/name) == h, name)
    require(digest(NEW/"fees.manifest.json") == NEXT, "candidate manifest")
    wasm = digest(NEW/"fees.wasm")
    require(wasm == read(NEW/"fees.manifest.json")["wasmSha256"], "candidate Wasm")
    expected = read(PRODUCT/"evidence.json")["installed"]
    require(set(expected) == set(CASES), "both receipt paths")
    sources = {f"{s}.mjs": (PRODUCT/f"{s}.mjs").read_text() for s in SCRIPTS}
    text = sources["market.mjs"]
    prior = digest(OLD/"fees.wasm")
    for before, after in (("fees-v4/target/", "fees-v5/target/"), (BASE, NEXT), (prior, wasm)):
        require(text.count(before) == 1, before)
        text = text.replace(before, after)
    sources["market.mjs"] = text
    for case in CASES:
        require(expected[case]["receiver"] == prior, "predecessor")
        expected[case]["receiver"] = wasm
    return sources, expected


def run():
    cli = Path(shutil.which("cdk-rsx")).resolve()
    pic = Path(os.environ["POCKET_IC_BIN"]).resolve()
    require(digest(cli) == CLI and digest(pic) == POCKET, "local tools")
    sources, _ = inputs()
    output = Path(tempfile.mkdtemp(dir=ROOT/"target",prefix="revenue-"))
    print(output,flush=True)
    env = dict(os.environ, CARGO_NET_OFFLINE="true", npm_config_offline="true")
    with tempfile.TemporaryDirectory(dir=PRODUCT.parent, prefix=".v5-replay-") as work:
        for name, text in sources.items():
            (Path(work)/name).write_text(text)
        for case in CASES:
            env["RANGESWAP_REVENUE_MODE"] = case
            with (output/(case+".log")).open("xb") as log:
                subprocess.run([cli, "test", "--artifact", REGISTRY, "--scenario", "registered.mjs",
                                "--pocket-ic", pic, "--output", output/(case+".json")], cwd=work,
                               check=True, stdout=log, stderr=subprocess.STDOUT, env=env)
    return output


def verify(folder):
    sources, expected = inputs()
    from hashlib import sha256
    result = {}
    for case in CASES:
        report = read(folder/(case+".json"))
        log = (folder/(case+".log")).read_text().splitlines()
        require(report["status"] == "PASS" and report["assertionsPassed"] is True and
                report["scenario"]["sha256"] == sha256(sources["registered.mjs"].encode()).hexdigest() and
                report["artifact"]["sha256"] == digest(REGISTRY) and
                report["installedWasmSha256"] == expected[case]["registry"] and
                report["pocketIc"]["sha256"] == POCKET, case)
        rows = [json.loads(line[len("REVENUE_RECEIPTS "):]) for line in log if line.startswith("REVENUE_RECEIPTS ")]
        require(json.dumps(rows,sort_keys=True) == json.dumps([expected[case]],sort_keys=True),case+" economics")
        result[case] = rows[0]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check",type=Path)
    folder = parser.parse_args().check or run()
    print(json.dumps(verify(folder), indent=2))

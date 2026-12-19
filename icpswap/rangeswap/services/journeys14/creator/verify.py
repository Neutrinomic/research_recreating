"""Reproduce the guarded creator journeys with the C14 pool and V5 registry."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
PRICING = APP / "services/creator/pricing"
OLD = PRICING / "target/release"
SCRIPTS = HERE / "target/inputs"
POOL = APP / "target/candidate14/rangeswap.manifest.json"
REG = APP / "target/reg14-strict/final/build/registry.manifest.json"
POOL_WASM = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
REG_WASM = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
BANK = "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"
HOST = Path("/home/devbox/.local/bin/pocket-ic")
CLI = HOST.with_name("cdk-rsx")
NODE = Path("/run/current-system/sw/bin/node")
PINS = {
    HOST: "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
    CLI: "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    NODE: "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
    POOL: "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a",
    REG: "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1",
    OLD / "report.json": "ead5f21427cebf8a89fd9f1b986fee06b1b24c104ff97b7c74fea188dc293773",
    OLD / "client.log": "1a4fab1d7f65a1245626f0cc1e481ac40b27b1fc997427b390b91591ca66dcdd",
    HERE / "identity.mjs": "3425106aac34ac1671344f75d65531363d05a5280a328d13897a124810771254",
}
MODULES = {
    "services/creator": "6a786c2395913306f491898500f38ce4ed21e46ea6e2308c0f19008b8bb5d1db",
    "services/registry/test": "8a01d84fe2cf6e7d6c6fbd40cc4eed9fd2e17eeae30dc0b6ce17649751b0d512",
    "test": "6df784ec4bcf5d8de588beda5e7c08704915f1d8d3fb234a336abddce8efc460",
}
CASES = {"activation": SCRIPTS / "scenario.mjs", "replay": SCRIPTS / "scenario.mjs",
         "overlap": SCRIPTS / "overlap.mjs", "identity": HERE / "identity.mjs"}


def require(ok, label):
    if not ok:
        raise ValueError(f"Unexpected {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def identity(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def inputs():
    for path, pin in PINS.items():
        require(digest(path) == pin, path)
    for path, wasm in [(POOL, POOL_WASM), (REG, REG_WASM)]:
        m = json.loads(path.read_bytes())
        require(path.resolve() == path and m["wasmSha256"] == wasm, path)
        for ext in ["wasm", "wire.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs"]:
            f = path.with_name(path.name.split(".")[0] + "." + ext)
            require(f.resolve() == f and identity(f) in m["outputs"], f)
            if ext == "wasm":
                require(digest(f) == wasm, f)
    for name, pin in MODULES.items():
        root = APP / name / "node_modules"
        tree = {str(f.relative_to(root)): digest(f) for f in root.rglob("*") if f.is_file()}
        require(sha256(json.dumps(tree, sort_keys=True).encode()).hexdigest() == pin, root)
    proof = json.loads((OLD / "report.json").read_bytes())
    require(proof["status"] == "checks-passed" and not proof["skipped"], "prior pricing proof")
    for source, pin in proof["inputs"].items():
        require(digest(PRICING / source) == pin, source)
    # The reviewed clients, helper sources, locks and ledger remain unchanged.
    # The old image directories are replaced by the two manifest checks above.
    for line in (PRICING / "proof/dependencies.sha256").read_text().splitlines():
        pin, name = line.split()
        if not name.startswith(("../../../target/candidate13/", "../../../target/reg13-strict/")):
            require(digest(PRICING / name) == pin, name)
    return proof["inputs"]


def retarget(name):
    original = (PRICING / name).read_bytes()
    # Generated files sit two directories deeper than the source scenarios.
    edits = {
        b"'./client.mjs'": b"'../../../../creator/pricing/client.mjs'",
        b"'../../registry/test/": b"'../../../../registry/test/",
        b"'../../../test/chunked.mjs'": b"'../../../../../test/chunked.mjs'",
        b"'../../../target/candidate13/'": b"'../../../../../target/candidate14/'",
        b"b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711": POOL_WASM.encode(),
        b"c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4": REG_WASM.encode(),
    }
    if name == "scenario.mjs":
        edits.update({
            b"703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1": PINS[POOL].encode(),
            b"C13/V4": b"C14/V5", b"through V4 activation.": b"through V5 activation.",
        })
    else:
        edits[b"PROMPT13"] = b"PROMPT14"
    result = original
    for old, new in edits.items():
        require(old in result, old)
        result = result.replace(old, new)
    return result


def scripts(prepare):
    require(SCRIPTS.resolve() == SCRIPTS, SCRIPTS)
    if prepare:
        SCRIPTS.mkdir(parents=True, exist_ok=True)
    for path in [HERE / "node_modules", SCRIPTS / "node_modules"]:
        modules = PRICING.parent / "node_modules"
        if prepare and not path.exists():
            path.symlink_to(modules, target_is_directory=True)
        require(path.resolve() == modules, path)
    for name in ["scenario.mjs", "overlap.mjs"]:
        path, data = SCRIPTS / name, retarget(name)
        if prepare and not path.exists():
            with path.open("xb") as f:
                f.write(data)
        require(path.resolve() == path and path.read_bytes() == data, path)


def run(out):
    out.mkdir()
    work = out / "tmp"
    work.mkdir()
    env = dict(PATH=f"{NODE.parent}:{CLI.parent}", HOME=str(work), TMPDIR=str(work), LANG="C.UTF-8",
               POCKET_IC_BIN=str(HOST), POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib",
               RANGESWAP_POOL_DIR=str(POOL.parent))
    commands = {"client": [NODE, "--test", "--test-reporter=spec", PRICING / "client.test.mjs"]}
    for name, module in CASES.items():
        commands[name] = [CLI, "test", "--artifact", REG, "--pocket-ic", HOST,
                          "--scenario", module, "--output", out / (name + ".json")]
    for name, command in commands.items():
        with (out / (name + ".log")).open("xb") as stream:
            subprocess.run(command, cwd=work, env=env, stdout=stream, stderr=subprocess.STDOUT, check=True)


def native(path):
    lines = path.read_text().splitlines()
    labels = [line.rsplit(" (", 1)[0] for line in lines if line.startswith("✔ ")]
    require(len(labels) == 29 and lines[-8:-1] == [
        "ℹ tests 29", "ℹ suites 0", "ℹ pass 29", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0"
    ], path)
    return labels


def evidence(out, reviewed):
    names = native(out / "client.log")
    require(names == native(OLD / "client.log"), "native checks")
    reports = {}
    observations = {}
    for name, module in CASES.items():
        report = out / (name + ".json")
        raw = json.loads(report.read_bytes())
        require(raw["status"] == "PASS" and raw["assertionsPassed"] is True
                and raw["artifact"] == identity(REG) and raw["scenario"] == identity(module)
                and raw["pocketIc"] == identity(HOST) and raw["installedWasmSha256"] == REG_WASM
                and raw["ticks"]["submitted"] >= 70
                and raw["ticks"]["asynchronous"] == raw["ticks"]["completed"], report)
        first, message, last = (out / (name + ".log")).read_text().splitlines()
        require(first.endswith("verified. " + BANK) and last == f"Local fresh-install test passed. Report: {report}", name)
        if name == "overlap":
            observations[name] = json.loads(message.removeprefix("PROMPT14 "))
            require(observations[name] == dict(poolHash=POOL_WASM, staleDeclineReleased=2,
                                               acceptedResumed=2, returned=3, net=6), name)
        elif name == "identity":
            observations[name] = json.loads(message.removeprefix("RETURN14 "))
            require(observations[name] == dict(staleOwnerRejected=True, repriced=5, credit=3, recovered=3,
                                               restored=8, net=6, paidBlock="5"), name)
        else:
            require(message == "Verified stale 8/6 refusal, post-insert guard, return and reconciled exit offline, "
                    "then 8/8 at 0.25 through V5 activation.", name)
            observations["activation"] = message
        reports[name] = digest(report)
    require(reports["activation"] == reports["replay"], "independent activation reports")
    return dict(status="PASS", scope="Local PocketIC only", native=len(names),
                verifier=digest(Path(__file__)), inputs={p.name:v for p,v in PINS.items()},
                images=dict(registry=REG_WASM,pool=POOL_WASM,ledger=BANK), modules=MODULES,
                pricing={k:v for k,v in reviewed.items() if k.endswith(".mjs")},
                adapted={p.name:digest(p) for p in [CASES["activation"], CASES["overlap"]]},
                reports=reports, observed=observations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prepare", action="store_true", help="materialize the two retargeted scenarios")
    mode.add_argument("--run", action="store_true", help="run in a new output directory")
    parser.add_argument("label", nargs="?", default="current")
    opt = parser.parse_args()
    require(re.fullmatch("[a-z0-9][a-z0-9-]{0,40}", opt.label) and opt.label != "inputs", "label")
    out = HERE / "target" / opt.label
    require(out.resolve() == out, out)
    reviewed = inputs()
    scripts(opt.prepare)
    if opt.prepare:
        return
    if opt.run:
        run(out)
        require(inputs() == reviewed, "unchanged inputs")
        scripts(False)
    print(json.dumps(evidence(out, reviewed), indent=2))


if __name__ == "__main__":
    main()

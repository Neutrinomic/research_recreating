"""Replay the 30 V5 checks and two C14 controls on the staged V6 registry.

Run stage.py --verify-only first. With --run, use local PocketIC and a new
target/regression directory. Default and --verify only read retained evidence.
The three self-KEEP tests use V6 on both sides, separate from V5 to V6 tests.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import subprocess


HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
REG = APP / "services/registry"
V5 = APP / "services/registry14"
PRIOR = APP / "target/reg14-strict/final"
BASE = PRIOR / "build/registry.manifest.json"
STAGE = HERE / "target/exact"
IMAGE = STAGE / "build/registry.manifest.json"
OUT = HERE / "target/regression"
CLI = Path("/home/devbox/.cargo/bin/cdk-rsx")
PIC = Path("/home/devbox/.local/bin/pocket-ic")
NODE = Path("/run/current-system/sw/bin/node")
PLAN = "2272ccd306ce63bdfdc54976e686ad561821ecc4ad5fe940918c19bd891fe038"
MATRIX = "162e1dbbef04eb19eff96372179468cbcd90f0adc6b7172d37f330326adb4943"
OLD_LOGS = "968533f3efdcb0ed6ec8f3eafead63d8b92912aaaadd1096306b8d0e47043a63"
POOLS = "422219ff430d8d288a3bc0f14cbf993abbf842ea8a4e2f2df3480094b6ec261d"
C14 = {
    "rotation14-fresh": "f610fb98f509b6e7c756ebb7d37e9ba18eb33242cb953f5cda387d2a95eb5fe1",
    "rotation14-local-direct": "74c33e49653537e2257a8d587b645d48345ddee53e5cb9137c8e5c6090aabf5c",
}


def require(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(data):
    return sha256(data).hexdigest()


def read(path, pin=None):
    require(path.is_file() and path.resolve(strict=True) == path, path)
    data = path.read_bytes()
    if pin is not None:
        require(digest(data) == pin, path)
    return data


def record(path):
    data = read(path)
    return dict(path=str(path), sha256=digest(data), bytes=len(data))


def parse(data):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "duplicate JSON key")
        return dict(pairs)
    return json.loads(data, object_pairs_hook=unique)


def canonical(obj):
    # Boolean checks must also reject the integers 1 and 0.
    return json.dumps(obj, sort_keys=True, allow_nan=False).encode()


def check_image(path, stem, pin=None):
    manifest = parse(read(path, pin))
    require(manifest["sourceUnchangedDuringBuild"] is True and
            manifest["canonicalBuild"]["compatibility"]["status"] == "approved", path)
    outputs = {o["path"]: o for o in manifest["outputs"]}
    require(len(outputs) == len(manifest["outputs"]), path)
    for suffix in ("wasm", "wire.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs"):
        file = path.with_name(f"{stem}.{suffix}")
        actual = record(file)
        require(actual == outputs[str(file)], file)
        if suffix == "wasm":
            require(actual["sha256"] == manifest["wasmSha256"], file)
    return manifest


def environment(plan):
    read(CLI, plan["cliSha256"])
    read(PIC, "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4")
    read(NODE.resolve(strict=True), "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c")
    env = dict(PATH=str(NODE.parent), HOME=str(Path.home()), CARGO_NET_OFFLINE="true",
               npm_config_offline="true", POCKET_IC_BIN=str(PIC),
               POCKET_IC_LIBRARY_PATH="/run/current-system/sw/lib")
    pools = dict(POOL_DIR="candidate9", POOL_FRESH_DIR="candidate10", POOL_SUCCESSOR_DIR="upgrade910")
    pools.update({f"C{n}": f"candidate{n}" for n in range(11, 15)})
    pools.update({f"U{n}": f"upgrade{n}" for n in
                  (1011, 911, 1112, 101112, 91112, 1213, 111213, 10111213, 9111213, 1314)})
    paths = {name: APP / "target" / name / "rangeswap.manifest.json" for name in pools.values()}
    pins = {name: digest(read(path)) for name, path in paths.items()}
    require(digest(canonical(pins)) == POOLS, "17 pool manifests")
    for key, name in pools.items():
        check_image(paths[name], "rangeswap", pins[name])
        env["RANGESWAP_" + key] = str(paths[name].parent)
    return env


def registry(matrix, plan):
    old = check_image(BASE, "registry", matrix["manifest"])
    new = check_image(IMAGE, "registry")
    require(old["wasmSha256"] == matrix["wasm"] != new["wasmSha256"], "registry versions")
    require(new["canonicalBuild"]["compatibility"]["upgrade_from"] == record(BASE), "predecessor")
    prior = parse(read(PRIOR / "candidate.verify",
                       "3669590bc1f6223c40d1be7ebb1c5b4d66e4cf457be2a104a508467fac2851a9"))
    verified = dict(prior, manifest=str(IMAGE), wasm_sha256=new["wasmSha256"])
    require(parse(read(STAGE / "verified.log")) == verified, "V6 verify receipt")
    preflight = parse(read(STAGE / "preflight.log"))
    require(preflight["status"] == "compiler-policy-match" and preflight["baseline"] == prior
            and preflight["candidate"] == verified, "V5 to V6 preflight")

    before = {Path(s["path"]): s for s in old["sources"]}
    after = {Path(s["path"]): s for s in new["sources"]}
    require(len(after) == len(new["sources"]), "unique V6 inputs")
    for key, pin in plan["inputs"].items():
        path = REG / key
        require(before[path]["sha256"] == pin == digest(read(path)), path)
    for path, entry in before.items():
        if path.parent in (REG / "test", V5 / "test") or path in (
                APP / "test/chunked.mjs", APP / "peers/ledger/idl.mjs",
                APP / "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"):
            require(record(path) == entry == after[path], path)
    return record(IMAGE), verified, after


def prepare():
    plan = parse(read(APP / "target/reg14-strict/regression/run/report.json", PLAN))
    matrix = parse(read(V5 / "regression.json", MATRIX))
    names = {row["name"] for row in plan["checks"] if row["kind"] == "installed"}
    require(len(names) == 30 and names == set(matrix["reports"]) and not names.intersection(C14)
            and matrix["previousPlan"] == PLAN, "V5 installed coverage")
    env = environment(plan)
    image, verified, sources = registry(matrix, plan)
    cases, log_pins = {}, {}
    # Use only the pinned reports as templates. Never execute commands in the plan.
    for name, pin in (matrix["reports"] | C14).items():
        folder = PRIOR / "installed" if name in C14 else V5 / "target/exact"
        expected = parse(read(folder / f"{name}.json", pin))
        path = Path(expected["scenario"]["path"])
        require(path.parent == (V5 if name in C14 else REG) / "test" and path.suffix == ".mjs"
                and expected["scenario"] == sources[path] == record(path), name)
        require(expected["status"] == "PASS", name)
        if "stages" in expected:
            stage, = expected["stages"]
            require(stage["verified"] is True, name)
            expected["baseline"] = stage["candidate"] = image
            stage["preflight"]["baseline"] = stage["preflight"]["candidate"] = verified
        else:
            require(expected["assertionsPassed"] is True, name)
            expected.update(artifact=image, installedWasmSha256=verified["wasm_sha256"])
        log = read(folder / f"{name}.log")
        log_pins[name] = digest(log)
        log = log.replace(str(folder).encode(), str(OUT).encode())
        log = log.replace(matrix["wasm"].encode(), verified["wasm_sha256"].encode())
        cases[name] = path, expected, log
    require(digest(canonical(log_pins)) == OLD_LOGS, "V5 logs")
    require(sum("stages" in report for _, report, _ in cases.values()) == 3, "KEEP coverage")
    require(OUT.resolve() == OUT, OUT)
    return env, image, verified, cases


def exercise(env, cases):
    OUT.mkdir()

    def one(name):
        path, expected, _ = cases[name]
        operation = (["upgrade", "rehearse", "--baseline", IMAGE, "--candidate", IMAGE]
                     if "stages" in expected else ["test", "--artifact", IMAGE])
        with (OUT / f"{name}.log").open("xb") as stream:
            subprocess.run([CLI, *operation, "--scenario", path, "--pocket-ic", PIC,
                            "--output", OUT / f"{name}.json"], cwd=REG, env=env, check=True,
                           stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT)

    with ThreadPoolExecutor(max_workers=4) as threads:
        list(threads.map(one, cases))


def replay(image, verified, cases):
    require({p.name for p in OUT.iterdir()} ==
            {name + suffix for name in cases for suffix in (".json", ".log")}, "report inventory")
    reports = {}
    for name, (_, expected, expected_log) in cases.items():
        raw = read(OUT / f"{name}.json")
        require(canonical(parse(raw)) == canonical(expected), name + " report")
        log = read(OUT / f"{name}.log")
        require(log == expected_log, name + " log")
        reports[name] = dict(report=digest(raw), log=digest(log))
    return dict(manifest=image, wasm=verified["wasm_sha256"], previousMatrix=MATRIX,
                poolManifests=POOLS, fresh=29, selfKeep=3, reports=reports)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--run", action="store_true", help="create target/regression once")
    mode.add_argument("--verify", action="store_true", help="read retained reports only (default)")
    args = parser.parse_args()
    inputs = prepare()
    env, image, verified, cases = inputs
    if args.run:
        exercise(env, cases)
        require(prepare() == inputs, "unchanged inputs")
    print(json.dumps(replay(image, verified, cases), indent=2, sort_keys=True))

"""Prepare, run and verify seven offline PocketIC ledger scenarios for C14 and V5."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile


HERE = Path(__file__).absolute().parent
APP = HERE.parents[2]
BASE = APP / "target/registered14v5"
EVIDENCE = HERE / "evidence.json"
OLD = APP / "evidence/registered13v4.json"
TOOL = APP / "tools/registered_ledgers13v4.py"
OLD_SHA = "ee2b856f5ea0eb4fdb298181ad7279a4da80a97a0aec5291464c65d2b16db3a8"
TOOL_SHA = "b24d3cd49523b5d3bc8abac9154d40a714c0fdd30b3f144cf3075d272eb97612"
POOL = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
POOL_PIN = "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a"
REGISTRY = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
REG_PIN = "4ee6ae6f3489ed7d532a1c770793e7f019ad2774dfc541b6c992f72a0f6e3df1"
REG_DIR = "reg14-strict/final/build"
HOST = {
    "pocket-ic": "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
    "node": "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
    "cdk-rsx": "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
}

if sha256(TOOL.read_bytes()).hexdigest() != TOOL_SHA:
    raise ValueError("review the changed historical verifier")
previous = runpy.run_path(str(TOOL))
reader = previous["v3"]
require, digest = reader["require"], reader["digest"]


def inputs(prepare=False):
    old = reader["pinned"](OLD, OLD_SHA)
    require(previous["verify"]() == old, "Build 13 and V4 evidence")
    registry = reader["image"](REG_DIR + "/registry", REG_PIN, REGISTRY)
    pool = reader["image"]("candidate14/rangeswap", POOL_PIN, POOL)
    predecessor = json.loads(registry.read_bytes())["canonicalBuild"]["compatibility"]["upgrade_from"]
    require(predecessor == old["manifests"]["registry"], "V4 registry predecessor")
    folder = registry.parent.parent
    candidate = folder / "candidate.verify"
    preflight = folder / "preflight.log"
    verified = reader["pinned"](candidate, "3669590bc1f6223c40d1be7ebb1c5b4d66e4cf457be2a104a508467fac2851a9")
    compared = reader["pinned"](preflight, "114b489bc74f3fbf3305e6601a772a2189696d16ca8e4edd3328b5a80c74dd56")
    require(compared["status"] == "compiler-policy-match" and compared["candidate"] == verified
            and verified["manifest"] == str(registry) and verified["wasm_sha256"] == REGISTRY,
            "V5 registry preflight")
    require(compared["baseline"] == dict(verified, manifest=predecessor["path"], wasm_sha256=old["registry"]),
            "V4 registry baseline")
    pins = dict(old["inputs"])
    for path in (candidate, preflight):
        pins[str(path.relative_to(APP))] = digest(path)
    pins[str(OLD.relative_to(APP))] = OLD_SHA
    pins[str(TOOL.relative_to(APP))] = TOOL_SHA
    pins[str(Path(__file__).absolute().relative_to(APP))] = digest(Path(__file__))
    for path in old["paths"].values():
        prior = APP / path["directory"]
        folder = BASE / prior.name
        if prepare:
            (folder / "target").mkdir(parents=True, exist_ok=True)
        modules = list(path["tests"])
        if "history" in modules:
            modules.append("provisioned")
        for module in modules:
            name = module + ".mjs"
            template, dest = prior / name, folder / name
            require(digest(template) == pins[str(template.relative_to(APP))], template)
            text = (template.read_text().replace(old["pool"], POOL).replace(old["registry"], REGISTRY)
                    .replace(old["manifests"]["pool"]["sha256"], POOL_PIN)
                    .replace(old["manifests"]["registry"]["sha256"], REG_PIN)
                    .replace("target/reg13-strict/final/build/", "target/" + REG_DIR + "/")
                    .replace("target/candidate13/", "target/candidate14/"))
            if prepare and not dest.exists():
                with dest.open("x") as stream:
                    stream.write(text)
            require(dest.read_bytes() == text.encode(), dest)
            pins[str(dest.relative_to(APP))] = digest(dest)
    dependencies = BASE / "node_modules"
    if prepare and not dependencies.exists():
        dependencies.symlink_to("../../services/receipts/node_modules", target_is_directory=True)
    require(dependencies.resolve(strict=True) == APP / "services/receipts/node_modules", "local SDK")
    data = dict(pool=POOL, poolBytes=(pool.parent / "rangeswap.wasm").stat().st_size,
                registry=REGISTRY, manifests=dict(pool=reader["ref"](pool), registry=reader["ref"](registry)),
                inputs=pins, fixture=old["fixture"], ledgerHashes=old["ledgerHashes"],
                scope=old["scope"], tools=HOST)
    return old, data


def run_group(key, original, data, target, cli, pocket):
    folder = BASE / Path(original["directory"]).name
    target.mkdir(parents=True, exist_ok=True)
    environment = dict(os.environ, TMPDIR=str(target), npm_config_offline="true", CARGO_NET_OFFLINE="true")
    for name in original["tests"]:
        report = target / (name + ".json")
        require(not report.exists(), report)
        primary = "registry" if key == "provision" or name == "route" else "pool"
        print(f"Testing {folder.name}/{name}", flush=True)
        with (target / (name + ".log")).open("xb") as log:
            subprocess.run([cli, "test", "--artifact", data["manifests"][primary]["path"],
                            "--scenario", folder / (name + ".mjs"), "--pocket-ic", pocket,
                            "--output", report], cwd=APP, env=environment, check=True,
                           stdout=log, stderr=subprocess.STDOUT)
        reader["inspect"](folder, target, name, dict(data, admission=key))


def local_run(old, data, capture=False):
    binaries = {}
    for name, pin in HOST.items():
        binary = (os.environ.get("POCKET_IC_BIN") if name == "pocket-ic" else None) or shutil.which(name)
        require(binary and digest(Path(binary)) == pin, name)
        binaries[name] = str(Path(binary).absolute())
    if not capture:
        fresh = Path(tempfile.mkdtemp(dir=BASE, prefix="additional-"))
        print("Fresh run in", fresh, flush=True)
    with ThreadPoolExecutor(max_workers=2) as executor:
        for iteration in (("", "repeat") if capture else ("",)):
            jobs = []
            for key, path in old["paths"].items():
                name = Path(path["directory"]).name
                target = BASE / name / "target" / iteration if capture else fresh / name
                jobs.append(executor.submit(run_group, key, path, data, target,
                                            binaries["cdk-rsx"], binaries["pocket-ic"]))
            for job in jobs:
                job.result()
    if not capture:
        for path in old["paths"].values():
            name = Path(path["directory"]).name
            for test in path["tests"]:
                report = test + ".json"
                require(digest(fresh / name / report) == digest(BASE / name / "target" / report), report)



def rejection_cases(name, folder, earlier, old, specs):
    report = json.loads((folder / "target" / (name + ".json")).read_bytes())
    log = (folder / "target" / (name + ".log")).read_text()
    old_log = (earlier / "target" / (name + ".log")).read_text()
    reason = "registry installation" if specs["admission"] == "provision" else (
        "funding route" if name == "route" else "strict registration")
    changes = [
        ("prior_log", report, old_log, reason),
        ("prior_registry", report, log.replace(REGISTRY, old["registry"]), reason),
        ("prior_pool", report, log.replace(POOL, old["pool"]), reason),
        ("failed_assertions", dict(report, assertionsPassed=False), log, name),
        ("changed_PocketIC", dict(report, pocketIc=dict(sha256="0" * 64)), log, "PocketIC"),
    ]
    if name in ("receipts", "history"):
        changes.extend([
            ("wrong_block", report, log.replace('"index":5', '"index":6'), "certified recovery"),
            ("changed_credit", report, log.replace('"credit":100', '"credit":200'), "certified recovery"),
        ])
    for problem, row, altered, expected in changes:
        try:
            reader["check"](name, row, altered, specs, folder)
        except ValueError as exc:
            require(str(exc) == f"unverified {expected}", f"wrong rejection for {problem}")
        else:
            raise ValueError(f"false acceptance of {problem}")
    return [change[0] for change in changes]


def verify(old=None, data=None):
    if old is None:
        old, data = inputs()
    paths = {}
    for key, original in old["paths"].items():
        earlier = APP / original["directory"]
        folder = BASE / earlier.name
        output = folder / "target"
        specs = dict(data, admission=key)
        tests, repeated, refused = {}, {}, {}
        for name, old_result in original["tests"].items():
            test = reader["inspect"](folder, output, name, specs)
            other = reader["inspect"](folder, output / "repeat", name, specs)
            require(other == dict(test, log=other["log"]), "matching fresh repeat")
            require(test["submittedTicks"] == old_result["submittedTicks"], "same submitted ticks")
            if name == "history":
                require(test["result"] == dict(old_result["result"], pool=POOL), "same history")
            refused[name] = rejection_cases(name, folder, earlier, old, specs)
            tests[name] = test
            repeated[name] = dict(directory="repeat", report=other["report"], log=other["log"])
        controls = reader["controls"](folder, specs)
        require(controls == original["rejectedControls"], "same historical controls")
        paths[key] = dict(directory=str(folder.relative_to(APP)), tests=tests, repeat=repeated,
                          rejectedControls=controls, rejectedByScenario=refused)
    rejected = sum(len(v["rejectedControls"]) + sum(map(len, v["rejectedByScenario"].values()))
                   for v in paths.values())
    require(sum(len(v["tests"]) for v in paths.values()) == 7 and rejected == 58, "test and control counts")
    return dict(**data, paths=paths, rejectedEvidenceCases=rejected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--prepare", action="store_true", help="write the exact adapters for inspection")
    modes.add_argument("--capture", action="store_true", help="run both local passes once, with new outputs only")
    modes.add_argument("--run", action="store_true", help="repeat all seven tests in a separate directory")
    modes.add_argument("--json", action="store_true", help="recompute and print the verified summary")
    args = parser.parse_args()
    prior, data = inputs(args.prepare)
    if args.prepare:
        print("Prepared local scenarios for inspection", BASE)
    else:
        if args.capture:
            local_run(prior, data, capture=True)
        encoded = json.dumps(verify(prior, data), indent=2) + "\n"
        if args.json:
            print(encoded, end="")
        else:
            if args.capture:
                with EVIDENCE.open("x") as stream:
                    stream.write(encoded)
            require(EVIDENCE.read_bytes() == encoded.encode(), EVIDENCE)
            if args.run:
                local_run(prior, data)
            print("PASS C14 and V5, seven fresh installs, seven matching repeats, 58 evidence controls")

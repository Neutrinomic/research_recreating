"""Read-only, offline validation of the J5/J22 local installation histories."""
import argparse
import hashlib
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
OLD = APP / "services/journeys13/returns"
POOL = APP / "target/candidate14/rangeswap.manifest.json"
REGISTRY = APP / "target/reg14-strict/final/build/registry.manifest.json"
PIN = "dcb4aa5f87fd0b868392cee2c65a8f1095225e7d049d3f58eae985592a61cde9"
CASES = ("recovery", "consent", "retirement", "wallet", "replacement")


def check(ok, label):
    if not ok:
        raise ValueError(f"Unverified returns evidence in {label}")


def digest(path):
    check(path.is_file() and not path.is_symlink(), path)
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def pins(path, expected):
    check(digest(path) == expected, path)
    for line in path.read_text().splitlines():
        expected, name = line.split("  ")
        check(digest(APP / name) == expected, name)


def record(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def image(path):
    spec = read(path)
    check(spec["sourceUnchangedDuringBuild"] is True and spec["features"] == []
          and spec["canonicalBuild"]["features"] == [], path)
    outputs = {}
    for item in spec["outputs"]:
        name = Path(item["path"]).name
        check(name not in outputs and record(path.parent / name) == item, name)
        outputs[name] = item["sha256"]
    check(len(outputs) == 19 and spec["wasmSha256"] == outputs[spec["package"] + ".wasm"], path)
    return dict(wasm=spec["wasmSha256"], manifest=digest(path))


def equivalent(previous, pool, registry):
    # Reverse substitutions would mask any extra behavior. Derive the entire
    # expected driver directly from the previously reviewed bytes instead.
    source = (OLD / "replacement.mjs").read_bytes()
    for before, after in (("target/candidate13/", "target/candidate14/"),
                          (previous["pool"], pool["wasm"]), (previous["registry"], registry["wasm"]),
                          ("Verified V4 same-pair", "Verified V5 same-pair")):
        check(source.count(before.encode()) == 1, before)
        source = source.replace(before.encode(), after.encode())
    check((HERE / "replacement.mjs").read_bytes() == source, "replacement assertion parity")
    check(set(previous["scenarioSha256"]) == set(CASES), "prior scenario list")


def inspect(folder, previous, pool, registry):
    archive = folder / "pool.archive.json"
    check(digest(archive) == digest(APP / "services/owner-activity/archive.json"), archive)
    candidate = read(archive)["candidate"]
    check(all(candidate[k] == v for k, v in pool.items()), archive)
    verified = read(folder / "registry.verify.json")
    check(verified["manifest"] == str(REGISTRY) and verified["wasm_sha256"] == registry["wasm"],
          "registry verification")
    logs, origin = {}, None
    for name in CASES:
        row = read(folder / (name + ".json"))
        manifest = REGISTRY if name == "replacement" else POOL
        image_hash = registry if name == "replacement" else pool
        check(row["status"] == "PASS" and row["assertionsPassed"] is True and
              row["installedWasmSha256"] == image_hash["wasm"] and row["artifact"] == record(manifest)
              and row["pocketIc"]["sha256"] == previous["pocketIc"]
              and row["scenario"]["sha256"] == previous["scenarioSha256"][name], name)
        reported = Path(row["scenario"]["path"])
        if origin is None:
            origin = reported.parent
            check(origin.parent == HERE / "target" and re.fullmatch(r"run\.[A-Za-z0-9]{8}", origin.name), name)
        expected = {"recovery": origin / "recovery.mjs", "consent": origin / "consent-recovery.mjs",
                    "wallet": APP / "test/wallet/recovery.scenario.mjs",
                    "retirement": APP / "test/retirement.mjs", "replacement": origin / "replacement.mjs"}
        check(reported == expected[name], reported)
        ticks = row["ticks"]
        check(ticks["submitted"] > 0 and ticks["completed"] == ticks["asynchronous"], name)
        logs[name] = (folder / (name + ".log")).read_text().splitlines()
        check(logs[name][-1] == f"Local fresh-install test passed. Report: {origin}/{name}.json", name)
    check(logs["recovery"].count("Verified staged return at DFINITY ledger and archive block 3") == 2,
          "archive receipt count")
    for mode in ("after retirement", "during withdrawal-only mode"):
        check(logs["recovery"].count("Verified official return " + mode) == 1, mode)
    for path in ("retired-pool recovery", "ordinary staged funding"):
        check(logs["wallet"].count("Wallet verified DFINITY block 3 before and after archive delegation for "
                                   + path) == 1, path)
    lines = logs["replacement"]
    check(len(lines) == 6 and lines[0].endswith(previous["fixture"]), "fixture")
    transfers = []
    for asset, line in zip(("pair0", "pair1", "foreign"), lines[1:4], strict=True):
        match = re.fullmatch(r"Verified both return blocks (\S+) (\d+)n (\d+)n net each (\d+)n", line)
        check(match, asset)
        ledger, retired, fresh, net = match.groups()
        transfers.append([asset, ledger, int(retired), int(fresh), int(net)])
    check(transfers == previous["transfers"], "original ledger, block and net parity")
    ids = re.fullmatch(r"Verified V5 same-pair replacement with both generations funded (\S+) (\S+)", lines[4])
    check(ids and ids[1] != ids[2], "distinct registry generations")
    return origin, dict(retired=ids[1], replacement=ids[2], transfers=transfers)


def snapshot(folder):
    files = {path.name: digest(path) for path in sorted(folder.iterdir())}
    check(len(files) == 12, folder)
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def verify(extra=None):
    pins(HERE / "pins.sha256", PIN)
    previous = read(OLD / "evidence.json")
    pins(OLD / "inputs.sha256", previous["inputs"])
    pool, registry = image(POOL), image(REGISTRY)
    equivalent(previous, pool, registry)
    first, repeat = (HERE / "reports" / name for name in ("first", "repeat"))
    origin, outcome = inspect(first, previous, pool, registry)
    other, again = inspect(repeat, previous, pool, registry)
    check(origin != other and again == outcome, "two distinct matching runs")
    if extra:
        new, result = inspect(extra, previous, pool, registry)
        check(new == extra.resolve() and new not in (origin, other) and result == outcome, "fresh run")
    return dict(scope="J5 and J22 returns, local fresh installs", status="PASS",
                pool=pool, registry=registry, fixture=previous["fixture"], dfinity=previous["dfinity"],
                pocketIc=previous["pocketIc"], inputs=PIN, verifier=digest(HERE / "verify.py"),
                reports={folder.name: snapshot(folder) for folder in (first, repeat)}, cases=CASES,
                columns=previous["columns"], **outcome)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", type=Path, help="also check a new PocketIC output directory")
    print(json.dumps(verify(parser.parse_args().check), indent=2))

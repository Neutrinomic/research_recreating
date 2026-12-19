"""Verify the five local Build 13 to 14 pool KEEP pairs for the J21 registry.

Only released artifacts and successful build receipts are read. Source paths
in the receipts are labels. Historical build workspaces are never accessed.
"""
import ast
from hashlib import sha256
import json
from pathlib import Path
import runpy
from types import SimpleNamespace


HERE = Path(__file__).absolute().parent
APP = HERE.parents[2]
OUT = APP / "target"
LOGS = HERE.parent / "target"
DIRECT = APP / "services/owner-activity"
READER = DIRECT / "verify_archive.py"
DIRECT_PIN = "6a48ccd1823b08792e7436de154f9d49e9547ac523f4af3ab1a612b8aed1e12a"
LOG_PINS = {
    "upgrade1213": "e3f8596874a6123b579e2ed3dbcbd059a132ee735601ad5cc1b5ce66468e0240",
    "upgrade111213": "95afcf7f57583907b8680da97e131ff93a989ab517af37d6a2c00ccbd1897b15",
    "upgrade10111213": "295dd908554c9127a1bdcad041112edd99039a3e8a107b3d9b449f634a831a09",
    "upgrade9111213": "81b4761fac82675ba6e83207e6b485b9a2fd2b4950e4c5f0e12e687eac71296f",
}
PREVIOUS = APP / "tools/verify_transactions.py"
TOOLS = {
    READER: "bb66544144e5ede5e420fdfbd8cfcd450c2ceef11088f47a39c690757c60a18c",
    PREVIOUS: "bee2bb474f3509ef5b658b7e2ebfff1695ce3ef9c62b562581b563ba9fe12ec1",
    DIRECT / "build_local.py": "0462b32fbc6c849d8f8ab4b89293bc6750f4ffa2442a58189ae6e28854d43a05",
    HERE / "build.py": "594c967cd574756d890296593c237e7cccbdb6b1d15ad30d76f698d9c42e441d",
}
# Predecessor, original compiler path suffix, new manifest and prepared Wasm.
PAIRS = {
    "upgrade1213": (12,
        "9a076e10814adb1ae0c939adc4e0074d3583281b809d3f1cd6c54412a7e533db",
        "c14d693ccbe87c0797d2c3ad088abbe9eb74c98bfe2cffa672931895c2f92057"),
    "upgrade111213": (11,
        "49fc2728d1c4a60ed6099465ca7705466175df204d4e0c9057a99b91731993db",
        "b1c560111f42e7dc969fef937640bdb7aba945a088d5d293cf158a44c468c6c3"),
    "upgrade10111213": (10,
        "858e80c3e5f2034501c0bca4b9d3dd366b0608a3848d49cbb5e552da32210ba9",
        "021d5b73938fcc65ddd3ceb9eeda343c688b5c37231ca521e7fe88835998bb80"),
    "upgrade9111213": (9,
        "912503f8a8f5fb741acee8f715f5ee3b7016093b1f5071bd114cb1fe29e63d32",
        "04e93e79e5a9cca701a4c437ef952bad31bed44671625dc69d5ff4e106a4ffdf"),
}


def require(ok, label):
    if not ok:
        raise ValueError(f"Unverified pool upgrade {label}")


def digest(path):
    require(path.is_file() and not path.is_symlink(), path)
    with path.open("rb") as stream:
        result = sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
        return result.hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def constant(path, name):
    # Read historical pins and build settings as literals only. Never invoke
    # their commands or inspect their mutable source directories.
    require(digest(path) == TOOLS[path], path)
    tree = ast.parse(path.read_bytes(), filename=str(path))
    value, = (stmt.value for stmt in tree.body if isinstance(stmt, ast.Assign)
              and any(isinstance(t, ast.Name) and t.id == name for t in stmt.targets))
    return ast.literal_eval(value)


def reader(label=None):
    require(digest(READER) == TOOLS[READER], READER)
    # Each call creates a private module instance. Only the recorded manifest
    # label differs. The checked-in reader and its direct-pair instance remain
    # untouched. Never call its optional current-source checks here.
    scope = runpy.run_path(str(READER))["image"].__globals__
    if label is not None:
        scope["RECORDED"] = label
    return SimpleNamespace(**scope)


def record(path):
    return dict(path=str(path), bytes=path.stat().st_size, sha256=digest(path))


def sources(reference, label):
    # Remap only the exact app prefix. All 716 external SDK and tool inputs
    # retain their original absolute names and bytes.
    source = OUT / "src-candidate13"
    result = {}
    for entry in reference:
        path = Path(entry["path"])
        if path.is_relative_to(source):
            path = label / path.relative_to(source)
        require(str(path) not in result, path)
        result[str(path)] = dict(entry, path=str(path))
    return result


def compare_inputs(archive, reference, parent, extra, build):
    manifest = str(parent / "rangeswap.manifest.json")
    require(len(extra) == 21 and not extra.keys() & reference.keys(), "predecessor files")
    require(archive == {**reference, **extra}, "exact archived source closure")
    require(build["compatibility"]["upgrade_from"] == extra[manifest], "declared predecessor")


def compare_builds(before, after, baseline, candidate):
    # Both receipts carry a different verified predecessor. Compare all
    # remaining recipe fields, including SDK versions, rustflags and Takt.
    def recipe(build):
        omit = {"build_seconds", "generated_directories", "raw_wasm_sha256", "source_files"}
        keep = {k: v for k, v in build.items() if k not in omit}
        keep["compatibility"] = {k: v for k, v in build["compatibility"].items() if k != "upgrade_from"}
        return keep

    require(recipe(before) == recipe(after), "compiler recipe and workflow bindings")
    # The reader has checked the reset and heap equations on each image.
    omit = {"data_end", "heap_base", "startup_reset_bytes"}
    require({k: v for k, v in baseline.items() if k not in omit} ==
            {k: v for k, v in candidate.items() if k not in omit}, "memory and controller interface")


def reports(before, after, baseline, candidate, compiler, checked, preflight):
    identity = {k: compiler[k] for k in ("scope", "identity", "raw")}

    def expected(path, image):
        return dict(manifest=str(path / "rangeswap.manifest.json"),
                    wasm_sha256=image["wasm"], compiler=identity)

    require(checked == expected(after, candidate), "verified KEEP module")
    require(preflight["status"] == "compiler-policy-match" and preflight["candidate"] == checked
            and preflight["baseline"] == expected(before, baseline), "preflight pair")


def receipts(before, after, baseline, candidate, compiler):
    path = LOGS / (before.name + ".log")
    pins = {"driver": digest(path)}
    lines = path.read_text().splitlines()
    require(len(lines) == 3 and lines[1] == candidate["manifest"] + " " + candidate["wasm"]
            and lines[2] == "original restored", path)
    session = Path(lines[0])
    require(session.parent == LOGS and session.name.startswith(before.name + "-")
            and session.resolve() == session, "selected session")
    for name in ("keep.log", "verified-keep.log", "preflight.log"):
        pins[name] = digest(session / name)
    log = (session / "keep.log").read_text().splitlines()
    expected = ["Prepared " + str(after / "rangeswap.wasm"), "Wire     " + str(after / "rangeswap.wire.json")]
    require(log[-2:] == expected and all(log.count(line) == 1 for line in expected), "prepared module")
    reports(before, after, baseline, candidate, compiler,
            read(session / "verified-keep.log"), read(session / "preflight.log"))
    logs = dict(directory=str(session.relative_to(APP)), sha256=pins)
    require(sha256(json.dumps(logs, sort_keys=True).encode()).hexdigest() == LOG_PINS[before.name],
            "pinned build receipts")
    return logs


def verify_pair(name, predecessor, driver, direct):
    index, manifest, wasm = PAIRS[name]
    old_wasm, old_manifest, parent = predecessor
    require(driver == (index, old_manifest), "driver and released predecessor")
    before, after = OUT / name, OUT / (name + "14")
    label = OUT / ("src-candidate" + str(index))
    api = reader(label)
    baseline, old, a, ma, ca, prior = api.image(before, old_manifest, old_wasm)
    candidate, new, b, mb, cb, current = api.image(after, manifest, wasm, prior)
    require(old_wasm != wasm and ca == cb and old["rangeswap.policies.json"] == new["rangeswap.policies.json"],
            "retained compiler and memory policies")
    compare_builds(a, b, ma, mb)
    for archive, build, base, template, hashes, memory in (
            (prior, a, OUT / parent, api.OLD, old, ma), (current, b, before, api.NEW, new, mb)):
        # The pinned direct pair already proves the exact three-file change.
        # Compare every source and tool byte, including unchanged helpers.
        reference = sources(read(template / "rangeswap.source-before.json"), label)
        extra = {str(base / f): record(base / f) for f in api.ARTIFACTS}
        compare_inputs(archive, reference, base, extra, build)
        require(api.workflow(build, archive) == direct["takt"], "Takt workflow contracts")
        require(memory == read(template / "rangeswap.memory.json"), "matching release memory")
        for suffix in api.WIRE:
            filename = "rangeswap." + suffix
            require(hashes[filename] == digest(template / filename), filename)
    original, successor = (read(d / "rangeswap.wire.json") for d in (before, after))
    require(api.wire(original, successor) == direct["methods"] == 106, "Wire domain")
    for artifact, schema in ((before, original), (after, successor)):
        api.client(schema, (artifact / "rangeswap.wire.ts").read_text())
    logs = receipts(before, after, baseline, candidate, ca)
    return dict(target=after.name, baseline=baseline, candidate=candidate, compiler=ca["identity"],
                policySha256=new["rangeswap.policies.json"], predecessorFiles=len(api.ARTIFACTS),
                applicationFiles=len(api.application(current)), logs=logs)


def verify():
    for path, pin in TOOLS.items():
        require(digest(path) == pin, path)
    releases = constant(PREVIOUS, "RELEASES")
    driver = constant(HERE / "build.py", "PAIRS")
    require(driver.keys() == PAIRS.keys() == releases.keys() - {"candidate13"}, "all four predecessor branches")
    direct = reader().verify(current=False, logs=DIRECT / "target/build-a663kpx2")
    require(sha256((json.dumps(direct, indent=2) + "\n").encode()).hexdigest() == DIRECT_PIN,
            "direct archive and logs")
    require(releases["candidate13"] == (direct["baseline"]["wasm"], direct["baseline"]["manifest"], None),
            "Build 13 base")
    pairs = {key: verify_pair(key, releases[key], driver[key], direct) for key in PAIRS}
    require(len({direct["compiler"], *(pair["compiler"] for pair in pairs.values())}) == 5,
            "five original compiler classes")
    inputs = {str(path.relative_to(APP)): pin for path, pin in TOOLS.items()}
    for path in (HERE / "verify.py", HERE / "test_verify.py"):
        inputs[str(path.relative_to(APP))] = digest(path)
    return dict(direct=direct, pairs=pairs, inputs=inputs)


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))

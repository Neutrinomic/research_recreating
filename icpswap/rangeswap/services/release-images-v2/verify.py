"""Verify the frozen path-bound KEEP and its sibling V2 sources offline."""
import base64
import gzip
from hashlib import sha256
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
OLD = HERE.parent / "release-images"
WORK = PROJECT / "target/installer13-roster/exact"
RUN = WORK / "checked"
BASE = "5416b8e189a9acead5f764bbf904d670a92bb197c8b26b2506b0dae67439854c"
V1 = "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b"
V2 = "c0ae66293b410e7fef5e42d80973e7408d7177dc152d1c11b076e71da4d0954d"
IMAGE = "c3cba18d2606ab957a84e8406ea46f881527cf04ad67c16aae8701d56ddc47ff"
REPORT = "468bf769649372da57f3ae27f240450c5c904ee8059b22e2a70fb44ec5c4d2cd"
REJECT = "e57b29dea21830775cd3b04b86a55e4636e52ab0e812f1a77220a535fa57e787"
MIGRATE = "527f2722c3177cd570b91c2a5a66e7539ef8b0ae879f47a6ab0e0c61ed4cda1c"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def check(ok, label):
    if not ok:
        raise ValueError(f"unverified {label}")


def digest(blob):
    return sha256(blob).hexdigest()


def read(path, pin):
    content = path.read_bytes()
    check(digest(content) == pin, path)
    return content


def archive(folder, pin, wasm):
    doc = json.loads(read(folder / "releases.manifest.json", pin))
    build = doc["canonicalBuild"]
    check(doc["wasmSha256"] == wasm and doc["sourceUnchangedDuringBuild"], folder)
    check(Path(build["manifest_path"]).parent == OLD, "recorded compiler path")
    check(not build["features"] and not build["feature_options"] and
          build["target"] == "wasm64-unknown-unknown", "target")
    outputs = {}
    for entry in doc["outputs"]:
        path = Path(entry["path"])
        check(path.parent == folder and path.name not in outputs, path)
        blob = read(path, entry["sha256"])
        check(len(blob) == entry["bytes"], path)
        outputs[path.name] = blob
    check(len(outputs) == 19 and digest(outputs["releases.wasm"]) == wasm, folder)
    package = json.loads(gzip.decompress(outputs["releases.source-archive.json.gz"]))
    check(package["format"] == "cdk-rsx-exact-source-v1", folder)
    prefix = Path(package["recorded_build_root"].rstrip("/") or "/")
    original = {Path(s["path"]): s for s in doc["sources"]}
    files = {}
    for item in package["files"]:
        path = prefix / item["path"]
        recorded = original.pop(path)
        blob = base64.b64decode(item["contents_base64"], validate=True)
        check(len(blob) == recorded["bytes"] == item["bytes"], path)
        check(digest(blob) == recorded["sha256"] == item["sha256"], path)
        files[path] = item["sha256"]
    check(not original and len(files) == len(doc["sources"]), "archive closure")
    wire = json.loads(outputs["releases.wire.json"])

    def expand(v):
        if isinstance(v, list):
            return [expand(x) for x in v]
        if isinstance(v, dict):
            if v.get("k") == "ref":
                check(v.keys() == {"name", "k"}, v)
                return expand(wire["types"][v["name"]])
            return {k: expand(x) for k, x in v.items()}
        return v

    surface = {m["name"]: expand(m) for m in wire["methods"]}
    check(len(surface) == len(wire["methods"]), "duplicate Wire method")
    ctor = (expand(wire["constructor"]), wire["format"], wire["encoding"])
    return build["compatibility"], files, surface, ctor


def trial(doc, source, pins, files, rejected=False):
    check(doc["status"] == "PASS" and doc["pocketIc"]["sha256"] == POCKET, source)
    script = doc["scenario"]
    check(Path(script["path"]) == OLD / source and script["sha256"] == files[OLD / source], source)
    if len(pins) == 1:
        check(doc["assertionsPassed"] and doc["artifact"]["sha256"] == IMAGE and
              doc["installedWasmSha256"] == V2, source)
        return
    check(doc["baseline"]["sha256"] == pins[0], source)
    hashes = {BASE: V1, IMAGE: V2}
    for stage, prior, next_image in zip(doc["stages"], pins[:-1], pins[1:], strict=True):
        check(stage["verified"] and stage["candidate"]["sha256"] == next_image, source)
        pre = stage["preflight"]
        check(pre["baseline"]["wasm_sha256"] == hashes[prior] and
              pre["candidate"]["wasm_sha256"] == hashes[next_image], source)
        if rejected:
            check(stage["stableUnchanged"] is True and "root catalog rejected" in stage["rejection"], source)
        else:
            check(pre["status"] == "compiler-policy-match" and "rejection" not in stage, source)


def verify():
    _, original, old_methods, ctor = archive(OLD / "target/reviewed/build", BASE, V1)
    policy, files, methods, constructor = archive(RUN / "build", IMAGE, V2)
    check(not policy["aliases"]["entries"] and policy["upgrade_from"]["sha256"] == BASE, "predecessor")
    check(ctor == constructor and all(methods[name] == value for name, value in old_methods.items()),
          "unchanged published clients")
    added = sorted(methods.keys() - old_methods.keys())
    check(added == ["installer_roster", "installer_rotation", "read_installer_roster",
                    "read_installer_rotation", "set_installer_admins"], "new methods")
    for path in ["src/root/memory/v1.rs", "src/releases/memory/v1.rs", "Cargo.toml",
                 "Cargo.lock", "rust-toolchain.toml", "read.mjs", "test/rehearse.mjs", "test/factory.mjs"]:
        check(files[OLD / path] == original[OLD / path], path)
        read(OLD / path, original[OLD / path])
    report = json.loads(read(RUN / "report.json", REPORT))
    check(report["status"] == "checks-passed" and not report["skipped"] and
          report["implementation"] == "unresolved", RUN)
    for path, value in report["inputs"].items():
        check(files[OLD / path] == value, path)
        read(HERE / path, value)
    for folder in ("src", "proof"):
        local = {str(f.relative_to(HERE)) for f in (HERE / folder).rglob("*") if f.is_file()}
        check(local == {n for n in report["inputs"] if n.startswith(folder + "/")}, folder)
    for line in (HERE / "proof/dependencies.sha256").read_text().splitlines():
        value, path = line.split("  ")
        check(files[PROJECT / path] == value, path)
        read(PROJECT / path, value)
    results = {}
    for row in report["checks"]:
        status = {"model": "bounded", "control": "fault-detected", "custom": "app-command-passed",
                  "build": "verified", "installed": "PASS"}
        check(row["status"] == status[row["kind"]], row["name"])
        if "report" in row:
            path = Path(row["report"])
            check(path.resolve().is_relative_to(RUN), path)
            results[row["name"]] = json.loads(read(path, row["sha256"]))
    check(len(report["checks"]) == 42, "check count")
    models = {c["name"]: [c["distinctStates"], len(c["witnesses"])] for c in report["checks"]
              if c["kind"] == "model"}
    check(models == {"images": [81, 9], "roster": [2216, 13]}, "model coverage")
    trial(results["factory"], "test/factory.mjs", [IMAGE], files)
    trial(results["installer"], "test/rehearse.mjs", [IMAGE, IMAGE], files)
    trial(results["no-factory-rotation"], "test/roster-factory.mjs", [IMAGE], files)
    trial(results["roster-transition"], "test/roster.mjs", [BASE, IMAGE, IMAGE], files)
    trial(json.loads(read(WORK / "installer-upgrade.json", MIGRATE)), "test/rehearse.mjs", [BASE, IMAGE], files)
    trial(json.loads(read(WORK / "rejection.json", REJECT)), "test/roster.mjs", [IMAGE, BASE], files, True)
    arithmetic = PROJECT / "verification/installer_roster/arithmetic"
    read(arithmetic / "Roster.smt2", "7d399e8b89d78e751540d3ff478cdd660668b68b53ca9dc5e05f8483bcdcca71")
    log = read(arithmetic / "results.txt", "0ad8abbb37e950d3f63cb0bdd4aebc36d360351ecfb7bff1ac4dbfa44970b359")
    check(log.decode().splitlines()[1::2] == ["unsat"] * 34 + ["sat"] * 20, "scalar obligations")
    return dict(scope="Pinned local PocketIC evidence. No universal implementation proof.",
                baseline=V1, candidate=V2, manifest=IMAGE, previous=BASE, report=REPORT, checks=42,
                retainedMethods=len(old_methods), added=added, currentInputs=len(report["inputs"]),
                archivedInputs=len(files), models=models, scalarChecks=54, controls=31,
                installerUpgrade=MIGRATE, downgradeRejection=REJECT, simulator=POCKET)


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))

"""Read the pinned PocketIC evidence without invoking the code it contains."""
import base64
import gzip
import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUN = HERE / "target/checked"
PROOF = "736c649d5eb37dc7527387b0630f82be4b2186392cba6de576c90693cadf6087"
MODULE = "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b"
FACTORY = "b5d1daf57993c530cb0f65e6581cbc594a785c1d178238ff6790c65f904ee67b"
INSTALLER = "0337f35de93faabcd62b98ca35dcacaf4df1bd45793606d9cb21bd97b9391dfb"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def check(ok, item):
    if not ok:
        raise ValueError(f"unverified {item}")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path, pin):
    data = path.read_bytes()
    check(sha(data) == pin, path)
    return data


def verify():
    report = json.loads(read(RUN / "report.json", PROOF))
    check(report["status"] == "checks-passed" and report["skipped"] == [], "gate")
    rows = report["checks"]
    build, = [c for c in rows if c["kind"] == "build"]
    original = Path(build["report"]).parents[1]
    source = original.parents[1]
    check(build["wasmSha256"] == MODULE and build["status"] == "verified", "module")
    records = {}
    for c in rows:
        if c["kind"] == "custom":
            check(c["status"] == "app-command-passed", c["name"])
            continue
        rel = Path(c["report"]).relative_to(original)
        check(".." not in rel.parts, rel)
        records[c["name"]] = json.loads(read(RUN / rel, c["sha256"]))
    manifest = records["build"]
    check(manifest["wasmSha256"] == MODULE and manifest["sourceUnchangedDuringBuild"], "manifest")
    input_pins = {Path(row["path"]): row for row in manifest["sources"]}
    outputs = {}
    for row in manifest["outputs"]:
        name = Path(row["path"])
        check(name.parent == original / "build" and name.name not in outputs, name)
        blob = read(RUN / "build" / name.name, row["sha256"])
        check(len(blob) == row["bytes"], name)
        outputs[name.name] = blob
    check(sha(outputs["releases.wasm"]) == MODULE, "image")
    stored = json.loads(gzip.decompress(outputs["releases.source-archive.json.gz"]))
    check(stored["format"] == "cdk-rsx-exact-source-v1", "source archive")
    prefix = Path(stored["recorded_build_root"].rstrip("/") or "/")
    archived = {}
    for item in stored["files"]:
        path = prefix / item["path"]
        pin = input_pins.pop(path)
        data = base64.b64decode(item["contents_base64"], validate=True)
        check(len(data) == pin["bytes"] == item["bytes"], path)
        check(sha(data) == item["sha256"] == pin["sha256"], path)
        archived[path] = item["sha256"]
    check(not input_pins and len(archived) == len(manifest["sources"]), "source coverage")
    for path, pin in report["inputs"].items():
        check(archived[source / path] == pin, path)
        read(HERE / path, pin)
    peers = (HERE / "proof/dependencies.sha256").read_text().splitlines()
    for line in peers:
        pin, path = line.split("  ")
        check(archived[source.parents[1] / path] == pin, path)
    for name in ("factory", "installer"):
        trial = records[name]
        script = trial["scenario"]
        check(trial["status"] == "PASS" and trial["pocketIc"]["sha256"] == POCKET, name)
        check(archived[Path(script["path"])] == script["sha256"], name)
    factory, installer = records["factory"], records["installer"]
    check(factory["assertionsPassed"] and factory["installedWasmSha256"] == MODULE, "factory")
    check(factory["artifact"]["sha256"] == build["sha256"], "fresh manifest")
    stage, = installer["stages"]
    check(stage["verified"] and stage["preflight"]["status"] == "compiler-policy-match", "KEEP")
    check(installer["baseline"]["sha256"] == stage["candidate"]["sha256"] == build["sha256"], "KEEP pair")
    read(RUN / "factory.log", FACTORY)
    read(RUN / "installer.log", INSTALLER)
    return dict(checks=len(rows), archived_inputs=len(archived), outputs=len(outputs),
                application_inputs=len(report["inputs"]), fixture_pins=len(peers), wasm=MODULE,
                status="Archived release bytes and local reports match the pinned run")


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))

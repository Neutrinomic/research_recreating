"""Recheck both local gates and two fault controls using only retained files."""
import base64
import gzip
import hashlib
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent
FULL = ROOT.parent / "target/reviewed"
QUALIFIED = ROOT / "target/attempt"
APP = "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b"
PIC = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"


def require(ok, label):
    if not ok:
        raise ValueError(f"mismatch in {label}")


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def read(path, pin):
    data = path.read_bytes()
    require(digest(data) == pin, path)
    return data


def gate(base, pin, qualified):
    report = json.loads(read(base / "report.json", pin))
    require(report["status"] == "checks-passed" and not report["skipped"], base)
    require(report["qualified"] == qualified, "qualification")
    results = {}
    checks = report["checks"]
    build, = [c for c in checks if c["kind"] == "build"]
    origin = Path(build["report"]).parents[1]
    require(build["status"] == "verified" and build["wasmSha256"] == APP, "module")
    for item in checks:
        if item["kind"] == "custom":
            require(item["status"] == "app-command-passed", item["name"])
            continue
        rel = Path(item["report"]).relative_to(origin)
        require(".." not in rel.parts, "run path")
        results[item["name"]] = json.loads(read(base / rel, item["sha256"]))
    manifest = results["build"]
    declared = {Path(s["path"]): s for s in manifest["sources"]}
    require(manifest["sourceUnchangedDuringBuild"] and manifest["wasmSha256"] == APP, "snapshot")
    require(len(manifest["outputs"]) == 19, "output count")
    for out in manifest["outputs"]:
        name = Path(out["path"])
        require(name.parent == origin / "build", name)
        require(len(read(base / "build" / name.name, out["sha256"])) == out["bytes"], name)
    read(base / "build/releases.wasm", APP)
    with gzip.open(base / "build/releases.source-archive.json.gz") as stream:
        archive = json.load(stream)
    prefix = Path(archive["recorded_build_root"].rstrip("/") or "/")
    sources = {}
    for entry in archive["files"]:
        path = prefix / entry["path"]
        pin = declared.pop(path)
        data = base64.b64decode(entry["contents_base64"], validate=True)
        require(len(data) == pin["bytes"] == entry["bytes"], path)
        require(digest(data) == pin["sha256"] == entry["sha256"], path)
        sources[path] = pin["sha256"]
    require(not declared and len(sources) == len(manifest["sources"]), "archive")
    local = ROOT if qualified else ROOT.parent
    for name, value in report["inputs"].items():
        require(sources[origin.parents[1] / name] == value, name)
        read(local / name, value)
    source = Path(manifest["canonicalBuild"]["manifest_path"]).parent
    core = {str(p.relative_to(source)): value for p, value in sources.items()
            if p.is_relative_to(source / "src") or p.parent == source and p.name in (
                "Cargo.toml", "Cargo.lock", "rust-toolchain.toml")}
    require("src/releases/mod.rs" in core, "reducer")
    for name, value in core.items():
        read(ROOT.parent / name, value)
    return report, results, core, build["sha256"]


def verify():
    full, installed, parent, approved = gate(
        FULL, "409991a3e7722163576d957f674ec4698f190588f6838ca49da523eb0d7bf735", False)
    proof, evidence, child, qualified = gate(
        QUALIFIED, "fa0539f6f530fd64ff0be4cadeed4f575570db5977228273651e62013d10cfd8", True)
    require(parent == child, "identical application inputs")
    require(proof["claims"][0]["qualifiedEvidence"] == ["installed-steps"], "evidence class")
    for name in ("factory", "installer"):
        row = installed[name]
        require(row["status"] == "PASS" and row["pocketIc"]["sha256"] == PIC, name)
    trial = installed["factory"]
    require(trial["assertionsPassed"] and trial["artifact"]["sha256"] == approved, "fresh")
    keep = installed["installer"]
    stage, = keep["stages"]
    require(stage["verified"] and stage["candidate"]["sha256"] == keep["baseline"]["sha256"] == approved,
            "same-image KEEP")
    read(FULL / "factory.log", "f4ba004e42e6232a5eeff78d0da2c4f40f1caac979ab7674320b9952128d00d3")
    read(FULL / "installer.log", "a50d7c170188917bfb43fe1fd5abe01f2ffeb05a80955a9d8afddc70938b6f88")
    graph, steps, induction = (evidence[k] for k in ("graph", "steps", "induction"))
    require(graph["status"] == steps["status"] == "bounded" and graph["final"] and steps["final"],
            "completed graph and steps")
    require(graph["phase"] == "installed" and graph["states"] == 33 and graph["actions"] == 24,
            "graph domain")
    install = steps["installation"]
    require(install["wasmSha256"] == APP and install["pocketIc"]["sha256"] == PIC, "installed build")
    require(install["manifest"]["sha256"] == qualified, "comparison image")
    read(QUALIFIED / "graph/installed-test.json", install["receipt"]["sha256"])
    read(QUALIFIED / "steps/projection.ndjson", steps["projectionSha256"])
    for phase, commits, refusals in (("native", 36, 756), ("installed", 11, 14)):
        require(graph[phase]["status"] == "matched", phase)
        edges = graph["matchedEdges"][phase]
        payload = read(QUALIFIED / f"graph/comparison/{phase}.ndjson", edges["sha256"])
        data = steps["phases"][phase]
        require(len(payload.splitlines()) == edges["rows"] == data["rows"] == commits + refusals, phase)
        require(data["outcomes"] == {"commit": commits, "refusal": refusals}, phase)
        require(not data["exclusions"] and not data["stutters"] and data["selectedCommits"] == commits, phase)
    require(induction["status"] == "inductive" and all(c["passed"] for c in induction["results"]), "induction")
    wrong = json.loads(read(ROOT / "target/negative-steps/result.json",
                            "7580890d5ab683c81ba913fc864df25bed1026847cc7bd781e35dff770259766"))
    bad = wrong["incompatiblePrefixEndsAt"]
    require(wrong["status"] == "refuted" and bad["phase"] == "installed" and bad["index"] == 13,
            "wrong actor control")
    stale = json.loads(read(ROOT / "target/stale-clear/result.json",
                            "e2559ada420ed8f27ab4f5212ce663aa5f55ea4552d3961d955ea622f70acaf2"))
    require(stale["status"] == "refuted" and any(
        item["name"] == "expectedSuccessor" and not item["passed"] for item in stale["results"]),
        "stale session control")
    return dict(wasm=APP, gates=[len(full["checks"]), len(proof["checks"])], qualified="installed-steps",
                native=graph["transitions"], installed=graph["installed"]["steps"],
                induction_obligations=len(induction["results"]), refuted_controls=2,
                scope="local evidence integrity only")


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2))

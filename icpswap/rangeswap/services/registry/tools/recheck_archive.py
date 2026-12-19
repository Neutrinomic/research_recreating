"""Read-only integrity check of a pinned RSX registry proof run and its archived bytes."""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import sys


def require(good, subject):
    if not good:
        raise ValueError(f"mismatch or missing evidence for {subject}")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def validate(run, pin):
    # The report digest comes from outside the mutable run directory. Never
    # run archived files or write them back into the live source tree.
    data = (run / "report.json").read_bytes()
    require(digest(data) == pin, "proof report")
    report = json.loads(data)
    require(report["status"] == "checks-passed" and not report["skipped"], "plan")
    checks = report["checks"]
    builds = [item for item in checks if item["kind"] == "build"]
    require(len(builds) == 1, "unique build")
    build = builds[0]
    old = Path(build["report"]).parents[1]
    require(Path(build["report"]) == old / "build/registry.manifest.json", "manifest location")
    linked = 0
    scenarios = []
    for item in checks:
        if "report" not in item:
            require(item["kind"] == "custom" and item["status"] == "app-command-passed",
                    item["name"])
            continue
        rel = Path(item["report"]).relative_to(old)
        require(".." not in rel.parts, "report location")
        raw = (run / rel).read_bytes()
        require(digest(raw) == item["sha256"], rel)
        linked += 1
        if item["kind"] == "installed":
            result = json.loads(raw)
            require(result["status"] == "PASS" and item["wasmSha256"] == build["wasmSha256"]
                    and item["manifestSha256"] == build["sha256"], rel)
            scenarios.append(result["scenario"])
    manifest = json.loads((run / "build/registry.manifest.json").read_bytes())
    require(manifest["wasmSha256"] == build["wasmSha256"], "built image")
    for item in manifest["outputs"]:
        path = Path(item["path"])
        require(path.parent == old / "build", path)
        raw = (run / "build" / path.name).read_bytes()
        require(len(raw) == item["bytes"] and digest(raw) == item["sha256"], path)
    require(digest((run / "build/registry.wasm").read_bytes()) == build["wasmSha256"], "Wasm")
    archive = run / "build/registry.source-archive.json.gz"
    with gzip.open(archive, "rb") as stream:
        saved = json.load(stream)
    require(saved["format"] == "cdk-rsx-exact-source-v1", "archive type")
    expected = {Path(s["path"]): s for s in manifest["sources"]}
    require(len(expected) == len(manifest["sources"]) == len(saved["files"]), "input counts")
    actual = {}
    # RSX appends a slash even for the filesystem root.
    base = Path(saved["recorded_build_root"].rstrip("/") or "/")
    for item in saved["files"]:
        path = base / item["path"]
        require(path in expected and path not in actual, path)
        raw = base64.b64decode(item["contents_base64"], validate=True)
        require(len(raw) == item["bytes"] == expected[path]["bytes"]
                and digest(raw) == item["sha256"] == expected[path]["sha256"], path)
        actual[path] = item["sha256"]
    roots = [p.parent.parent for p in actual if p.parts[-4:] ==
             ("services", "registry", "proof", "verification.toml")]
    require(len(roots) == 1, "registry proof root")
    for name, sha256 in report["inputs"].items():
        require(actual.get(roots[0] / name) == sha256, name)
    for scenario in scenarios:
        require(actual.get(Path(scenario["path"])) == scenario["sha256"], scenario["path"])
    return dict(report_sha256=pin, wasm_sha256=build["wasmSha256"], outputs=len(manifest["outputs"]),
                archived_inputs=len(actual), proof_inputs=len(report["inputs"]), linked_reports=linked,
                scenarios=len(scenarios), checks=len(checks), result="archived bytes match pinned run")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: recheck_archive.py <run-directory> <trusted-report-sha256>")
    print(json.dumps(validate(Path(sys.argv[1]), sys.argv[2]), indent=2))

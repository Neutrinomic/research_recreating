"""Recheck the connected activity evidence from a design or application run."""
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
import audit
from audit import require, fingerprint, digest


EXPECTED = {"delivery": (652, 10, 12), "projection": (7912, 10, 12)}
INPUTS = "a559b7fc2088df7275278c07e0cac724406cbfe8f2e336d1752f203a0abb6eb0"
SUMMARIES = "d3da4fcc77cbd2266194c3e0740be52966161211811f79ed6a88b5d502e0b4d9"
TRACES = "02ef462e7ab1160fc8a0fee39f02fe66e84b19a1ec007f67f44d488e3486187c"


def files():
    pins = {str(f.relative_to(ROOT)): digest(f.read_bytes())
            for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(len(pins) == 30 and fingerprint(pins) == INPUTS, "connected design files")
    return pins


def assess(summaries, traces):
    require(len(summaries) == 26 and fingerprint(summaries) == SUMMARIES, "connected summaries")
    require(len(traces) == 46 and fingerprint(traces) == TRACES, "connected traces")


def check():
    folder = ROOT / "target/design-confirmed"
    report = json.loads((folder / "report.json").read_bytes())
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["qualificationRequested"] is False and report["implementation"] == "unresolved"
            and report["skipped"] == [] and report["cliSha256"] == audit.CLI, "connected design scope")
    pins = files()
    require(report["inputs"] == pins, "connected model inputs")
    manifest = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    summaries, traces = {}, {}
    rows = report["checks"]
    require(len(rows) == 26 and len(report["claims"]) == 2, "connected checks")
    original = Path(rows[0]["report"]).parents[1]
    cli, tlc = rows[0]["command"][0], rows[0]["command"][10]
    for spec, row in zip(manifest["check"], rows, strict=True):
        name = spec["name"]
        args = {"{cli}": cli, "{tlc}": tlc, "{out}": str(original / name)}
        require(row["command"] == [args.get(x, x) for x in spec["command"]], name + " command")
        require(row["report"] == str(original / name / "summary.json"), name + " path")
        summaries[name] = audit.check_run(folder / name, spec, row, pins, traces, EXPECTED)
    for spec, row in zip(manifest["claim"], report["claims"], strict=True):
        checks = [c for c in rows if spec["id"] in c["claims"]]
        model = checks[0]
        require(all(row[k] == v for k, v in spec.items()) and row["checks"] == [c["name"] for c in checks]
                and row["qualified"] is False and row["qualifiedEvidence"] == []
                and row["implementation"] == "unresolved" and len(checks) == 1 + EXPECTED[model["name"]][2],
                spec["id"])
        require(row["model"] == {k: v for k, v in model.items() if k not in
                ("kind", "command", "claims", "exitCode", "report", "sha256")}, spec["id"] + " model")
    assess(summaries, traces)


if __name__ == "__main__":
    check()
    print("Connected models verified. 8,564 bounded states, 20 witnesses and 24 fault controls.")

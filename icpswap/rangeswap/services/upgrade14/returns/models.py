"""Recheck the staged recovery evidence from a design or application run."""
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
import audit
from audit import require, fingerprint, digest


EXPECTED = {"returnscan": (996, 8, 8)}
INPUTS = "7a7656c820500f1564874c6b11ea2d2d3d6045ccae165b4998662a21855b04e2"
SUMMARIES = "bd82daf52d1173ffe8fc61941201e81a3ea431dd140cc08ccf233f83a1b75702"
TRACES = "8caa4eeb2fa3fae0b2a0ced0566d8f839ed3119bfda781261d6a958759d28cb9"


def files():
    pins = {str(f.relative_to(ROOT)): digest(f.read_bytes())
            for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(len(pins) == 12 and fingerprint(pins) == INPUTS, "recovery design files")
    return pins


def assess(summaries, traces):
    require(len(summaries) == 9 and fingerprint(summaries) == SUMMARIES, "recovery summaries")
    require(len(traces) == 17 and fingerprint(traces) == TRACES, "recovery traces")


def check():
    folder = ROOT / "target/design-confirmed"
    report = json.loads((folder / "report.json").read_bytes())
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["qualificationRequested"] is False and report["implementation"] == "unresolved"
            and report["skipped"] == [] and report["cliSha256"] == audit.CLI, "recovery design scope")
    pins = files()
    require(report["inputs"] == pins, "recovery model inputs")
    manifest = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    summaries, traces = {}, {}
    rows = report["checks"]
    require(len(rows) == 9 and len(report["claims"]) == 1, "recovery checks")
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
    print("Recovery model verified. 996 bounded states, 8 witnesses and 8 fault controls.")

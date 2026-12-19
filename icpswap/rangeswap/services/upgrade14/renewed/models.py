"""Verify the retained renewal model or pass --report PATH for another local RSX run.

Read only the report and its sibling model directories. No report command is executed.
"""
import argparse
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
import audit
from audit import digest, fingerprint, require

DEFAULT = ROOT / "target/design/report.json"
EXPECTED = {"renewals": (171, 9, 11)}
INPUTS = "98ecfa3b99e31783bffdff4a175891788e873a1c7f8eaf1e3bf278f25291dd8b"
SUMMARIES = "2e3a57ac7118a33c0f9045d1cc8fc1e21a71a7c0d4b7e340709063a81b1b71c6"
TRACES = "0349454306d8be48bec6c298b0d0183f68bdd27557a93d1566d9a65894593218"


def check(path=DEFAULT):
    path = Path(path)
    if path.is_dir():
        path /= "report.json"
    raw = path.read_bytes()
    report = json.loads(raw)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and
            report["status"] == "design-checked" and report["designOnly"] is True and
            report["qualified"] is False and report["qualificationRequested"] is False and
            report["implementation"] == "unresolved" and report["skipped"] == [] and
            report["cliSha256"] == audit.CLI, "renewal design scope")

    files = {str(f.relative_to(ROOT)): f.read_bytes()
             for f in (ROOT / "proof").rglob("*") if f.is_file()}
    pins = {name: digest(data) for name, data in files.items()}
    require(len(pins) == 15 and fingerprint(pins) == INPUTS, "reviewed renewal proof files")
    require(report["inputs"] == pins, "renewal input digests")
    plan = tomllib.loads(files["proof/verification.toml"].decode())
    rows = report["checks"]
    require(len(rows) == 1 + EXPECTED["renewals"][2], "renewal check count")

    # Absolute output paths in a retained report are labels only. Derive
    # each directory to read from the local report and the sealed plan.
    original = Path(rows[0]["report"]).parents[1]
    command = rows[0]["command"]
    summaries, traces = {}, {}
    for spec, row in zip(plan["check"], rows, strict=True):
        name = spec["name"]
        args = {"{cli}": command[0], "{tlc}": command[10], "{out}": str(original / name)}
        require(row["command"] == [args.get(x, x) for x in spec["command"]], name + " command")
        require(row["report"] == str(original / name / "summary.json"), name + " report")
        summaries[name] = audit.check_run(path.parent / name, spec, row, pins, traces, EXPECTED)
    require(len(summaries) == 12 and fingerprint(summaries) == SUMMARIES, "renewal summaries")
    require(len(traces) == 21 and fingerprint(traces) == TRACES, "renewal TLC traces")

    claim, = plan["claim"]
    model = {k: v for k, v in rows[0].items() if k not in
             ("kind", "command", "claims", "exitCode", "report", "sha256")}
    expected = dict(claim, model=model, checks=[r["name"] for r in rows],
                    qualified=False, qualifiedEvidence=[], implementation="unresolved",
                    evidenceKinds=["control", "model"])
    require(report["claims"] == [expected], "renewal claim")
    return digest(raw)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=DEFAULT)
    try:
        report = check(parser.parse_args().report)
    except (OSError, ValueError, LookupError, TypeError) as error:
        parser.exit(1, f"Renewal model check failed. {error}\n")
    print(f"Renewal design evidence verified for report {report}")
    print("15 inputs, 12 summaries, 21 traces, 171 bounded states, 9 witnesses, 11 fault controls.")
    print("Implementation correspondence remains unresolved.")


if __name__ == "__main__":
    main()

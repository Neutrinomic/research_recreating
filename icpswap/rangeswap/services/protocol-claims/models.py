"""Verify the retained protocol claim design or use --report PATH for a local RSX run."""
import argparse
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "upgrade14"))
try:
    import audit
    from audit import digest, fingerprint, require
finally:
    sys.path.pop(0)

DEFAULT = ROOT / "target/design/report.json"
EXPECTED = {"claims": (176, 11, 13)}
INPUTS = "57e9f182b8b073e7cc67bcde3114c22ae2e7ecdf4cff23fee112e602c1f64874"
SUMMARIES = "bbadd0ac4983d6b6cf9fb860401e7e5de4b3579282571e2c483fa9c6946b2541"
TRACES = "28483d04ca467e45007552757638443c91f408ae55c3ec57499c426876b2d67e"


def design():
    files = {str(f.relative_to(ROOT)): f.read_bytes()
             for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require((ROOT / "design.toml").read_bytes() == files["proof/verification.toml"],
            "retained design manifest")
    pins = {name: digest(data) for name, data in files.items()}
    require(len(pins) == 17 and fingerprint(pins) == INPUTS, "reviewed protocol claim proof files")
    return tomllib.loads(files["proof/verification.toml"].decode()), pins


def check_rows(folder, report, plan, inputs):
    """Check all TLC evidence in a design or application report.

    The application verifier checks the overall scope, commands, claims,
    remaining inputs and custom checks. Never follow report output paths.
    """
    reviewed, pins = design()
    require(all(inputs.get(k) == v for k, v in pins.items() if k != "proof/verification.toml"),
            "protocol claim proof inputs")
    kinds = {"model", "control"}
    specs = [spec for spec in plan["check"] if spec["kind"] in kinds]
    rows = [row for row in report["checks"] if row["kind"] in kinds]
    require(specs == reviewed["check"], "reviewed protocol claim model plan")
    require(len(rows) == 1 + EXPECTED["claims"][2], "claims model check count")
    summaries, traces = {}, {}
    for spec, row in zip(specs, rows, strict=True):
        name = spec["name"]
        summaries[name] = audit.check_run(Path(folder) / name, spec, row, inputs, traces, EXPECTED)
    require(len(summaries) == 14 and fingerprint(summaries) == SUMMARIES, "claims model summaries")
    require(len(traces) == 25 and fingerprint(traces) == TRACES, "claims TLC traces")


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
            report["cliSha256"] == audit.CLI, "protocol claim design scope")
    plan, inputs = design()
    require(report["inputs"] == inputs, "claims input digests")
    rows = report["checks"]
    original = Path(rows[0]["report"]).parents[1]
    command = rows[0]["command"]
    for spec, row in zip(plan["check"], rows, strict=True):
        name = spec["name"]
        args = {"{cli}": command[0], "{tlc}": command[10], "{out}": str(original / name)}
        require(row["command"] == [args.get(x, x) for x in spec["command"]], name + " command")
        require(row["report"] == str(original / name / "summary.json"), name + " report")
    check_rows(path.parent, report, plan, inputs)

    claim, = plan["claim"]
    model = {k: v for k, v in rows[0].items() if k not in
             ("kind", "command", "claims", "exitCode", "report", "sha256")}
    expected = dict(claim, model=model, checks=[r["name"] for r in rows],
                    qualified=False, qualifiedEvidence=[], implementation="unresolved",
                    evidenceKinds=["control", "model"])
    require(report["claims"] == [expected], "ClaimHistory evidence")
    return digest(raw)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=DEFAULT)
    try:
        report = check(parser.parse_args().report)
    except (OSError, ValueError, LookupError, TypeError) as error:
        parser.exit(1, f"Protocol claim model check failed. {error}\n")
    print(f"Protocol claim design evidence verified for report {report}")
    print("17 inputs, 14 summaries, 25 traces, 176 bounded states, 11 witnesses, 13 fault controls.")
    print("Implementation correspondence remains unresolved.")


if __name__ == "__main__":
    main()

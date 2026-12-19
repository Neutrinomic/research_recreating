"""Verify the retained owner payout design or use --report PATH for a local RSX run."""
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
EXPECTED = {"queue": (77, 10, 14)}
INPUTS = "f323b1a32e41ed4c9d87fdd7ea787688ce1eb8b7b1e54f6e7704d3accbe06e9a"
SUMMARIES = "d8ebf9a7d523052dcdae1db7a0dc408922b75fec585284f278784b5ef931b12b"
TRACES = "41ab30df8085ba1492fe160ba4c27010774df80785ffa4c1f8c47f283ce3a289"


def design():
    files = {str(f.relative_to(ROOT)): f.read_bytes()
             for f in (ROOT / "proof").rglob("*") if f.is_file()}
    pins = {name: digest(data) for name, data in files.items()}
    require(len(pins) == 18 and fingerprint(pins) == INPUTS, "reviewed payout queue proof files")
    return tomllib.loads(files["proof/verification.toml"].decode()), pins


def check_rows(folder, report, plan, inputs):
    """Check all TLC evidence in a design or application report.

    The application verifier checks the overall scope, commands, claims,
    remaining inputs and custom checks. Never follow report output paths.
    """
    reviewed, pins = design()
    require(all(inputs.get(k) == v for k, v in pins.items()), "queue proof inputs")
    kinds = {"model", "control"}
    specs = [spec for spec in plan["check"] if spec["kind"] in kinds]
    rows = [row for row in report["checks"] if row["kind"] in kinds]
    require(specs == reviewed["check"], "reviewed payout queue model plan")
    require(len(rows) == 1 + EXPECTED["queue"][2], "queue model check count")
    summaries, traces = {}, {}
    for spec, row in zip(specs, rows, strict=True):
        name = spec["name"]
        summaries[name] = audit.check_run(Path(folder) / name, spec, row, inputs, traces, EXPECTED)
    require(len(summaries) == 15 and fingerprint(summaries) == SUMMARIES, "queue model summaries")
    require(len(traces) == 25 and fingerprint(traces) == TRACES, "queue TLC traces")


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
            report["cliSha256"] == audit.CLI, "payout queue design scope")
    plan, inputs = design()
    require(report["inputs"] == inputs, "queue input digests")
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
    require(report["claims"] == [expected], "payout queue claim")
    return digest(raw)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=DEFAULT)
    try:
        report = check(parser.parse_args().report)
    except (OSError, ValueError, LookupError, TypeError) as error:
        parser.exit(1, f"Payout queue model check failed. {error}\n")
    print(f"Owner payout design evidence verified for report {report}")
    print("18 inputs, 15 summaries, 25 traces, 77 bounded states, 10 witnesses, 14 fault controls.")
    print("Implementation correspondence remains unresolved.")


if __name__ == "__main__":
    main()

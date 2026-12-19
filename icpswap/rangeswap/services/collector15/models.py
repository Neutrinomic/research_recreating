"""Check local ReceiverKeep design evidence and rerun both TLC progress tests."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parent
DEFAULT = ROOT / "target/design/report.json"
EXPECTED = {"collector": (526, 15, 20)}
INPUTS = "4d067b8fafef899634ec34ac98c14e0482a475c60cf07176c67fdf66e0af940d"
SUMMARIES = "a75d76f9c5222d85a815ce4034d5df988091a322caccc7a6cbab196df2dfb147"
TRACES = "de956a33c1a8584746bf9bd441d45d1548f248668a48513bd500fb61340a0102"


def audited_reader():
    # Reuse the local J21 schema and TLC log checks under their own file pin.
    reader = ROOT.parent / "upgrade14/audit.py"
    if hashlib.sha256(reader.read_bytes()).hexdigest() != (
        "872e5d45f547e493eb462ca951ccfa2b476ce2e4bfc81e8c6c30fb957368991f"
    ):
        raise ValueError("unexpected J21 evidence reader")
    spec = importlib.util.spec_from_file_location("collector_audit", reader)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


audit = audited_reader()
require, fingerprint, digest = audit.require, audit.fingerprint, audit.digest


def design():
    files = {str(f.relative_to(ROOT)): f.read_bytes()
             for f in (ROOT / "proof").rglob("*") if f.is_file()}
    pins = {k: digest(v) for k, v in files.items()}
    require(len(pins) == 26 and fingerprint(pins) == INPUTS, "reviewed receiver proof inputs")
    return tomllib.loads(files["proof/verification.toml"].decode()), pins


def check_rows(folder, report, plan, inputs):
    """Check all TLC runs. Additional custom steps belong to the application verifier.

    Only read evidence below folder. Never follow paths or run commands from a report.
    A combined application plan can add inputs and checks to the design manifest.
    """
    reviewed, pins = design()
    require(all(inputs.get(k) == v for k, v in pins.items() if k != "proof/verification.toml"),
            "receiver proof inputs")
    kinds = {"model", "control"}
    specs = [item for item in plan["check"] if item["kind"] in kinds]
    rows = [item for item in report["checks"] if item["kind"] in kinds]
    require(specs == reviewed["check"] and len(rows) == 21, "receiver model and controls")
    summaries, traces = {}, {}
    original = Path(rows[0]["report"]).parents[1]
    command = rows[0]["command"]
    for spec, row in zip(specs, rows, strict=True):
        name = spec["name"]
        args = {"{cli}": command[0], "{tlc}": command[10], "{out}": str(original / name)}
        require(row["command"] == [args.get(x, x) for x in spec["command"]], name + " command")
        require(row["report"] == str(original / name / "summary.json"), name + " report")
        summaries[name] = audit.check_run(Path(folder) / name, spec, row, inputs, traces, EXPECTED)
    require(len(summaries) == 21 and fingerprint(summaries) == SUMMARIES, "receiver TLC summaries")
    require(len(traces) == 36 and fingerprint(traces) == TRACES, "receiver TLC traces")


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
            report["cliSha256"] == audit.CLI, "receiver design scope")
    plan, inputs = design()
    require(report["inputs"] == inputs, "receiver input digests")
    rows = report["checks"]
    require(len(rows) == len(plan["check"]), "receiver check count")
    check_rows(path.parent, report, plan, inputs)
    claim, = plan["claim"]
    model = {k: v for k, v in rows[0].items() if k not in
             ("kind", "command", "claims", "exitCode", "report", "sha256")}
    expected = dict(claim, model=model, checks=[r["name"] for r in rows],
                    qualified=False, qualifiedEvidence=[], implementation="unresolved",
                    evidenceKinds=["control", "model"])
    require(report["claims"] == [expected], "ReceiverKeep evidence")
    return digest(raw)


def progress(jar):
    """Run the pinned TLC tool against a fresh copy of the exact temporal inputs."""
    _, pins = design()
    jar = Path(jar).resolve(strict=True)
    require(digest(jar.read_bytes()) == audit.JAR, "TLC 1.7.4 jar")
    with tempfile.TemporaryDirectory(prefix="collector-progress-") as work:
        for name in ("Collector.tla", "Fair.cfg", "Unfair.cfg"):
            source = (ROOT / "proof" / name).read_bytes()
            require(digest(source) == pins["proof/" + name], name)
            (Path(work) / name).write_bytes(source)
        for policy, code in (("Fair", 0), ("Unfair", 13)):
            run = subprocess.run(
                ["java", f"-Djava.io.tmpdir={work}", "-XX:+UseParallelGC", "-Xmx512m",
                 "-cp", str(jar), "tlc2.TLC", "-workers", "1", "-seed", "1", "-fp", "0",
                 "-config", policy + ".cfg", "Collector.tla"],
                cwd=work, text=True, capture_output=True, timeout=60)
            log = run.stdout
            require(run.returncode == code and
                    "Finished checking temporal properties" in log and
                    "665 states generated, 526 distinct states found, 0 states left on queue." in log,
                    policy + " completion check")
            if policy == "Fair":
                require("Model checking completed. No error has been found." in log
                        and "Error:" not in log, "fair completion")
            else:
                require(re.findall(r"^Error: .*", log, re.M) == [
                    "Error: Temporal properties were violated.",
                    "Error: The following behavior constitutes a counter-example:"],
                    "missing wake counterexample")
                require(re.findall(r"^State \d+: <(\w+) line", log, re.M) ==
                        ["Bind", "Early", "Probe", "Review", "Keep", "Confirm"] and
                        'pc |-> "Ready"' in log.split("State 7: ")[-1] and
                        "State 8: Stuttering" in log, "stalled before wake")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, default=DEFAULT)
    parser.add_argument("--tlc-jar", type=Path, default=os.environ.get("TLC_JAR"))
    args = parser.parse_args()
    if args.tlc_jar is None:
        parser.error("Set TLC_JAR or supply --tlc-jar")
    try:
        report = check(args.report)
        progress(args.tlc_jar)
    except (OSError, ValueError, LookupError, TypeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Receiver model check failed. {error}\n")
    print(f"Verified ReceiverKeep design report {report}")
    print("26 inputs, 526 distinct states, 15 witnesses and 20 fault controls.")
    print("Fair completion passed. Omitting the wake stalled at Ready as expected.")
    print("Unknown effects can remain reserved. Implementation correspondence remains unresolved.")


if __name__ == "__main__":
    main()

"""Recheck the retained local J4/J5/J17 design evidence without invoking TLC."""
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
if ROOT.name == "target":
    ROOT = ROOT.parent
sys.path.insert(0, str(ROOT.parents[1] / "upgrade14"))
import audit
from audit import require, fingerprint, digest

EXPECTED = {"lookup": (986, 33, 32)}
INPUTS = "4cac1e1344f2e095b364615acc9b1e92f3dc07b021e93a664171e1fef826b143"
SUMMARIES = "bf6e017a4d56498cd9face63db93c41c3e4ff6dee3eef18ea8b3b55860acec09"
TRACES = "a521b15eb0a46579e0297e3e8ab84e7f8d5ce0f98a0427612a4f5dbdb88d561f"


def files():
    pins = {str(f.relative_to(ROOT)): digest(f.read_bytes())
            for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(len(pins) == 36 and fingerprint(pins) == INPUTS, "receipt finder design inputs")
    return pins


def assess(summaries, traces):
    require(len(summaries) == 33 and fingerprint(summaries) == SUMMARIES, "receipt finder summaries")
    require(len(traces) == 66 and fingerprint(traces) == TRACES, "receipt finder traces")


def check(folder=None):
    if folder is None:
        folder = ROOT / "target/design-confirmed"
    raw = (folder / "report.json").read_bytes()
    report = json.loads(raw)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["qualificationRequested"] is False and report["implementation"] == "unresolved"
            and report["skipped"] == [] and report["cliSha256"] == audit.CLI, "finder design scope")
    pins = files()
    require(report["inputs"] == pins, "finder model inputs")
    manifest = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    summaries, traces = {}, {}
    rows = report["checks"]
    require(len(rows) == 33 and len(report["claims"]) == 1, "finder checks")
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
        require(len(checks) == 1 + EXPECTED[model["name"]][2], "finder control count")
        detail = {k: v for k, v in model.items() if k not in
                  ("kind", "command", "claims", "exitCode", "report", "sha256")}
        require(row == dict(spec, model=detail, checks=[c["name"] for c in checks],
                            qualified=False, qualifiedEvidence=[], implementation="unresolved",
                            evidenceKinds=["control", "model"]), spec["id"])
    assess(summaries, traces)
    return {
        "report": digest(raw), "inputs": len(pins), "checks": len(rows),
        "models": {r["module"]: dict(invariant=r["operator"], states=r["distinctStates"],
                                    witnesses=len(r["witnesses"]), controls=EXPECTED[r["name"]][2])
                   for r in rows if r["kind"] == "model"},
        "pins": dict(INPUTS=fingerprint(pins), SUMMARIES=fingerprint(summaries),
                     TRACES=fingerprint(traces)),
        "logs": len(traces),
    }


if __name__ == "__main__":
    result = check()
    require(json.loads((ROOT / "target/design-audit.json").read_bytes()) == result, "design audit")
    print("Receipt finder model verified. 986 bounded states, 33 witnesses and 32 fault controls.")

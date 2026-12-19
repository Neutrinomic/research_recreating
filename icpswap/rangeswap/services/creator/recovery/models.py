"""Recheck the retained local J15/J16 design evidence without invoking TLC."""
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

EXPECTED = {"creator": (1078, 38, 39)}
INPUTS = "587c8670531eccf1566f8a7c58d586d87fbe8823cd9d62e4d9c65318cc3930dd"
SUMMARIES = "7dd15e5c3d70f52e4267e6827e10b7ba0016835de725fcfc56cd5319809aa642"
TRACES = "d791453970cd8854cb05b558f250cacba939c394854dcd63ee8473f748b75bb7"


def files():
    pins = {str(f.relative_to(ROOT)): digest(f.read_bytes())
            for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(len(pins) == 43 and fingerprint(pins) == INPUTS, "creator recovery design inputs")
    return pins


def assess(summaries, traces):
    require(len(summaries) == 40 and fingerprint(summaries) == SUMMARIES, "creator recovery summaries")
    require(len(traces) == 78 and fingerprint(traces) == TRACES, "creator recovery traces")


def check(folder=None):
    if folder is None:
        folder = ROOT / "target/design-confirmed"
    raw = (folder / "report.json").read_bytes()
    report = json.loads(raw)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["qualificationRequested"] is False and report["implementation"] == "unresolved"
            and report["skipped"] == [] and report["cliSha256"] == audit.CLI, "creator design scope")
    pins = files()
    require(report["inputs"] == pins, "creator model inputs")
    manifest = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    summaries, traces = {}, {}
    rows = report["checks"]
    require(len(rows) == 40 and len(report["claims"]) == 1, "creator checks")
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
        require(len(checks) == 1 + EXPECTED[model["name"]][2], "creator control count")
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
    print("Creator model verified. 1,078 bounded states, 38 witnesses and 39 fault controls.")

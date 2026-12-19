"""Recheck the retained local J19 two-payment revenue design evidence without invoking TLC."""
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parents[1] / "upgrade14"))
import audit
from audit import require, fingerprint, digest

EXPECTED = {"revenue": (553, 29, 40)}
INPUTS = "1714ae2c8b4a3f8fe556557dc9bb8669e5aa07e6b2aca34eeb0efadbfabe8a61"
SUMMARIES = "8a67393025b73a586da06531349e962cced0ae3efd6596b1f359f81cf450a11c"
TRACES = "3b7a28726563fcff13b071a8f3fdc75c4babf8d8131e24fc881f55716a7fe4c5"


def distinct(items):
    result = {}
    for key, value in items:
        require(key not in result, "duplicate report key " + key)
        result[key] = value
    return result


def files():
    pins = {str(f.relative_to(ROOT)): digest(f.read_bytes())
            for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(len(pins) == 44 and fingerprint(pins) == INPUTS, "revenue design inputs")
    return pins


def assess(summaries, traces):
    require(len(summaries) == 41 and fingerprint(summaries) == SUMMARIES, "revenue summaries")
    require(len(traces) == 70 and fingerprint(traces) == TRACES, "revenue traces")


def check(folder=None):
    if folder is None:
        folder = ROOT / "target/model-confirmed"
    raw = (folder / "report.json").read_bytes()
    report = json.loads(raw, object_pairs_hook=distinct)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["qualificationRequested"] is False and report["implementation"] == "unresolved"
            and report["skipped"] == [] and report["cliSha256"] == audit.CLI, "revenue design scope")
    pins = files()
    require(report["inputs"] == pins, "revenue model inputs")
    manifest = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    summaries, traces = {}, {}
    rows = report["checks"]
    require(len(rows) == 41 and len(report["claims"]) == 1, "revenue checks")
    original = Path(rows[0]["report"]).parents[1]
    cli, tlc = rows[0]["command"][0], rows[0]["command"][10]
    for spec, row in zip(manifest["check"], rows, strict=True):
        name = spec["name"]
        args = {"{cli}": cli, "{tlc}": tlc, "{out}": str(original / name)}
        require(row["command"] == [args.get(x, x) for x in spec["command"]], name + " command")
        require(row["report"] == str(original / name / "summary.json"), name + " path")
        summaries[name] = audit.check_run(folder / name, spec, row, pins, traces, EXPECTED)
        if spec["kind"] == "model":
            require("ICRules" in summaries[name]["loadedModules"], "IC callback rules")
    for spec, row in zip(manifest["claim"], report["claims"], strict=True):
        checks = [c for c in rows if spec["id"] in c["claims"]]
        model = checks[0]
        require(len(checks) == 1 + EXPECTED[model["name"]][2], "revenue control count")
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
    require(json.loads((ROOT / "target/model-audit.json").read_bytes()) == result, "design audit")
    print("Revenue verified. 553 bounded states, 29 witnesses and 40 fault controls.")

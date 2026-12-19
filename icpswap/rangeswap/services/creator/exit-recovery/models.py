"""Recheck the retained local J16 terminal exit design evidence without invoking TLC."""
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parents[1] / "upgrade14"))
import audit
from audit import require, fingerprint, digest

EXPECTED = {"exit": (398, 32, 40)}
INPUTS = "ea81225b7e0d354cf3e984b1f607c4abf21298a1355609bb9183c627ba63fade"
SUMMARIES = "25e1c8792995509b00a86aaa15a750a788c8c61f629e483312e914da95c9786c"
TRACES = "4d2a517db25c1f14f231a8c8c1a77d25f767529b2533ed793f807a365012d0fb"


def distinct(items):
    result = {}
    for key, value in items:
        require(key not in result, "duplicate report key " + key)
        result[key] = value
    return result


def files():
    pins = {str(f.relative_to(ROOT)): digest(f.read_bytes())
            for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(len(pins) == 44 and fingerprint(pins) == INPUTS, "terminal exit design inputs")
    return pins


def assess(summaries, traces):
    require(len(summaries) == 41 and fingerprint(summaries) == SUMMARIES, "terminal exit summaries")
    require(len(traces) == 73 and fingerprint(traces) == TRACES, "terminal exit traces")


def check(folder=None):
    if folder is None:
        folder = ROOT / "target/model-confirmed"
    raw = (folder / "report.json").read_bytes()
    report = json.loads(raw, object_pairs_hook=distinct)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["status"] == "design-checked"
            and report["designOnly"] is True and report["qualified"] is False
            and report["qualificationRequested"] is False and report["implementation"] == "unresolved"
            and report["skipped"] == [] and report["cliSha256"] == audit.CLI, "exit design scope")
    pins = files()
    require(report["inputs"] == pins, "exit model inputs")
    manifest = tomllib.loads((ROOT / "proof/verification.toml").read_text())
    summaries, traces = {}, {}
    rows = report["checks"]
    require(len(rows) == 41 and len(report["claims"]) == 1, "exit checks")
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
        require(len(checks) == 1 + EXPECTED[model["name"]][2], "exit control count")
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
    print("Creator exit verified. 398 bounded states, 32 witnesses and 40 fault controls.")

"""Recheck the local build 9 measurements without executing any app or contacting a network."""
import hashlib
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
EVIDENCE = ROOT / "evidence"
PREPARED = {"expanded8": "8adf47d0f09466cf9303fc0f0c08e3e5d8a881cb5dea92f28c3e303cf85f48fb",
            "expanded9": "82d5a4e2a4c4c0a52671d9b275dae0f362224c60397fb95b05d7f29981e78276",
            "candidate9": "b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b"}
def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(name, app, group, scenario, simulator):
    stem = OUT / name
    report_path = stem.with_suffix(".json")
    report = json.loads(report_path.read_bytes())
    rows = [line[len(group)+1:] for line in stem.with_suffix(".log").read_text().splitlines()
            if line.startswith(group+" ")]
    if len(rows) != 1 or report["status"] != "PASS" or report["assertionsPassed"] is not True:
        raise ValueError(f"{name} must be a successful installed scenario")
    data = json.loads(rows[0])
    if not (report["pocketIc"]["sha256"] == simulator
            and report["scenario"]["sha256"] == digest(ROOT / "test" / (scenario+".mjs"))
            and report["artifact"]["sha256"] == digest(OUT / app / "rangeswap.manifest.json")
            and report["installedWasmSha256"] == data.get("wasm", data.get("poolWasmSha256")) == PREPARED[app]):
        raise ValueError(f"mismatched input in {name}")
    return dict(data, reportSha256=digest(report_path), logSha256=digest(stem.with_suffix(".log")))


def collect():
    for directory, expected in PREPARED.items():
        if digest(OUT / directory / "rangeswap.wasm") != expected:
            raise ValueError(f"unrecognized image {directory}")
    comparison = runpy.run_path(str(ROOT / "tools/summarize_comparison.py"))["summarize"](
        ("current8", "candidate8"), ("current9", "candidate9"))
    sim = comparison["samples"][0]["pocketIc"]
    series = {}
    for case in ["e9-benchmark", "profile-9-complete"]:
        series[case] = read(case, "expanded9", "RANGESWAP_BENCHMARK", "benchmark", sim)
    runs = series["e9-benchmark"]["runs"]
    if (len(runs) != 8 or sum(r["settled"] for r in runs) != 232
            or sum(r["initializedTickCrossings"] for r in runs) != 40
            or any(r["settled"] != r["submitted"] or r["endBacklog"] or r["timeouts"]
                   or r["admissionRefusals"] for r in runs)):
        raise ValueError("incomplete workload")
    complete = series["profile-9-complete"]
    path = OUT / "profile-9-complete/summary.json"
    summary = json.loads(path.read_bytes())
    capture = complete["capture"]
    if (capture["truncatedDetails"] or capture["profilerSha256"] != sim or summary["truncated"]
            or int(summary["dropped_executions"]) or int(summary["dropped_instructions"])
            or summary["dropped_instructions_incomplete"] or summary["runtime_cost_totals_incomplete"]
            or summary["runtime_costs_truncated"] or int(summary["executions"]) != len(summary["most_expensive_executions"])):
        raise ValueError("incomplete profile")
    complete["summarySha256"] = digest(path)
    complete["traceSha256"] = digest(path.with_name("trace.json.gz"))
    for query, label in [(True, "poolQueryInstructions"), (False, "poolReplicatedInstructions")]:
        turns = [r for r in summary["most_expensive_executions"] if (r["api_type"] == "non replicated query") == query]
        if sum(int(r["instructions"]) for r in turns) != int(capture[label]):
            raise ValueError("mismatch between summary and capture")
        capture["queries" if query else "replicated"] = len(turns)
    for name in ["e8-forwarding-b", "e9-forwarding", "e9-forwarding-batch"]:
        batch = name.endswith("-batch")
        row = read(name, "expanded"+name[1], "FORWARDING_BATCH" if batch else "FORWARDING",
                   "forwarding-batch" if batch else "forwarding", sim)
        if ([row["width"], row["history"], row["measured"]] != [4, 64, 32]
                or int(row["on"]["confirmed"]) != 96 or int(row["off"]["confirmed"]) != 0
                or row["off"]["peerPerTrade"] != 0):
            raise ValueError("unmatched forwarding workload")
        row["incremental"] = row["on"]["poolPerTrade"] + row["on"]["peerPerTrade"] - row["off"]["poolPerTrade"]
        series[name] = row
    if series["e9-forwarding"]["off"]["poolPerTrade"] != series["e9-forwarding-batch"]["off"]["poolPerTrade"]:
        raise ValueError("unequal controls")
    return comparison, series


if __name__ == "__main__":
    paired, workload = collect()
    for name, data in [("paired-build9", paired), ("build9-workload", workload)]:
        path = EVIDENCE / (name+".json")
        payload = json.dumps(data, indent=2, allow_nan=False)+"\n"
        if path.exists() and path.read_text() != payload:
            raise ValueError(f"existing evidence differs in {name}")
        if not path.exists():
            path.write_text(payload)
    for key in ["upstream", "before", "candidate"]:
        print(key, paired[key])
    for key in ["e9-forwarding", "e9-forwarding-batch"]:
        print(key, workload[key]["incremental"])

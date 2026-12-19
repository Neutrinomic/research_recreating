"""Verify exact hashes, complete instruction traces and paired timer behavior."""
from pathlib import Path
import argparse
import gzip
import json
import runpy

HERE = Path(__file__).resolve().parent
runner = runpy.run_path(str(HERE / "capture.py"))
require, sha = runner["require"], runner["sha"]
images = json.loads((HERE / "images.json").read_bytes())
TIMER = ["global timer", "update", "reply callback"]
QUERY = "non replicated query"

def read(path):
    return json.loads(path.read_bytes())

def verify(folder, version, mode):
    report = read(folder / "report.json")
    window = read(folder / "window.json")
    summary = read(folder / "summary.json")
    wasm = images[version]["fees.wasm"]
    with gzip.open(folder / "trace.json.gz") as f:
        # The module dictionary dominates each capture. Validate its identity and
        # hash the entire archive. This report does not symbolize source ranges.
        blob = f.read()
    start = blob.index(b',"modules":')
    end = blob.index(b',"charge_rules":', start)
    require(blob.startswith((',"modules":{"' + wasm + '":').encode(), start), "module dictionary")
    raw = json.loads(blob[:start] + blob[end:])
    if mode == "first":
        controls(version, mode, report, window, summary, raw)
    return check(version, mode, report, window, summary, raw)


def controls(version, mode, report, window, summary, raw):
    def expect(label, r=report, w=window, s=summary, t=raw):
        try:
            check(version, mode, r, w, s, t)
        except ValueError as exc:
            require(str(exc) == label, f"wrong control failure {exc}")
            return
        raise ValueError(f"accepted altered {label}")

    expect("installation", r=dict(report, installedWasmSha256="0" * 64))
    expect("first check", w=dict(window, lastCheckAfter="0"))
    expect("profiler cost differs from canister debit", w=dict(window, after=window["after"] - 1))
    expect("incomplete capture", s=dict(summary, truncated=True))
    expect("trace identity", t=dict(raw, server_generation="another server"))
    expect("execution count", t=dict(raw, executions=raw["executions"][:-1]))
    expect("missing marker", t=dict(raw, executions=raw["executions"][:-1] + [
        dict(raw["executions"][-1], function="canister_query status")]))


def check(version, mode, report, window, summary, raw):
    wasm = images[version]["fees.wasm"]
    require(report["status"] == "PASS" and report["assertionsPassed"] is True, "test failed")
    require(report["artifact"]["sha256"] == images[version]["fees.manifest.json"], "manifest")
    require(report["scenario"]["sha256"] == images["shared"]["profile/minute.mjs"], "scenario")
    require(report["installedWasmSha256"] == window["wasm"] == wasm, "installation")
    require(window["mode"] == mode and window["canister"] == summary["canister_id"], "window")
    require(summary["instance_id"] == 0 and not summary["tracing"], "server instance")
    require(summary["pages"]["detail_complete"] and summary["instructions"]["detail_complete"],
            "incomplete summary")
    require(window["before"] >= window["after"] > 0, "negative balance")
    require(raw["server_generation"] == summary["server_generation"] and
            raw["trace_generation"] == summary["trace_generation"], "trace identity")
    for item in (raw, summary):
        require(item["server_binary_hash"] == report["pocketIc"]["sha256"] ==
                runner["TOOLS"]["pocket-ic"], "profiler")
        require(item["truncated"] is False and item["dropped_executions"] == "0" and
                item["dropped_instructions"] == "0" and item["dropped_instructions_incomplete"] is False and
                item["runtime_costs_truncated"] is False and item["runtime_cost_totals_incomplete"] is False,
                "incomplete capture")
    turns = raw["executions"]
    require(len(turns) == int(summary["executions"]) == int(summary["instructions"]["available_executions"]),
            "execution count")
    due = (version == "v4" and mode != "paused") or mode == "first"
    require([e["api_type"] for e in turns] == ((TIMER if due else []) + [QUERY]), "unexpected turns")
    require(turns[-1]["function"] == "canister_query route_cursor" and turns[-1]["outcome"] == "reply",
            "missing marker")
    if due:
        require(turns[0]["function"] == "canister_global_timer" and
                turns[1]["function"] == "canister_update <cdk-rsx internal> timer_executor" and
                [e["outcome"] for e in turns[:-1]] == ["no_response","reply","no_response"],
                "unexpected timer")
    for index, e in enumerate(turns):
        p, a = e["instruction_profile"], e["attempt"]
        require(e["module_hash"] == wasm and e["sequence_number"] == str(index), "turn identity")
        require(a["status"] == "completed" and a["memory_details_available"] and a["instructions_available"]
                and not a["slice_details_truncated"] and not e["detail_truncated"] and not p["truncated"]
                and not p["module_origin_map_unavailable"] and not p["page_details_truncated"]
                and not p["stack_details_truncated"], "incomplete turn")
        replicated = e["api_type"] != QUERY
        require(e["disposition"]["state"] == ("committed" if replicated else "not_applicable"),
                "unexpected state disposition")
        require(e["wasm_memory_size"] == summary["wasm_memory_size"] and
                int(e["stable_memory_size"]) == 0, "unexpected memory")
        require(int(e["instructions"]) >= int(e["page_access_instructions"]) > 0, "turn cost")
    for key, field in [("instructions","total"), ("page_access_instructions","page_access_total")]:
        require(sum(int(e[key]) for e in turns) == int(summary["instructions"][field]), field)
    # The query marker contributes no replicated cycle charges.
    def cost(rows):
        return sum((-1 if r["kind"] == "refund" else 1) * int(r["amount"])
                   for r in rows if r["unit"] == "cycles")
    balance = window["before"] - window["after"]
    require(balance == cost(raw["runtime_cost_totals"]) == cost(summary["runtime_cost_totals"]),
            "profiler cost differs from canister debit")
    storage = cost([r for r in raw["runtime_cost_totals"] if r["rule_id"] == "ic.cycles.storage.v1"])
    replicated_cost = balance - storage
    require((replicated_cost > 0) == due, "unexpected non-storage charge")
    start, end = int(window["lastCheckBefore"]), int(window["lastCheckAfter"])
    if mode == "first":
        require(start == 0 and end == int(turns[0]["time_nanos"]) > 0, "first check")
    else:
        require(start == end and (start > 0) == (mode == "waiting"), "extra check")
    return {
        "mode": mode, "replicated": len(turns)-1,
        "instructions": sum(int(e["instructions"]) for e in turns[:-1]),
        "pageInstructions": sum(int(e["page_access_instructions"]) for e in turns[:-1]),
        "byTurn": [int(e["instructions"]) for e in turns[:-1]],
        "queryInstructions": int(turns[-1]["instructions"]),
        "timerCycles": replicated_cost, "storage": storage, "receiverCycles": balance,
        "heapPages": int(summary["wasm_memory_size"]),
    }


def group(root, version):
    runner["inputs"](version)
    settings = read(root / "settings.json")
    require(settings["version"] == version and settings["tools"] == runner["TOOLS"] and
            settings["parameters"] == runner["PARAMETERS"], "run settings")
    return [verify(root / mode, version, mode) for mode in runner["MODES"]]


def original(item, version):
    name = item["root"]
    require(name.startswith("profile-" + version + "-") and Path(name).name == name, "run directory")
    root = HERE.parent / "target" / name
    files = {f"{m}/{f}" for m in runner["MODES"] for f in
             ("report.json", "test.log", "window.json", "summary.json", "trace.json.gz")}
    require(set(item["files"]) == files | {"settings.json"}, "missing evidence")
    for filename, digest in item["files"].items():
        require(sha(root / filename) == digest, filename)
    return root


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pair", nargs=2, type=Path, metavar=("V4", "V5"),
                        help="Check fresh run directories against the recorded costs.")
    opts = parser.parse_args()
    saved = read(HERE / "evidence.json")
    versions = ("v4", "v5")
    if opts.pair:
        pairs = [opts.pair]
    else:
        pairs = [[original(saved[label][v], v) for v in versions] for label in ("captures", "repeated")]
        for filename in ("disabled.html", "first.html"):
            require(sha(HERE / filename) == saved["views"][filename], filename)
    directories = [folder.resolve() for pair in pairs for folder in pair]
    require(len(set(directories)) == len(directories), "capture reused")
    for pair in pairs:
        first, second = [read(path / "settings.json") for path in pair]
        require(first | {"version": "v5"} == second, "different capture environments")
        values = {v: group(path, v) for v, path in zip(versions, pair)}
        require(values == saved["results"], "observations changed")
    print(json.dumps(values, indent=2))

if __name__ == "__main__":
    main()

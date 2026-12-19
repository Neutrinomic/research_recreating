"""Read local V5 receipts and independently reconcile registry costs."""
import gzip
import json
import math
import sys
from collections import Counter
from hashlib import sha256
from pathlib import Path
from statistics import median

HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[2] / "target"
BUILD = TARGET / "reg14-strict/final/build"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CASES = {"direct": (1, "candidate13", "upgrade1314"),
         "chain": (64, "upgrade9111213", "upgrade911121314")}


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def check_trace(base, row, wasm, width):
    name = str(base)
    with gzip.open(name + ".trace.json.gz") as stream:
        raw = json.load(stream)
    summary = read(Path(name + ".summary.json"))
    assert raw["server_binary_hash"] == POCKET
    assert raw["truncated"] is raw["dropped_instructions_incomplete"] is False
    assert int(raw["dropped_executions"]) == int(raw["dropped_instructions"]) == 0
    assert raw["runtime_costs_truncated"] is raw["runtime_cost_totals_incomplete"] is False
    assert summary["pages"]["detail_complete"] is True
    events = raw["executions"]
    assert len(events) == int(summary["executions"]) == int(row["executions"])
    assert Counter(e["outcome"] for e in events) == {"no_response": 4 * width, "reply": width}
    assert [e["function"] for e in events if e["api_type"] == "update"] == [
        "canister_update record_pool_upgrade"] * width
    for e in events:
        assert e["module_hash"] == wasm and not e["detail_truncated"]
        assert e["attempt"]["status"] == "completed" and e["attempt"]["instructions_available"]
        assert e["disposition"]["state"] == "committed"
    instructions = sum(int(e["instructions"]) for e in events)
    assert instructions == int(summary["instructions"]["total"]) == int(row["instructions"])
    charges = Counter()
    for entry in raw["runtime_cost_totals"]:
        if entry["unit"] == "cycles":
            sign = {"refund": -1, "prepayment": 1, "debit": 1}[entry["kind"]]
            charges[entry["rule_id"]] += sign * int(entry["amount"])
    assert sum(charges.values()) == int(row["billed"]) == int(row["debit"])
    assert charges["ic.cycles.execution.v1"] == 5_000_000 * len(events) + 2 * instructions
    return dict(instructions=instructions, executions=len(events), cycles_by_rule=charges)


def check_run(folder, route, width, sample, wasm):
    base = folder / f"{route}-{width}-{sample}"
    report = read(base.with_suffix(".json"))
    assert report["status"] == "PASS" and report["assertionsPassed"] is True
    assert report["scenario"]["sha256"] == digest(HERE / "scenario.mjs")
    assert report["pocketIc"]["sha256"] == POCKET
    assert report["artifact"]["sha256"] == digest(BUILD / "registry.manifest.json")
    assert report["installedWasmSha256"] == wasm
    result = read(base.with_suffix(".measure.json"))
    prefix = "REGISTRY14_PROFILE "
    logged = [json.loads(line[len(prefix):]) for line in base.with_suffix(".log").read_text().splitlines()
              if line.startswith(prefix)]
    assert logged == [result]
    count, previous, current = CASES[route]
    assert (result["path"], result["width"], result["count"], result["payloadBytes"]) == (route, width, count, 80)
    assert result["wasm"] == wasm and result["trace"] == ("0" if len(sample) == 1 else sample)
    for field, pool in [("from", previous), ("to", current)]:
        assert result[field] == digest(TARGET / pool / "rangeswap.wasm")
    rows = result["samples"]
    assert [row["phase"] for row in rows] == (["single"] if width == 1 else ["pair", "retry"])
    for row in rows:
        n = 2 if row["phase"] == "pair" else 1
        assert row["replies"] == ([2, 2] if n == 2 else [0])
        assert math.isfinite(row["elapsedMs"]) and row["elapsedMs"] > 0
        probe, before, after = [row[key] for key in ("probe", "before", "after")]
        for key in ("wasm_memory_size", "stable_memory_size"):
            assert probe[key] == before[key] == after[key]
        cost = int(before["cycles"]) - int(after["cycles"])
        probe_cost = int(probe["cycles"]) - int(before["cycles"])
        assert cost == int(row["rawDebit"]) and probe_cost == int(row["probeDebit"])
        assert cost - probe_cost == int(row["debit"]) > 0
        if result["trace"] == row["phase"]:
            row.update(check_trace(base, row, wasm, n))
    return rows


def summarize(folder):
    for line in (HERE / "inputs.sha256").read_text().splitlines():
        expected, file = line.split("  ", 1)
        assert digest(HERE / file) == expected, file
    wasm = digest(BUILD / "registry.wasm")
    assert read(BUILD / "registry.manifest.json")["wasmSha256"] == wasm
    previous = read(TARGET / "reg13-rotation/profiles/measured.json")
    out = dict(registry=wasm, pocket_ic=POCKET, payload_bytes=80, inputs=digest(HERE / "inputs.sha256"))
    for route, (count, _, _) in CASES.items():
        phases = {}
        for width, samples in [(1, "abc"), (2, "a")]:
            ordinary = [check_run(folder, route, width, name, wasm) for name in samples]
            names = ["single"] if width == 1 else ["pair", "retry"]
            captures = [check_run(folder, route, width, name, wasm) for name in names]
            for i, capture in enumerate(captures):
                t = capture[i]
                for measured in ordinary + captures:
                    row = measured[i]
                    assert all(row[field] == t[field] for field in ("phase", "probeDebit", "rawDebit", "debit"))
                timing = [measured[i]["elapsedMs"] for measured in ordinary]
                phases[t["phase"]] = dict(replies=t["replies"], samples_ms=timing, median_ms=median(timing),
                    raw_cycles=int(t["rawDebit"]), probe_cycles=int(t["probeDebit"]), cycles=int(t["debit"]),
                    cycles_by_rule=t["cycles_by_rule"], instructions=t["instructions"], executions=int(t["executions"]),
                    heap_growth=0, stable_growth=0)
        ref = previous["direct" if route == "direct" else "series"]
        out[route] = dict(positions=count, **phases,
            pair_and_retry_cycles=phases["pair"]["cycles"] + phases["retry"]["cycles"],
            raw_cycle_delta_vs_v4=phases["single"]["raw_cycles"] - ref["registry_cycle_debit"],
            instruction_delta_vs_v4=phases["single"]["instructions"] - ref["registry_instructions"])
    return out


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("verification requires Python assertions")
    print(json.dumps(summarize(Path(sys.argv[1])), indent=2))

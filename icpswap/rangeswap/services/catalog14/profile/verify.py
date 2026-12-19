"""Reconcile local, ordinary catalog balance deltas with matched PocketIC traces."""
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
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CASES = [("v1", 64), ("v2", 64), ("v2", 128)]
# method, mode, ordinary journeys, recorded executions per journey
METRICS = {
    "owner": ("get_user_pools", "query", 24, 1),
    "capacity": ("fill_capacity", "query", 24, 1),
    "follow": ("follow", "update", 20, 1),
    "ingest": ("ingest", "update", 8, 13),
    "pair": ("ingest", "update", 4, 26),
    "latest": ("owner_pools_page", "query", 24, 1),
    "empty": ("owner_pools_page", "query", 24, 1),
    "walk": ("owner_pools_page", "query", 24, 2),
}


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def receipt(base, version, count, traced):
    build = TARGET / "index" / f"catalog-growth-{version}" / "build"
    report = read(base.with_suffix(".json"))
    assert report["status"] == "PASS" and report["assertionsPassed"] is True
    assert report["scenario"]["sha256"] == digest(HERE / "scenario.mjs")
    assert report["pocketIc"]["sha256"] == HOST
    assert report["artifact"]["sha256"] == digest(build / "catalog.manifest.json")
    assert report["installedWasmSha256"] == digest(build / "catalog.wasm")
    result = read(base.with_suffix(".measure.json"))
    lines = base.with_suffix(".log").read_text().splitlines()

    def logged(prefix):
        return [json.loads(line[len(prefix):]) for line in lines if line.startswith(prefix)]

    assert logged("CATALOG14_COST ") == [result]
    assert logged("CATALOG_PEERS ") == [{"rangeswap": digest(TARGET / "expanded8/rangeswap.wasm"),
        "ledger": digest(TARGET / "ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")}]
    assert (result["version"], result["count"], result["traced"]) == (version, count, traced)
    assert result["hash"] == report["installedWasmSha256"] and result["head"] != result["last"]
    assert int(result["rows"]) == (24 if traced else 104)
    expected = {"owner", "capacity", "follow", "ingest", "pair"}
    if version == "v2":
        expected.add("latest")
    if count == 128:
        expected.update(["empty", "walk"])
    assert set(result["results"]) == expected
    return result


def trace_metrics(base, name, wasm, metric):
    path = str(base) + "." + name
    summary = read(Path(path + ".summary.json"))
    with gzip.open(path + ".trace.json.gz") as stream:
        raw = json.load(stream)
    assert raw["server_binary_hash"] == HOST
    for field in ("truncated", "dropped_instructions_incomplete", "runtime_costs_truncated",
                  "runtime_cost_totals_incomplete"):
        assert raw[field] is False, field
    assert int(raw["dropped_executions"]) == int(raw["dropped_instructions"]) == 0
    assert summary["pages"]["detail_complete"] is True
    method, mode, _, n = METRICS[name]
    events = raw["executions"]
    assert len(events) == int(summary["executions"]) == int(metric["trace"]["executions"]) == n
    calls = 2 if name in ("pair", "walk") else 1
    assert sum(e["function"] == f"canister_{mode} {method}" for e in events) == calls
    assert Counter(e["outcome"] for e in events) == Counter(reply=calls, no_response=n-calls)
    for e in events:
        assert e["module_hash"] == wasm and not e["detail_truncated"]
        assert e["attempt"]["status"] == "completed" and e["attempt"]["instructions_available"]
        assert e["disposition"]["state"] == ("committed" if mode == "update" else "not_applicable")
    instructions = sum(int(e["instructions"]) for e in events)
    assert instructions == int(summary["instructions"]["total"]) == int(metric["trace"]["instructions"])
    charges = Counter()
    for entry in raw["runtime_cost_totals"]:
        if entry["unit"] == "cycles":
            sign = {"refund": -1, "prepayment": 1, "debit": 1}[entry["kind"]]
            charges[entry["rule_id"]] += sign * int(entry["amount"])
    assert sum(charges.values()) == int(metric["trace"]["billed"]) == int(metric["debit"])
    if mode == "update":
        assert charges["ic.cycles.execution.v1"] == 5_000_000*n + 2*instructions
    else:
        assert not charges
    return dict(instructions=instructions, executions=n, cycles_by_rule=charges,
                distinct_accessed=int(summary["pages"]["distinct_accessed"]),
                distinct_written=int(summary["pages"]["distinct_written"]))


def compare(base, name, wasm, ordinary, traced):
    method, mode, n, _ = METRICS[name]
    width = 2 if name == "pair" else 1
    assert ordinary["trace"] is None
    for m in (ordinary, traced):
        assert [m["method"], m["mode"], m["width"]] == [method, mode, width]
        assert int(m["payloadBytes"]) == int(ordinary["payloadBytes"]) > 0
        probe, before, after = [m[k] for k in ("probe", "before", "after")]
        for field in ("wasm_memory_size", "stable_memory_size"):
            assert probe[field] == before[field] == after[field]
        raw = int(before["cycles"])-int(after["cycles"])
        overhead = int(probe["cycles"])-int(before["cycles"])
        assert raw == int(m["rawDebit"]) and overhead == int(m["probeDebit"]) == 1_566_000
        assert raw - overhead == int(m["debit"]) == int(ordinary["debit"])
    stats = trace_metrics(base, name, wasm, traced)
    times = ordinary["elapsedMs"]
    assert len(times) == n and all(math.isfinite(x) and x > 0 for x in times)
    assert len(traced["elapsedMs"]) == 1
    return dict(method=method, mode=mode, samples=n, successes=n, refusals=(width-1)*n,
                timeouts=0, outstanding_calls=0, p50_ms=median(times),
                nearest_rank_p95_ms=sorted(times)[math.ceil(.95*n)-1],
                successful_journeys_per_timed_second=1000*n/sum(times),
                request_bytes_per_journey=width*int(ordinary["payloadBytes"]),
                raw_cycles=raw, probe_cycles=overhead, cycles=raw-overhead,
                heap_growth=0, stable_growth=0, **stats)


def summarize(folder):
    for line in (HERE / "inputs.sha256").read_text().splitlines():
        expected, file = line.split("  ", 1)
        assert digest(HERE / file) == expected, file
    result = dict(host=HOST, inputs=digest(HERE / "inputs.sha256"))
    for version, count in CASES:
        case = f"{version}-{count}"
        name = folder / (case + "-1")
        a = receipt(folder / (case + "-0"), version, count, False)
        b = receipt(name, version, count, True)
        assert (a["head"], a["last"]) == (b["head"], b["last"])
        metrics = {k: compare(name, k, a["hash"], v, b["results"][k]) for k, v in a["results"].items()}
        result[case] = dict(wasm=a["hash"], head=a["head"], last=a["last"], metrics=metrics)
    for field in ("head", "last"):
        assert result["v1-64"][field] == result["v2-64"][field]
    for k, row in result["v1-64"]["metrics"].items():
        assert row["request_bytes_per_journey"] == result["v2-64"]["metrics"][k]["request_bytes_per_journey"]
    return result


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("verification requires Python assertions")
    print(json.dumps(summarize(Path(sys.argv[1])), indent=2))

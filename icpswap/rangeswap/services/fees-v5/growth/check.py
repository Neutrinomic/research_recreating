"""Verify the paired local installs, samples, profiler charges and execution windows."""
import gzip
from hashlib import sha256
import json
from math import ceil, isfinite
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
POCKET = Path.home() / ".local/bin/pocket-ic"


def digest(file):
    return sha256(Path(file).read_bytes()).hexdigest()


def require(condition, label):
    if not condition:
        raise ValueError(f"inconsistent measurement for {label}")


def image(version):
    folder = APP / f"services/fees-v{version}/target/exact/build"
    manifest = folder / "fees.manifest.json"
    contract = json.loads(manifest.read_text())
    wasm = digest(folder / "fees.wasm")
    require(wasm == contract['wasmSha256'], manifest)
    outputs = {o["path"]: o["sha256"] for o in contract["outputs"]}
    for ext in ["wasm", "wire.json", "wire.ts", "wire.runtime.mjs", "wire.codec.mjs"]:
        file = folder / f"fees.{ext}"
        require(outputs[str(file)] == digest(file), file)
    return dict(manifest=digest(manifest), wasmSha256=wasm, client=digest(folder / "fees.wire.ts"))


def trace(folder, task, row, debit):
    detail = folder / (task + ".json.gz")
    report = folder / (task + ".json")
    summary = json.loads(report.read_bytes())
    require(summary["server_binary_hash"] == row["binaryHash"], task)
    require(summary["canister_id"] == row["receiver"] and not summary["tracing"], task)
    require(summary["instructions"]["detail_complete"] and summary["pages"]["detail_complete"], task)
    with gzip.open(detail, "rb") as f:
        raw = json.load(f)
    for dump in [summary, raw]:
        require(not any(dump[key] for key in ["truncated", "dropped_instructions_incomplete",
                    "runtime_costs_truncated", "runtime_cost_totals_incomplete"]), task)
        require(int(dump["dropped_executions"]) == int(dump["dropped_instructions"]) == 0, task)
        require(dump["server_binary_hash"] == row["binaryHash"], task)
    require(raw["trace_generation"] == summary["trace_generation"], task)
    require(raw["runtime_cost_totals"] == summary["runtime_cost_totals"], task)
    charges = {}
    for item in summary["runtime_cost_totals"]:
        if item["unit"] == "cycles":
            rule = item["rule_id"]
            sign = {"refund": -1, "debit": 1, "prepayment": 1}[item["kind"]]
            charges[rule] = charges.get(rule, 0) + sign * int(item["amount"])
    require(sum(charges.values()) == debit, task + " profiler charge")
    executions = raw["executions"]
    require(len(executions) == int(summary["executions"]) < 16, task)
    n = {"sync1": 3, "sync32": 7, "payment32": 5}[task]
    require(len(executions) == n, task + " callback count")
    for e in executions:
        require(e["module_hash"] == row["wasmSha256"], task)
        require(e["attempt"]["status"] == "completed", task)
        require(e["attempt"]["instructions_available"] and e["attempt"]["memory_details_available"], task)
        require(not e["detail_truncated"] and not e["instruction_profile"]["truncated"], task)
        require(e["api_type"] in ("update", "reply callback"), task)
    updates = [e["function"] for e in executions if e["api_type"] == "update"]
    method = "transfer_all" if task == "payment32" else "start"
    require(updates == ["canister_update " + method, "canister_update advance"], task)
    instructions = sum(int(e["instructions"]) for e in executions)
    page = sum(int(e["page_access_instructions"]) for e in executions)
    require(instructions == int(summary["instructions"]["total"]), task)
    require(page == int(summary["instructions"]["page_access_total"]), task)
    return dict(executions=n, instructions=instructions, pageInstructions=page,
                accessed=int(summary["pages"]["distinct_accessed"]),
                written=int(summary["pages"]["distinct_written"]),
                charges=charges, summary=digest(report), raw=digest(detail))


def metric(rows):
    times = sorted(r["elapsedMs"] for r in rows)
    costs = {r["cycles"] for r in rows}
    require(len(costs) == 1, "repeatability")
    n = len(rows)
    return dict(n=n, width=rows[0]["width"], refused=sum(r["refused"] for r in rows),
                p50ms=round(times[ceil(n * .5) - 1], 3), p95ms=round(times[ceil(n * .95) - 1], 3),
                completedPerSecond=round(n * 1000 / sum(times), 3), cycles=costs.pop())


def audit(root):
    for name in ("fixtures.sha256", "v5.sha256"):
        for line in (HERE / name).read_text().splitlines():
            expected, path = line.split("  ")
            require(digest(HERE / path) == expected, path)
    shared = dict(binaryHash=digest(POCKET), scenario=digest(HERE / "market.mjs"),
                  runner=digest(HERE / "run.mjs"),
                  poolHash=digest(APP / "target/candidate14/rangeswap.wasm"),
                  registryHash=digest(APP / "target/reg14-strict/final/build/registry.wasm"),
                  ledgerHash=digest(APP / "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"))
    require(shared["binaryHash"] == "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4", "PocketIC")
    common = {}
    versions = {}
    costs = {}
    for v in (4, 5):
        pinned = image(v)
        metrics = {}
        captures = {}
        reports = {}
        observed = {}
        for run in ("a", "b", "profile"):
            folder = root / f"v{v}-{run}"
            path = folder / "report.json"
            row = json.loads(path.read_text())
            require((row["version"], row["run"]) == (v, run), path)
            require(all(row[k] == val for k, val in (shared | pinned).items()), path)
            require(0 <= row["endMs"] - row["startMs"] < 1000, path)
            require(row["payment"] == dict(paid=8, gross=10, block="10", replay=False), path)
            for key in ("env", "server", "receiver", "registry", "payment", "payloads", "startMs"):
                require(row[key] == common.setdefault(key, row[key]), key)
            require([s["pools"] for s in row["snapshots"]] == [1, 32], path)
            listing = [s["listingHash"] for s in row["snapshots"]]
            require(listing == common.setdefault("listing", listing), path)
            for s in row["snapshots"]:
                require(s["before"] == s["after"] == row["finalMemory"], path)
            reports[run] = dict(sha256=digest(path), ticks=row["ticks"], memory=row["finalMemory"])
            wave = ["expanded", "sync"] if run == "profile" else ["expanded"] + ["sync"] * 10 + ["burst"] * 5
            expected = [(k, n) for n in (1, 32) for k in wave] + [("payment", 32)]
            require([(r["task"], r["pools"]) for r in row["samples"]] == expected, path)
            for r in row["samples"]:
                key = r["task"] + str(r["pools"])
                width = 4 if r["task"] == "burst" else 1
                require(r["width"] == width and r["refused"] == width - 1, key)
                require(0 < r["startMs"] < r["elapsedMs"] and isfinite(r["elapsedMs"]), key)
                require(0 < r["cycles"] == r["before"] - r["after"], key)
                require(observed.setdefault(key, r["cycles"]) == r["cycles"], key)
                if run != "profile":
                    metrics.setdefault(key, []).append(r)
                elif r["task"] != "expanded":
                    captures[key] = trace(folder, key, row, r["cycles"])
        costs[v] = observed
        versions[f"v{v}"] = dict(**pinned, reports=reports,
            measurements={key: metric(samples) for key, samples in metrics.items()}, traces=captures)
    return dict(folder=root.name, inputs=shared, configuration=common, **versions,
                receiverCycleChange={k: costs[5][k] - n for k, n in costs[4].items()})


if __name__ == "__main__":
    print(json.dumps(audit(Path(sys.argv[1])), indent=2))

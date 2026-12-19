"""Check paired PocketIC reports, then publish the measurements without host paths.

Run from the application with Python 3.11+. The installed test stores its
ordinary report and one log alongside it. No subprocesses or network access.
"""
from pathlib import Path
import hashlib
import json
from statistics import median

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
UPSTREAM = "c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440"
SCENARIO = ROOT / "test/compare.mjs"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_run(name, app):
    stem = OUT / name
    report = json.loads(stem.with_suffix(".json").read_bytes())
    rows = [s.removeprefix("PAIRED_COMPARISON ") for s in stem.with_suffix(".log").read_text().splitlines()
            if s.startswith("PAIRED_COMPARISON ")]
    if len(rows) != 1 or report["status"] != "PASS" or not report["assertionsPassed"]:
        raise ValueError(f"{name} must be a successful paired run")
    run = json.loads(rows[0])
    artifact = OUT / app / "rangeswap.manifest.json"
    if not (report["artifact"]["sha256"] == sha(artifact)
            and run["originalHash"] == UPSTREAM
            and report["scenario"]["sha256"] == sha(SCENARIO)
            and report["installedWasmSha256"] == run["appHash"] == sha(artifact.with_name("rangeswap.wasm"))
            and json.loads(artifact.read_bytes())["wasmSha256"] == run["appHash"]):
        raise ValueError(f"mismatched source or build for {name}")
    mint, result = run["mint"], run["result"]
    pools = ["icpswap", "rangeswap"]
    if [m["pool"] for m in mint] != pools or len(result) != 4:
        raise ValueError("unpaired measurements")
    for route, data in [("direct", result[:2]), ("wallet", result[2:])]:
        if [r["pool"] for r in data] != pools or data[0]["gross"] != data[1]["gross"]:
            raise ValueError("unmatched economic result")
        for r in data:
            if (r["route"] != route or r["n"] != 32 or int(r["cycles"]) <= 0
                    or r["cyclesPerTrade"] != int(r["cycles"]) / r["n"]):
                raise ValueError("inconsistent sample or unit cost")
    return dict(name=name, pocketIc=report["pocketIc"]["sha256"], report=sha(stem.with_suffix(".json")), **run)


def summarize(before=("base8", "expanded6"), after=("current8", "candidate8")):
    first = [read_run(f"pair-{before[0]}-{i}", before[1]) for i in range(1, 4)]
    last = [read_run(f"pair-{after[0]}-{i}", after[1]) for i in range(1, 4)]
    if len({r["pocketIc"] for r in first + last}) != 1:
        raise ValueError("mismatched PocketIC hosts")

    def metrics(runs, j):
        def unit(i, key):
            return median(float(r["result"][i][key]) for r in runs)
        return dict(openCycles=median(int(r["mint"][j]["cycles"]) for r in runs),
                    directCycles=unit(j, "cyclesPerTrade"), walletCycles=unit(j+2, "cyclesPerTrade"),
                    finalHeapBytes=int(unit(j+2, "heap")), memoryBytes=int(unit(j+2, "totalMemory")),
                    reportedIdleCyclesPerDay=int(unit(j+2, "idleCyclesPerDay")), directTimeMs=unit(j, "p50"),
                    walletTimeMs=unit(j+2, "p50"))

    return dict(sourceCommit="5975bb2b3467c08d3e6efff057cc0582ca0342f8",
                scenario=sha(SCENARIO), ledger=sha(OUT/"ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"),
                method="Median of three per-run means for cycles per trade. Times are medians of local run medians. "
                       "Each mint is one sample. The upstream column uses the three candidate pairings.",
                upstream=metrics(last, 0), before=metrics(first, 1), candidate=metrics(last, 1),
                samples=first + last)


if __name__ == "__main__":
    data = summarize()
    dest = ROOT / "evidence/paired-comparison.json"
    dest.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")
    for key in ["upstream", "before", "candidate"]:
        print(key, data[key])

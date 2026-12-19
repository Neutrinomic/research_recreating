"""Reproduce the local C11 workload evidence from frozen files, without installing anything.

Run with python3 -I -B tools/workload11.py --check, or omit --check for JSON on stdout.
Optional --pocket-ic and --upstream-wasm hash the original external binaries without
running them. The default check verifies their identities in the pinned records.
"""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
FIXTURE = "plan11-integrated/build"
LEDGER = "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"
LEDGER_HASH = "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
ORIGINAL = "c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440"
HELPER = "b54bdd1f88b856da2bd355f99e26709def2aa243c0083cd1396ad6c9fff14e1f"
PAIRED = "fee152efa196ad658035f13678175e8e6caae4865b73cbb57325a091a557945d"
PROOF = "c8289fba2a5446f66edbcbcbaf2b0a5bbbbc187aa227009d870480795de9aa75"
# The ordinary benchmark calls configure(), which requires the seeded local-fixtures image.
# Only the paired runs directly exercised the unseeded C11 release.
IMAGES = {
    "candidate10": ("2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5",
                    "562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1"),
    "candidate11": ("d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64",
                    "688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0"),
    FIXTURE: ("4d412e5a2b1d6ceface33698a0d4e5b15b383cbb5a2090ad66b8ee2592fc4ca6",
              "090aac036a70ccc0d0cf61ea27f2483a71b918f205bd9c2571302476d355451d"),
}
# The runner report pins the image and scenario but does not commit to stdout.
# Pin both separately, including each repeated sample's distinct measurement log.
RECEIPTS = {
    "e11-benchmark": "20e58f31ff3213655ed0a403e60326ea5491a5b91650fee7ca64bf7656851ab5",
    "candidate10": "2b65a265c01f2a09290ea47e471fb886b4bcd8d450a3624a419a0ef8baad18bd",
    "candidate11": "d560ee2c564aa35747059ff6b618c6b6eb0ba2ed1e7e8aa114ef2f683745c7a3",
}
LOGS = {
    "e11-benchmark": "db90315a85398646fb5fed9b44e988b88c843bd412a839b6c489607a168a5ec6",
    "pair-current10-1": "324b2d947208408f48580b1ebd261218ef998fe81acf5d93e82cecd5e49aab4b",
    "pair-current10-2": "8d1b4fc4b984a531d2adf902cd8c5665284ec7c72c554d86b0642c1e6c5bc363",
    "pair-current10-3": "edfb9dbfcd477304b5caaaabb261ef8babddbbebe58824fe54b0768af307d1e4",
    "pair-current11-1": "8cd4651257c50076c726ce451d455c273fd83b5dfc6c9b5d55caf380a48c165d",
    "pair-current11-2": "7e201a6e539f64ce55608ad93a2e0704391b5bbbfd382402876e2326ce06d229",
    "pair-current11-3": "edef977138a119d579a324fa14d166409a13dc3d13835f9650166768958e89d6",
}
# width, warm-up history, measured waves, input atoms, delayed ledger self-calls
CASES = {
    "single": (1, 4, 32, 100, 0), "history": (1, 64, 32, 100, 0),
    "pair": (2, 4, 16, 100, 0), "burst": (8, 4, 4, 100, 0),
    "delayed": (1, 4, 32, 100, 255), "recovery": (1, 4, 32, 100, 255),
    "partial": (1, 1, 20, 8000, 0), "fullOnly": (1, 4, 20, 4000, 0),
}


def require(ok, label):
    if not ok:
        raise ValueError(f"workload11 mismatch in {label}")


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def pinned(path, expected):
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == expected, path)
    return data


def matches(path, record):
    require(path.stat().st_size == record["bytes"] and sha(path) == record["sha256"], path)


def encode(data):
    return json.dumps(data, indent=2, allow_nan=False) + "\n"


def image(name):
    pin, wasm = IMAGES[name]
    folder = OUT / name
    data = json.loads(pinned(folder / "rangeswap.manifest.json", pin))
    build = data["canonicalBuild"]
    features = ["local-fixtures"] if name == FIXTURE else []
    require(data["features"] == build["features"] == features and data["wasmSha256"] == wasm
            and data["sourceUnchangedDuringBuild"] is True and build["target"] == "wasm64-unknown-unknown", name)
    outputs = {}
    for entry in data["outputs"]:
        label = Path(entry["path"]).name
        require(label not in outputs, label)
        matches(folder / label, entry)
        outputs[label] = entry["sha256"]
    require(outputs["rangeswap.wasm"] == wasm, name)
    base = Path(build["manifest_path"]).parent
    files = {Path(row["path"]).relative_to(base).as_posix(): row["sha256"] for row in data["sources"]
             if Path(row["path"]).is_relative_to(base)}
    scenario = "benchmark" if name == FIXTURE else "compare"
    for item in [LEDGER, "peers/ledger/idl.mjs", "test/package.json", "test/package-lock.json",
                 "test/rehearse.mjs", "test/chunked.mjs", f"test/{scenario}.mjs"]:
        require(files[item] == sha(ROOT / item), item)
    require(files[LEDGER] == LEDGER_HASH, name)
    return files, dict(manifestSha256=pin, wasmSha256=wasm, wireSha256=outputs["rangeswap.wire.json"],
                       features=features, checkedOutputs=len(outputs))


def program(files):
    return {k: v for k, v in files.items() if k.startswith(("src/", "design/"))
            or k in ("Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "build.rs")}


def check_plan(files):
    folder = OUT / "plan11-integrated"
    proof = json.loads(pinned(folder / "report.json", PROOF))
    require(proof["status"] == "checks-passed" and not proof["skipped"] and proof["inputs"] == files,
            "fixture plan inputs")
    status = {"model": "bounded", "control": "fault-detected", "custom": "app-command-passed",
              "build": "verified", "installed": "PASS"}
    build, = [r for r in proof["checks"] if r["kind"] == "build"]
    recorded = Path(build["report"]).parent.parent
    require(recorded.name == folder.name, "recorded proof directory")
    counts = Counter()
    for row in proof["checks"]:
        kind = row["kind"]
        require(row["status"] == status[kind] and row["exitCode"] == int(kind == "control"), row["name"])
        if "report" in row:
            path = folder / Path(row["report"]).relative_to(recorded)
            require(path.resolve().is_relative_to(folder) and sha(path) == row["sha256"], path)
        if kind == "build":
            require(row["sha256"] == IMAGES[FIXTURE][0], "plan image")
        counts[kind] += 1
    require(counts == dict(model=14, control=14, custom=1, build=1, installed=18), "plan checks")
    return dict(sha256=PROOF, status=proof["status"], checks=counts, implementation=proof["implementation"])


def read_run(name, image_name):
    seeded = image_name == FIXTURE
    pin = RECEIPTS[name if seeded else image_name]
    report = json.loads(pinned(OUT / (name + ".json"), pin))
    log = pinned(OUT / (name + ".log"), LOGS[name]).decode()
    scenario = ROOT / "test" / ("benchmark.mjs" if seeded else "compare.mjs")
    manifest = OUT / image_name / "rangeswap.manifest.json"
    recorded_root = Path(report["scenario"]["path"]).parents[1]
    for path, key in [(scenario, "scenario"), (manifest, "artifact")]:
        matches(path, report[key])
        require(Path(report[key]["path"]) == recorded_root / path.relative_to(ROOT), key)
    require(report["status"] == "PASS" and report["assertionsPassed"] is True
            and report["pocketIc"]["sha256"] == HOST and report["installedWasmSha256"] == IMAGES[image_name][1],
            name)
    prefix = "RANGESWAP_BENCHMARK " if seeded else "PAIRED_COMPARISON "
    rows = [s.removeprefix(prefix) for s in log.splitlines() if s.startswith(prefix)]
    require(len(rows) == 1, name)
    return json.loads(rows[0]), dict(name=name, status=report["status"], reportSha256=pin, logSha256=LOGS[name])


def distribution(data, n, label):
    require(data["n"] == n, label)
    if n:
        require(0 < data["p50"] <= data["p95"] and math.isfinite(data["p95"]), label)
    else:
        require(data == {"n": 0}, label)


def rate(n, ms, measured, label):
    # Both the duration and rate were independently rounded to three decimals.
    require(ms > 0 and measured >= 0 and
            1000*n/(ms + .0005) - .0005 <= measured <= 1000*n/(ms - .0005) + .0005, label)


def workload(r):
    name = r["name"]
    width, history, waves, amount, delay = CASES[name]
    n = width * waves
    fills = 0 if name == "fullOnly" else n
    recovery = n if name == "recovery" else 0
    partial = name == "partial"
    require((r["width"], r["history"], r["waves"], int(r["amount"]), r["delay"]) == CASES[name]
            and r.get("loseOutputReply", False) is bool(recovery), name)
    require(r["submitted"] == r["settled"] == n and r["fills"] == fills and r["refunded"] == n - fills
            and r["timeouts"] == r["admissionRefusals"] == r["startBacklog"] == r["endBacklog"] == 0
            and 0 <= r["peakObservedPending"] <= width and n <= r["statusQueries"] <= n*160, name)
    before, after = r["before"], r["after"]
    require(int(before["fills"]) == history and int(after["fills"]) == history + fills, name)
    # Setup plus six records per ordinary request, nine when two payouts are due.
    records = 9 if partial else 6
    require(int(before["records"]) == 1 + history*records and
            int(after["records"]) - int(before["records"]) == n*records, name)
    ticks = r["partialTicks"]
    require(ticks == ([-887272, 887271]*(n//2) + [-887272] if partial else [])
            and before["tick"] == after["tick"] == (-887272 if partial else -1), name)
    crossings = sum((lo < t) != (hi < t) for lo, hi in zip(ticks, ticks[1:]) for t in (-60, 60))
    require(r["initializedTickCrossings"] == crossings, name)
    cycles = {}
    for peer in ("pool", "token0", "token1"):
        a, b = before[peer], after[peer]
        expected = IMAGES[FIXTURE][1] if peer == "pool" else LEDGER_HASH
        require(a["wasm"] == b["wasm"] == expected, peer)
        cycles[peer] = int(a["cycles"]) - int(b["cycles"])
        require(cycles[peer] > 0 and r["costs"][peer] == {
            "cyclesDebited": str(cycles[peer]),
            "heapGrowthBytes": str(int(b["heapBytes"]) - int(a["heapBytes"])),
            "stableGrowthBytes": str(int(b["stableBytes"]) - int(a["stableBytes"])),
        }, name + " " + peer)
    distribution(r["submitBytes"], n, name)
    distribution(r["waveDrainMs"], waves, name)
    latency = r["latencyMs"]
    for field in ("quoteMs", "approvalMs", "admissionMs", "fundingReceiptMs", "commitMs",
                  "settlementMs", "recoveryMs"):
        distribution(latency[field], recovery if field == "recoveryMs" else n, name + " " + field)
    for rank in ("p50", "p95"):
        require(latency["admissionMs"][rank] <= latency["fundingReceiptMs"][rank]
                <= latency["commitMs"][rank] <= latency["settlementMs"][rank], name)
    require(r["wallMs"] >= r["submitToSettlementMs"], name)
    rate(n, r["submitToSettlementMs"], r["settledOperationsPerSecond"], name)
    rate(fills, r["submitToSettlementMs"], r["filledSwapsPerSecond"], name)
    rate(n, r["wallMs"], r["offeredPerWallSecond"], name)
    fields = ("width", "history", "waves", "amount", "delay", "submitted", "settled", "fills", "refunded",
              "statusQueries", "initializedTickCrossings", "peakObservedPending", "latencyMs", "waveDrainMs",
              "submitToSettlementMs", "wallMs", "settledOperationsPerSecond", "filledSwapsPerSecond",
              "offeredPerWallSecond")
    return {**{k: r[k] for k in fields}, "recoveries": recovery,
            "cyclesDebited": cycles, "poolCyclesPerSettlementMean": cycles["pool"]/n}


def benchmark():
    data, pins = read_run("e11-benchmark", FIXTURE)
    descriptor = json.loads((OUT / FIXTURE / "rangeswap.wire.json").read_bytes())
    # Match JSON.stringify on the parsed descriptor, independently of JSON file formatting.
    compact = json.dumps(descriptor, ensure_ascii=False, separators=(",", ":")).encode()
    require(data["mode"] == "ordinary" and data["pocketIcSha256"] == HOST
            and data["pocketIcVersion"] == "16.1.0" and data["poolWasmSha256"] == IMAGES[FIXTURE][1]
            and data["wireDescriptorSha256"] == hashlib.sha256(compact).hexdigest(), "benchmark identity")
    rows = data["runs"]
    require([r["name"] for r in rows] == list(CASES), "eight distinct cases in order")
    runs = {r["name"]: workload(r) for r in rows}
    totals = {key: sum(r[key] for r in rows) for key in ("submitted", "settled", "fills", "refunded",
              "statusQueries", "initializedTickCrossings", "timeouts", "admissionRefusals", "endBacklog")}
    totals["recoveries"] = sum(r["recoveries"] for r in runs.values())
    require(totals == dict(submitted=232, settled=232, fills=212, refunded=20, statusQueries=696,
                           initializedTickCrossings=40, timeouts=0, admissionRefusals=0, endBacklog=0,
                           recoveries=32), "benchmark totals")
    totals["cyclesDebited"] = {p: sum(r["cyclesDebited"][p] for r in runs.values())
                               for p in ("pool", "token0", "token1")}
    return dict(image=FIXTURE, pins=pins, scenarioSha256=sha(ROOT / "test/benchmark.mjs"),
                wireDescriptorSha256=data["wireDescriptorSha256"], machine=data["machine"], seed=data["seed"],
                method=data["measurement"], totals=totals, workloads=runs)


def comparison():
    runs, pins = [], []
    for version in (10, 11):
        image_name = f"candidate{version}"
        for i in range(1, 4):
            run, record = read_run(f"pair-current{version}-{i}", image_name)
            require(run["originalHash"] == ORIGINAL and run["appHash"] == IMAGES[image_name][1], record["name"])
            for index, row in enumerate(run["result"]):
                require(row["gross"] == ("3122" if index < 2 else "3119") and
                        0 < row["p50"] <= row["p95"] and row["quoteP50"] > 0, record["name"])
            require(all(int(m["cycles"]) > 0 for m in run["mint"]), "mint")
            runs.append(dict(name=record["name"], pocketIc=HOST, report=record["reportSha256"], **run))
            pins.append(record)
    helper = ROOT / "tools/summarize_comparison.py"
    require(sha(helper) == HELPER, helper)
    summarize = runpy.run_path(str(helper))["summarize"]
    fresh = summarize(("current10", "candidate10"), ("current11", "candidate11"))
    require(fresh["samples"] == runs and fresh["ledger"] == LEDGER_HASH, "paired input rows")
    saved = pinned(ROOT / "evidence/paired-build11.json", PAIRED)
    require(encode(fresh).encode() == saved, "paired samples and medians")
    summaries = {key: value for key, value in fresh.items() if key != "samples"}
    return dict(evidenceSha256=PAIRED, helperSha256=HELPER, originalWasmSha256=ORIGINAL,
                beforeImage="candidate10", candidateImage="candidate11", pairedRuns=pins, **summaries)


def collect():
    sources, images = {}, {}
    for name in IMAGES:
        sources[name], images[name] = image(name)
    shared = program(sources["candidate11"])
    require(shared == program(sources[FIXTURE]), "C11 versus fixture source set")
    frozen = OUT / "src-candidate11"
    require(all(sha(frozen / path) == digest for path, digest in shared.items()), "frozen C11 sources")
    require({p.relative_to(frozen).as_posix() for p in (frozen / "src").rglob("*.rs")} ==
            {p for p in shared if p.startswith("src/") and p.endswith(".rs")}, "C11 source closure")
    common = dict(inputs=len(shared), rustFiles=sum(k.endswith(".rs") and k.startswith("src/") for k in shared),
                  sha256=hashlib.sha256(encode(dict(sorted(shared.items()))).encode()).hexdigest())
    return dict(scope="Recorded local PocketIC measurements only. No production capacity or daily burn measurement.",
                caveats=[
                    "The eight seeded workloads used local-fixtures. The paired scenarios installed candidate11 directly.",
                    "Latency ranks come from the pinned logs. Individual latency events were not retained.",
                    "Paired medians are recomputed from all six run summaries. Idle figures are simulator estimates.",
                    "Full refunds count as settlements. A partial fill can also return residual input.",
                ],
                pocketIcSha256=HOST, fixtureLedgerSha256=LEDGER_HASH, images=images,
                sharedProgramAndDesign=common, fixturePlan=check_plan(sources[FIXTURE]),
                fixtureBenchmark=benchmark(), pairedComparison=comparison())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Compare with the published evidence byte for byte")
    parser.add_argument("--pocket-ic", type=Path)
    parser.add_argument("--upstream-wasm", type=Path)
    args = parser.parse_args()
    for path, pin in [(args.pocket_ic, HOST), (args.upstream_wasm, ORIGINAL)]:
        if path is not None:
            require(sha(path) == pin, path)
    result = encode(collect())
    if args.check:
        expected = ROOT / "evidence/workload11.json"
        require(expected.read_bytes() == result.encode(), expected)
        print("PASS  workload11  " + sha(expected))
    else:
        print(result, end="")


if __name__ == "__main__":
    main()

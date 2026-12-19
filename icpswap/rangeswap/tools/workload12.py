"""Check C12 paired and seeded PocketIC runs with the prior per-case checks."""
from hashlib import sha256
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "target"
WASM = "157eb4ede971736189a5d4d4381333b22f067b2149a6d9fd97ca3208e96425ce"
PLAN = "08fec4ae35e86445e7f350f489f693ab89b07042c25407b0090cc6d8cdb31222"
PAIRED = "7111dd1454ae480b5f3618a8a298aea293e985d03ee6f619ffd37d55412b81ae"
FIXTURE = "f49e27ca45a58ff5c96a8617cb06a3bd4c6b83f767ad83581f7f323f2ad3ab84"
LOG = "f19cd50f1a4dfe412d5afa1f63a9bfd332ea439aaa532dc5f0a1436ff9a86e2e"
RECEIPT = "6c952235b61a48aeb400fcbe23a13d2c67d8a74c85dda51bd222513dd2f665e2"


def prior():
    path = ROOT / "tools/workload11.py"
    if sha256(path.read_bytes()).hexdigest() != "a481bc4e62ba8f316c8b22448c23e81c011ec8b2f3d4febb8b5f1c2c67922737":
        raise ValueError("unapproved measurements helper")
    return runpy.run_path(str(path))


def collect():
    ref = prior()
    require, pinned = ref["require"], ref["pinned"]
    pinned(ROOT / ref["LEDGER"], ref["LEDGER_HASH"])
    helper = ROOT / "tools/summarize_comparison.py"
    pinned(helper, ref["HELPER"])
    pairs = runpy.run_path(str(helper))["summarize"](("current11", "candidate11"), ("current12", "candidate12"))
    require(pairs == json.loads(pinned(ROOT / "evidence/paired-build12.json", PAIRED)), "pair comparison")
    for sample in pairs["samples"]:
        require(sample["pocketIc"] == ref["HOST"] and sample["originalHash"] == ref["ORIGINAL"], "paired peers")
        require([v["gross"] for v in sample["result"]] == ["3122", "3122", "3119", "3119"], "matched outputs")
    plan = OUT / "plan12-integrated"
    proof = json.loads(pinned(plan / "report.json", PLAN))
    build, = [c for c in proof["checks"] if c["kind"] == "build"]
    require(proof["status"] == "checks-passed" and not proof["skipped"] and
            build["sha256"] == FIXTURE and build["status"] == "verified", "fixture proof")
    manifest = json.loads(pinned(plan / "build/rangeswap.manifest.json", FIXTURE))
    pinned(plan / "build/rangeswap.wasm", WASM)
    require(manifest["wasmSha256"] == WASM and manifest["canonicalBuild"]["features"] == ["local-fixtures"],
            "seeded image")
    report = json.loads(pinned(OUT / "e12-benchmark.json", RECEIPT))
    require(report["artifact"]["sha256"] == FIXTURE and report["installedWasmSha256"] == WASM and
            report["status"] == "PASS" and report["assertionsPassed"] is True and
            report["pocketIc"]["sha256"] == ref["HOST"], "installed workload")
    ref["matches"](ROOT / "test/benchmark.mjs", report["scenario"])
    log = pinned(OUT / "e12-benchmark.log", LOG).decode()
    key = "RANGESWAP_BENCHMARK "
    data, = [json.loads(row[len(key):]) for row in log.splitlines() if row.startswith(key)]
    wire = json.loads((plan / "build/rangeswap.wire.json").read_bytes())
    compact = json.dumps(wire, ensure_ascii=False, separators=(",", ":")).encode()
    require(data["mode"] == "ordinary" and data["pocketIcSha256"] == ref["HOST"]
            and data["pocketIcVersion"] == "16.1.0" and data["poolWasmSha256"] == WASM
            and data["wireDescriptorSha256"] == sha256(compact).hexdigest(), "fixture identity")
    rows = data["runs"]
    require([r["name"] for r in rows] == list(ref["CASES"]), "ordered workloads")
    # The per-case validator checks both pool observations against its
    # fixture pin. Supply this verified image to our isolated helper instance.
    ref["IMAGES"][ref["FIXTURE"]] = (FIXTURE, WASM)
    runs = {r["name"]: ref["workload"](r) for r in rows}
    totals = {k: sum(r[k] for r in rows) for k in ("submitted", "settled", "fills", "refunded", "statusQueries",
              "initializedTickCrossings", "timeouts", "admissionRefusals", "endBacklog")}
    totals["recoveries"] = sum(r["recoveries"] for r in runs.values())
    require(totals == dict(submitted=232, settled=232, fills=212, refunded=20, statusQueries=696,
                           initializedTickCrossings=40, timeouts=0, admissionRefusals=0, endBacklog=0,
                           recoveries=32), "benchmark totals")
    return dict(scope="Local PocketIC only. The eight workloads use a seeded image. The paired runs use unseeded pools.",
                host=ref["HOST"], proof=PLAN, fixture=WASM, manifest=FIXTURE, report=RECEIPT, log=LOG,
                method=data["measurement"], pairedReport=PAIRED,
                comparison={k: pairs[k] for k in ("upstream", "before", "candidate")}, totals=totals, runs=runs)


if __name__ == "__main__":
    print(json.dumps(collect(), indent=2, allow_nan=False))

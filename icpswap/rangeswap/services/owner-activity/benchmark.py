"""Validate the separate local fixture under the eight earlier workload definitions."""
from hashlib import sha256
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[1]
OUT = ROOT/"target"
support=runpy.run_path(str(ROOT/"supplements.py"))
pin,read,require,digest=(support[key] for key in ("pin","read","require","digest"))


def collect():
    support["audit"]()
    folder=support["AUDIT"]/"target/checks/build"
    manifest=folder/"rangeswap.manifest.json"
    wasm=support["FIXTURE_WASM"]
    helper=APP/"tools/workload11.py"
    require(digest(helper)=="a481bc4e62ba8f316c8b22448c23e81c011ec8b2f3d4febb8b5f1c2c67922737","workload helper")
    check=runpy.run_path(str(helper))
    check["IMAGES"][check["FIXTURE"]]=(digest(manifest),wasm)
    script=APP/"test/benchmark.mjs"
    require(digest(script)=="662f342ca8f327d289598c8b1a29455ff6d628abc0271cddc47f7ada8f09e68f","benchmark")
    report=read(OUT/"benchmark.json")
    require(report["status"]=="PASS" and report["assertionsPassed"] is True
            and report["artifact"]==pin(manifest) and report["installedWasmSha256"]==wasm
            and report["pocketIc"]["sha256"]==check["HOST"] and report["scenario"]==pin(script),"installation")
    tag="RANGESWAP_BENCHMARK "
    data,=[json.loads(line[len(tag):]) for line in (OUT/"benchmark.log").read_text().splitlines()
           if line.startswith(tag)]
    schema=json.dumps(read(folder/"rangeswap.wire.json"),ensure_ascii=False,separators=(",",":")).encode()
    require(data["mode"]=="ordinary" and data["pocketIcSha256"]==check["HOST"]
            and data["pocketIcVersion"]=="16.1.0" and data["poolWasmSha256"]==wasm
            and data["wireDescriptorSha256"]==sha256(schema).hexdigest(),"fixture identity")
    rows=data["runs"]
    require([r["name"] for r in rows]==list(check["CASES"]),"case sequence")
    runs={r["name"]:check["workload"](r) for r in rows}
    totals={key:sum(r[key] for r in rows) for key in ("submitted","settled","fills","refunded",
            "initializedTickCrossings","timeouts","admissionRefusals","endBacklog")}
    totals["recoveries"]=sum(r["recoveries"] for r in runs.values())
    require(totals==dict(submitted=232,settled=232,fills=212,refunded=20,initializedTickCrossings=40,
                         timeouts=0,admissionRefusals=0,endBacklog=0,recoveries=32),"totals")
    prior=APP/"evidence/workload13.json"
    require(digest(prior)=="5adc2a587cf13730d2f02ad8d63abbcad0f00e8fa0bd297fa83e3d5d81f6d07c","baseline")
    def means(items):
        return {key:v["poolCyclesPerSettlementMean"] for key,v in items.items()}
    require(means(runs)==means(read(prior)["runs"]),"paired seeded cycle comparison")
    return dict(scope="Seeded local test image, forwarding disabled. Timing reflects concurrent host load.",
                fixture=wasm,log=digest(OUT/"benchmark.log"),report=digest(OUT/"benchmark.json"),
                method=data["measurement"],totals=totals,runs=runs)


if __name__=="__main__":
    print(json.dumps(collect(),indent=2))

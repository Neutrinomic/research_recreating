"""Read-only local proof, archived source and exact installation checks for J19."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from verify_archive import verify, digest, read, require, APP, OLD, NEW

ORIGINAL = ROOT.parent / "journeys13/fees"
EVIDENCE = ROOT / "evidence.json"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
PEERS = dict(pool=digest(APP/"target/candidate13/rangeswap.wasm"),
             registry=digest(APP/"target/reg13-strict/final/build/registry.wasm"),
             ledger=digest(APP/"target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"),
             localFixtures=False)
BEFORE = dict(retained=18, offered=19, bytes=1921, code=4, paused=True)
AFTER = dict(recovered=19, full=32, bytes=3234, overflow=7, restored=32)
FRESH = dict(syncedThrough=32, bytes=3234, extra=33, code=7, restored=32, earned="99")
FLOW = dict(treasuryGross="3", treasuryNet="1", protocolGross="1199", protocolNet="1197",
            input="1198", deposit="1192", staged="2", minimum="1123", output="1183",
            governanceNet="1177", refunded="3", backedWallets="21")


def pin(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def marker(lines, tag, expected):
    found = [json.loads(s[len(tag)+1:]) for s in lines if s.startswith(tag+" ")]
    require(found == [expected], tag)


def check_run(data, scenario, name, baseline=None):
    require(data["pocketIc"]["sha256"] == HOST and data["status"] == "PASS"
            and data["scenario"] == pin(scenario), name)
    candidate = OLD if name == "baseline" else NEW
    if baseline:
        stage, = data["stages"]
        require(data["baseline"] == pin(baseline / "fees.manifest.json")
                and stage["candidate"] == pin(candidate / "fees.manifest.json")
                and stage["verified"] is True, name)
        pre = stage["preflight"]
        require(pre["status"] == "compiler-policy-match", name)
        for key, path in (("baseline",baseline),("candidate",candidate)):
            require(pre[key]["wasm_sha256"] == digest(path/"fees.wasm"), name)
        if baseline == OLD:
            require(pre == read(NEW.parent/"preflight.log"), name)
        if name == "upgrade_capacity":
            require(stage["check"].startswith("KEEP preserved 18 routes"), name)
        else:
            require(stage["check"].startswith("Recovered one committed transfer after KEEP."), name)
    else:
        require(data["assertionsPassed"] is True and data["artifact"] == pin(candidate/"fees.manifest.json")
                and data["installedWasmSha256"] == digest(candidate/"fees.wasm"), name)


def capture(path, name, spec=None):
    lines = path.with_suffix(".log").read_text().splitlines()
    if name != "operator_reads":
        marker(lines, "FEE_RECEIVER_PEERS", PEERS)
    baseline = None
    if name == "baseline":
        scenario = ORIGINAL / "capacity.mjs"
        require(digest(scenario) == "c5b5cae34e9eaf9d4203c9faa7ce5a7e984e129b7b241db87e7a519d76e0105f", scenario)
        snapshots = [s.split() for s in lines if s.startswith("snapshot ")]
        for n, row in zip([*range(1,34),18], snapshots, strict=True):
            require(row == ["snapshot",str(n),str(n<=18).lower(),str(min(n,18)),
                            "0" if n<=18 else "4",str(2+101*min(n,32))], n)
        marker(lines, "J19_CAPACITY", dict(attempted=33,threshold=18,restored=18,earned="99"))
    else:
        cmd = spec["command"]
        scenario = ROOT / cmd[cmd.index("--scenario")+1]
        if "--baseline" in cmd:
            baseline = NEW if name == "retained" else OLD
    check_run(read(path), scenario, name, baseline)
    if name == "upgrade_capacity":
        marker(lines, "J19_KEEP_BASELINE", BEFORE)
        marker(lines, "J19_KEEP_CANDIDATE", AFTER)
    if name == "capacity":
        marker(lines, "J19_CAPACITY", FRESH)
    if name == "settlement":
        marker(lines, "J19_SETTLEMENT", FLOW)
    if name == "trace":
        marker(lines, "J19_METHODS", sorted(m["name"] for m in read(NEW/"fees.wire.json")["methods"]))
    if name in ("market","protocol"):
        require("Protocol principal, LP fee split and timed withdrawal verified 11n 9n" in lines, name)
    if name == "market":
        catalog = digest(APP / "target/index/catalog-growth-v1/build/catalog.wasm")
        require("Verified catalog image "+catalog in lines, name)
    return sha256(path.read_bytes()+path.with_suffix(".log").read_bytes()).hexdigest()


def proof(plan, folder, design):
    result = read(folder/"report.json")
    status = "design-checked" if design else "checks-passed"
    require(result["status"] == status and result["cliSha256"] == CLI
            and result["implementation"] == "unresolved" and result["designOnly"] is design, folder)
    inputs = []
    for name in plan["inputs"]:
        source = ROOT / name
        inputs.extend([p for p in source.rglob("*") if p.is_file()] if source.is_dir() else [source])
    require(result["inputs"] == {str(p.relative_to(ROOT)):digest(p) for p in inputs}, "source digests")
    commands = plan["check"]
    expected = [s for s in commands if not design or s["kind"] != "custom"]
    require(result["skipped"] == [s["name"] for s in commands if s not in expected], "omissions")
    states, witnesses, faults = {}, 0, []
    for spec, event in zip(expected,result["checks"],strict=True):
        name = spec["name"]
        require(all(spec[k] == event[k] for k in ("name","kind","claims")), name)
        if spec["kind"] == "custom":
            require(event["status"] == "app-command-passed" and event["exitCode"] == 0, name)
            continue
        path = folder / name / "summary.json"
        summary = read(path)
        cmd = spec["command"]
        model = ROOT / cmd[cmd.index("--model")+1]
        cfg = ROOT / cmd[cmd.index("--config")+1] if "--config" in cmd else model.with_suffix(".cfg")
        claim, = spec["claims"]
        require(event["sha256"] == digest(path) and summary["jarSha256"] == TLC
                and summary["sourceSha256"][model.name] == digest(model)
                and summary["configSha256"] == digest(cfg) and summary["target"] == "ic"
                and summary["standards"] == ["icrc"] and claim in summary["invariants"], name)
        if spec["kind"] == "control":
            require(event["status"] == "fault-detected" and summary["status"] == "refuted"
                    and summary["counterexample"]["invariant"] == spec["violation"] == claim, name)
            faults.append(name)
        else:
            safety, *cases = summary["results"]
            require(safety["case"] == "Safety" and safety["queuedAtExit"] == 0 and
                    event["status"] == summary["status"] == safety["outcome"] == "bounded" and
                    event["distinctStates"] == safety["distinctStates"], name)
            wanted = [cmd[i+1] for i,v in enumerate(cmd) if v == "--witness"]
            require(wanted == event["witnesses"] == [c["case"] for c in cases] and
                    all(c["outcome"] == "witness" and c["expectedViolation"]==c["case"] for c in cases), name)
            states[claim] = safety["distinctStates"]
            witnesses += len(cases)
    require(states["CompletePage"] == 315 and states["SafeRoutes"] == 64 and
            len(states) == 6 and witnesses == 27 and len(faults) == 7, folder)
    return dict(states=states, witnesses=witnesses, controls=faults)


def summarize(full):
    archives = verify()
    verified = read(NEW.parent/"verified.log")
    require(verified["wasm_sha256"] == archives["candidate"]["wasm"]
            and verified["compiler"]["identity"] == archives["compiler"], "exact verification")
    plan = tomllib.loads((ROOT/"proof/verification.toml").read_text())
    dependencies = []
    for line in (ROOT/"proof/dependencies.sha256").read_text().splitlines():
        h, name = line.split("  ")
        require(digest(ROOT/name) == h, name)
        dependencies.append(name+": OK")
    require((full/"dependencies.log").read_text().splitlines() == dependencies, "peer pins")
    design = ROOT/"target/final-design"
    claims = proof(plan, design, True)
    require(proof(plan, full, False) == claims, "design mismatch")
    require(read(full/"preflight.log") == read(NEW.parent/"preflight.log"), "preflight")
    log = (full/"native.log").read_text()
    require("23 passed; 0 failed; 0 ignored" in log and
            "all_registry_pages_fit_without_changing_other_peers ... ok" in log, "native tests")
    cases = {s["name"]:s for s in plan["check"] if "--scenario" in s["command"]}
    require(len(cases) == 13, "installed case count")
    receipts = {name:capture(full/(name+".json"),name,s) for name,s in cases.items()}
    receipts["baseline"] = capture(ORIGINAL/"target/capacity3.json", "baseline")
    receipts["secondKeep"] = capture(ROOT/"target/early-keep.json", "upgrade_capacity",cases["upgrade_capacity"])
    return dict(scope="Local PocketIC and finite models. Implementation correspondence unresolved.",
                images=archives, peers=PEERS, reports=dict(design=digest(design/"report.json"),
                checked=digest(full/"report.json")), checks=len(plan["check"]), models=claims,
                nativeTests=23, nativePages=3960, installed=13, fresh=FRESH, beforeKeep=BEFORE,
                afterKeep=AFTER, receiptAndLogSha256=receipts)


def check():
    result = summarize(ROOT/"target/checked")
    require(read(EVIDENCE) == result, "retained evidence")
    return result


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group()
    option.add_argument("--record", action="store_true", help="retain the exact checked run")
    option.add_argument("--run", type=Path, help="verify an independent repeat")
    args = parser.parse_args()
    if args.record:
        EVIDENCE.write_text(json.dumps(summarize(ROOT/"target/checked"),indent=2)+"\n")
    data = summarize(args.run) if args.run else check()
    print(f"J19 verified {data['checks']} local checks, 13 installed scenarios and two boundary controls.")

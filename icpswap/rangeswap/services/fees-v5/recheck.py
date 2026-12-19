"""Read-only local proof, archived source and exact installation checks for J19."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from verify_archive import verify, digest, read, require, APP, OLD, NEW, OLDER
import revenue

EVIDENCE = ROOT / "evidence.json"
HOST = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
PEERS = dict(pool=digest(APP/"target/candidate13/rangeswap.wasm"),
             registry=digest(APP/"target/reg13-strict/final/build/registry.wasm"),
             ledger=digest(APP/"target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"),
             localFixtures=False)
BEFORE = dict(saved=32, refused=33, code=7, stagedCredit=98, paused=True)
AFTER = dict(routes=128, tokens=128, claims=256, conversions=126, commands=385, retired=[0,127], wallet=192)
EXIT = dict(route=127,listed=126,used=128,paid=96,wallet=192,commands=385)
RETRY = dict(paid=33,used=33,listed=32,earned="99")
RING = dict(ledgerTransfers=615,gross="8592",governance="5783",other="964")
FRESH = dict(syncedThrough=33, bytes=3234, retained=33, listed=32, earned="99")
FLOW = dict(treasuryGross="3", treasuryNet="1", protocolGross="1199", protocolNet="1197",
            input="1198", deposit="1192", staged="2", minimum="1123", output="1183",
            governanceNet="1177", refunded="3", backedWallets="21")


def pin(path):
    return dict(path=str(path), sha256=digest(path), bytes=path.stat().st_size)


def marker(lines, tag, expected):
    found = [json.loads(s[len(tag)+1:]) for s in lines if s.startswith(tag+" ")]
    require(json.dumps(found, sort_keys=True) == json.dumps([expected], sort_keys=True), tag)


def entries(lines, tag):
    return [json.loads(s[len(tag)+1:]) for s in lines if s.startswith(tag+" ")]


def check_run(data, scenario, name, baseline=None):
    require(data["pocketIc"]["sha256"] == HOST and data["status"] == "PASS"
            and data["scenario"] == pin(scenario), name)
    candidate = OLDER if name == "upgrade_reject" else OLD if name == "costBaseline" else NEW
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
        if name == "upgrade_reject":
            require(stage["stableUnchanged"] is True and "root catalog rejected" in stage["rejection"]
                    and "Certified: true" in stage["rejection"], name)
        else:
            require(not stage.get("rejection"), name)
        expected = {"wakeKeep":"The restored timer booked the pre-upgrade withdrawal once.",
                    "wakeAgain":"The daily deadline survived a second KEEP",
                    "wakeManual":"Unresolved manual payment slept across KEEP.",
                    "upgrade_large":"V3 KEEP recovered the 33rd identity.",
                    "upgrade_ring":"KEEP preserved IDs 13–140.",
                    "upgrade_reject":"Rejected V3 preserved 128 routes,"}
        require(stage["check"].startswith(expected.get(name, "Recovered one committed transfer after KEEP.")), name)
    else:
        require(data["assertionsPassed"] is True and data["artifact"] == pin(candidate/"fees.manifest.json")
                and data["installedWasmSha256"] == digest(candidate/"fees.wasm"), name)


def large(lines):
    first, = entries(lines,"J19_V3")
    require(first == dict(BEFORE,receiverCycles=first["receiverCycles"]), "before KEEP")
    keep, = entries(lines,"J19_KEEP")
    require(keep["baseline"] == digest(OLDER/"fees.wasm") and keep["candidate"] == digest(NEW/"fees.wasm")
            and keep["originalMethods"] == 27 and keep["methods"] == 28 and keep["before"] == first["receiverCycles"]
            and int(keep["before"])-int(keep["after"]) == int(keep["receiverDelta"]) > 0, "KEEP images")
    pages = entries(lines, "J19_SYNC")
    for i, (live,row) in enumerate(zip((32,33,64,65,96,97,127,128,126),pages,strict=True)):
        used = live if i < 8 else 128
        require(row["limit"] == (32 if i==0 else 128) and row["used"] == used and row["listed"] == live
                and row["pages"] == [32]*(live//32)+[live%32] and row["tokens"] == min(live+1,128)
                and int(row["receiverBefore"])-int(row["receiverAfter"]) == int(row["receiverDelta"]) > 0, "paid pages")
    require(entries(lines,"J19_CURSOR") == [dict(examined=n,legacy=255) for n in (255,256)], "last cursor")
    work, = entries(lines,"J19_WORK")
    require([work[k] for k in ("claims","emptyClaims","paid","emptyConversions")] == [256,255,96,126], "claims")
    for kind in ("claim","conversion"):
        before,after,delta = [int(work[kind+"Receiver"+k]) for k in ("Before","After","Delta")]
        require(before-after == delta > 0, "local cycles")
    marker(lines,"J19_EXIT",EXIT)
    final, = entries(lines,"J19_LARGE")
    require(final == dict(AFTER,receiverCycles=final["receiverCycles"]) and int(final["receiverCycles"])>0, "full cycle")
    return dict(pages=pages, keep=keep, work=work, exit=EXIT, result=final)


def cost(lines, current):
    row, = entries(lines, "WAKE_COST")
    samples = entries(lines, "WAKE_ROW")
    require(row["hash"] == digest((NEW if current else OLD)/"fees.wasm") and
            row["rounds"] == 24 and json.dumps(row["samples"],sort_keys=True) ==
            json.dumps(samples,sort_keys=True), "cost experiment")
    result = {}
    check = None
    for sample, (mode, minutes) in zip(samples,
            [(mode,t) for mode in ("disabled","automatic") for t in (1,360)],strict=True):
        name = f"{mode}-{minutes}"
        require(type(sample["minutes"]) is int and 0 < sample["after"] <= sample["before"] < 2**53, name+" balance")
        require(sample["mode"] == mode and sample["minutes"] == minutes, name)
        for k in ("before","after","loss","idleLoss","excess","quietPending","pausePending","drainedPending"):
            require(type(sample[k]) is int and sample[k] >= 0, name+" "+k)
        excess = sample["excess"]
        require(sample["before"] - sample["after"] == sample["loss"] == sample["idleLoss"]+excess
                and sample["quietPending"] == sample["drainedPending"] == 0, name+" control")
        if mode == "automatic" and minutes == 1:
            check = int(sample["checkAfter"])
            require(sample["checkBefore"] == "0" and check > 0 and excess > 0, "first eligible")
        else:
            require(sample["checkBefore"] == sample["checkAfter"] == str(check or 0), "idle eligibility")
            require(excess == 0 if current else excess > 0, name+" overhead")
        result[name] = dict(loss=sample["loss"], paused=sample["idleLoss"], excess=excess)
    require(not current or not any("too many concurrent timer calls" in s for s in lines), "timer limit")
    return result

def capture(path, name, spec):
    lines = path.with_suffix(".log").read_text().splitlines()
    if name not in ("operator_reads","upgrade_reject","wakeAgain","costCurrent","costBaseline"):
        marker(lines, "FEE_RECEIVER_PEERS", PEERS)
    cmd = spec["command"]
    scenario = ROOT / cmd[cmd.index("--scenario")+1]
    baseline = None
    if "--baseline" in cmd:
        baseline = (ROOT / cmd[cmd.index("--baseline")+1]).resolve().parent
    check_run(read(path), scenario, name, baseline)
    if name == "wakeKeep":
        marker(lines, "J19_WAKE_KEEP", dict(poolRequest="1",gross="11",net="9",payoutBlock="10",completed=2))
    if name == "wakeCancelDelay":
        marker(lines, "J19_CANCEL", dict(delaySeconds=172800,checks=2,claims=2))
    if name == "wakeManual":
        row, = entries(lines,"J19_MANUAL")
        require(row["block"] == "7" and row["net"] == 30 and
                0 <= 2*row["quiet"] < row["first"] and 0 <= 2*row["kept"] < row["first"], name)
    if name == "wakeAgain":
        row, = entries(lines,"J19_REBIND")
        require(row["completed"] == 0 and row["disabledDays"] == 2 and
                86_400_000_000_000 <= int(row["elapsedNs"]) < 86_401_000_000_000, name)
    if name == "wakeFresh":
        row, = entries(lines,"J19_WAKE")
        require(60_000_000_000 <= int(row.pop("firstDelayNs")) < 61_000_000_000 and
                86_400_000_000_000 <= int(row.pop("dailyDelayNs")) < 86_401_000_000_000 and
                row == dict(claims=4,swapDelaySeconds=127,missedSeconds=610,disabledDays=4,manualId=5), name)
    if name.startswith("cost"):
        cost(lines, name == "costCurrent")
    if name == "upgrade_large":
        large(lines)
    if name == "upgrade_ring":
        marker(lines, "J19_RING_BASELINE", dict(first=13,last=140,retained=128,pending=141,paid="16",block="132"))
        require(entries(lines,"J19_RING_KEEP") == [
            dict(first=a,last=b,retained=b-a+1,block="132",includes141=a<=141<=b)
            for a,b in [(13,141),(13,524),(14,525),(141,652),(142,653)]], "ring boundaries")
        marker(lines, "J19_RING_SETTLED", RING)
    if name == "upgrade_reject":
        require(lines.count("REJECT_FEES_LEDGER "+PEERS["ledger"]) == 1, name)
    if name == "scan_race":
        require(entries(lines, "J19_SCAN_CONFLICT") == [
            dict(update=m,before=str(a),after=str(b),retained=r,code=10,ready=False)
            for m,a,b,r in [("approve_hash",192,193,31),("retire",193,195,33)]], "scan revisions")
        marker(lines,"J19_SCAN_RETRY",RETRY)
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
        substitutions = {"{cli}":result["checks"][0]["command"][0], "{tlc}":result["checks"][0]["command"][10],
                         "{out}":str(folder/name),"{out}.json":str(folder/(name+".json"))}
        require(event["command"] == [substitutions.get(z,z) for z in spec["command"]], name+" command")
        if spec["kind"] == "custom":
            require(event["status"] == "app-command-passed" and event["exitCode"] == 0, name)
            continue
        require(event["exitCode"] == int(spec["kind"] == "control"), name+" exit")
        path = folder / name / "summary.json"
        require(event["report"] == str(path), name+" report")
        summary = read(path)
        cmd = spec["command"]
        model = ROOT / cmd[cmd.index("--model")+1]
        cfg = ROOT / cmd[cmd.index("--config")+1] if "--config" in cmd else model.with_suffix(".cfg")
        claim, = spec["claims"]
        require(event["sha256"] == digest(path) and summary["jarSha256"] == TLC
                and summary["sourceSha256"][model.name] == digest(model)
                and summary["configSha256"] == digest(cfg) and summary["target"] == "ic"
                and summary["standards"] == ([] if claim == "SafeWake" else ["icrc"]) and claim in summary["invariants"], name)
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
    require(states["CompletePage"] == 1572 and states["SafeRoutes"] == 64 and
            states["SafeWake"] == 10176 and len(states) == 10 and sum(states.values()) == 34247 and witnesses == 60 and len(faults) == 39, folder)
    return dict(states=states, witnesses=witnesses, controls=faults)


def paired(full):
    """Compare equivalent outcomes with the predecessor’s original run."""
    pins = read(OLD.parents[2]/"evidence.json")["receiptAndLogSha256"]
    matched = {}
    for name in ("installed", "protocol", "discovery", "market", "operations", "operator_reads",
                 "overflow", "settlement", "trace", "retained", "upgrade_payment"):
        prior = OLD.parents[1]/"checked"/(name+".json")
        current = full/(name+".json")
        require(sha256(prior.read_bytes()+prior.with_suffix(".log").read_bytes()).hexdigest()==pins[name],name)
        def output(path):
            rows = path.with_suffix(".log").read_text().splitlines()
            require(rows.pop().endswith("Report: "+str(path)),path)
            return rows
        old, new = output(prior), output(current)
        require(old==new and len(new)>0,name)
        if name in ("retained","upgrade_payment"):
            require(read(prior)["stages"][0]["check"]==read(current)["stages"][0]["check"], name)
        matched[name]=pins[name]
    return matched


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
    design = ROOT/"target/frozen" if full == ROOT/"target/checked" else full.parent/"design"
    claims = proof(plan, design, True)
    require(proof(plan, full, False) == claims, "design mismatch")
    require(read(full/"preflight.log") == read(NEW.parent/"preflight.log"), "preflight")
    log = (full/"native.log").read_text()
    require("37 passed; 0 failed; 0 ignored" in log and
            "all_registry_pages_fit_without_changing_other_peers ... ok" in log, "native tests")
    cases = {s["name"]:s for s in plan["check"] if "--scenario" in s["command"]}
    require(len(cases) == 23, "installed case count")
    receipts = {name:capture(full/(name+".json"),name,s) for name,s in cases.items()}
    require(len(plan["check"]) == 78, "total checks")
    z3 = (full/"wakeTimestamps.log").read_text().splitlines()
    require(z3[0] == "Z3 SHA-256 83c45d593a796f35d053a2e6830e8f56f6068e2b9311ca933d423a05eb372037"
            and z3[2::2] == ["unsat"]*8 + ["sat"]*3 and len(set(z3[1::2])) == 11, "Z3 transcript")
    costs = {name:cost((full/(name+".log")).read_text().splitlines(), name=="costCurrent")
             for name in ("costBaseline","costCurrent")}
    replay = revenue.verify(ROOT/"target/revenue-jat27jsg")
    measurements = large((full/"upgrade_large.log").read_text().splitlines())
    return dict(scope="Local PocketIC and finite models. Implementation correspondence unresolved.",
                images=archives, peers=PEERS, reports=dict(design=digest(design/"report.json"),
                checked=digest(full/"report.json")), checks=len(plan["check"]), models=claims,
                nativeTests=37, installed=23, receiverCosts=costs, revenueReplay=replay, fresh=FRESH, beforeKeep=BEFORE,
                priorRuns=paired(full), paidScan=measurements, retry=RETRY, ring=RING,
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
        data = summarize(ROOT/"target/checked")
        with EVIDENCE.open("x") as file:
            file.write(json.dumps(data,indent=2)+"\n")
    else:
        data = summarize(args.run.resolve()) if args.run else check()
    print(f"J19 verified {data['checks']} local checks, 23 installed scenarios, 37 native tests and both archived payment replays.")

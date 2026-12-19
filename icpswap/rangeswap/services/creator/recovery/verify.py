"""Verify the offline RSX plan, retained proof traces, local modules and economic outcomes."""
import argparse
import json
from pathlib import Path
import re
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
import run
import models
from models import audit, require
from run import sha

POOL = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
REGISTRY = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
PROFILE = ROOT.parents[1] / "registry14/profile"
RELEASE = dict(pool=POOL, registry=REGISTRY, ledgers=[
    "354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a",
    "e2d266d3834cecda2a8be8e87ecc435ebffe1a3ae490cd4a807889967e35927f",
])
ARCHIVES = ["f7f48f402a128cbd18dc7734c7f149f2814c8181766f39897a66d514d47ccf11",
            "cd78959e48c84925da9c1e207301d4fecce6aedd676801e1edbe763c50031f93"]


def accounting(log):
    lines = log.read_text().splitlines()
    require(len(lines) == 122,"accounting lines")
    cases = {"proof":set(), "witness":set(), "control":set()}
    for label, result in zip(lines[::2],lines[1::2],strict=True):
        kind, name = label.split()
        require(kind in cases and name not in cases[kind] and
                result == ("unsat" if kind == "proof" else "sat"), label)
        cases[kind].add(name)
    require(sha(log) == "5b7f1afd79419e96261e8af5fd4877f7668392642179b0afbb823a5e14191ef4",
            "reviewed integer proof transcript")
    return {k:len(v) for k,v in cases.items()}


def expected(name):
    kind, wallet = {"stage":(1,9957),"pull":(2,12943),"withdraw":(3,9960),"shared":(1,9947)}[name]
    manager = int(kind == 2)
    shared = name == "shared"
    fee = 2+manager
    gross = 12 if kind == 3 else 12+fee
    request = 4 if kind == 3 else 1
    row = dict(**RELEASE, route=name, manager=manager, archive=ARCHIVES[manager],kind=kind,
               cold=dict(tips=1,pages=2,archives=2),resumedReads=dict(tips=1,pages=0,archives=0),
               id=str(request),ticket=str(request+int(shared)),gross=str(gross),fee=str(fee),
               net=str(gross-fee),block="5",checkpoints=[4,10],approvals=1,updates=1,
               reply=None if kind == 2 else True,returned="12",repriced="17",
               creation="8" if shared else "7",earnings="17",wallet=str(wallet),
               vault="0" if shared else "17",height="16" if shared else "13" if kind == 3 else "14",
               requests=7)
    if shared:
        row.update(peerFree="12",peerNet="10",treasury="17",treasuryNet="15")
    return row


def distinct(pairs):
    require(len(pairs) == len(dict(pairs)), "duplicate outcome key")
    return dict(pairs)


def check_inputs(path):
    checked = set()
    for line in path.read_text().splitlines():
        pin, file = line.split("  ")
        require(file not in checked and sha(path.parent / file) == pin, file)
        checked.add(file)
    require(checked, "dependency list")
    return len(checked)


def installed(folder, name):
    report = json.loads((folder / (name+".json")).read_bytes())
    wasm = REGISTRY
    require(report["status"] == "PASS" and report["assertionsPassed"] is True and
            report["installedWasmSha256"] == wasm and report["ticks"]["submitted"] > 0 and
            report["pocketIc"]["sha256"] == run.POCKET, name+" local installation")
    for field, file in zip(["artifact","scenario"],run.CASES[name],strict=True):
        entry = report[field]
        path = ROOT / file
        require(entry["sha256"] == sha(path) and entry["bytes"] == path.stat().st_size and
                Path(entry["path"]).name == path.name, name+"/"+field)
    log = (folder / (name+".log")).read_text()
    marker = "CREATOR_RECEIPTS"
    lines = re.findall("^"+marker+r" (.*)$",log,re.M)
    require(len(lines) == 1 and log.count("Local fresh-install test passed.") == 1,name+" results")
    row = json.loads(lines[0],object_pairs_hook=distinct)
    require(json.dumps(row,sort_keys=True) == json.dumps(expected(name),sort_keys=True), name+" economics")
    return row


def verify(output):
    require(check_inputs(ROOT/"dependencies.sha256") == 46,"dependencies")
    check_inputs(PROFILE/"inputs.sha256")
    proof = output / "verification.toml"
    require(proof.read_text() == run.expanded(), "reviewed application plan")
    plan = tomllib.loads(proof.read_text())
    folder = output / "checks"
    report = json.loads((folder/"report.json").read_bytes())
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["cliSha256"] == audit.CLI
            and report["status"] == "checks-passed" and report["skipped"] == []
            and report["implementation"] == "unresolved" and report["designOnly"] is False
            and report["qualified"] is False and report["qualificationRequested"] is False, "RSX gates")
    inputs = models.files()
    inputs.update({f:sha(ROOT/f) for f in run.FILES})
    inputs["proof/verification.toml"] = sha(proof)
    require(inputs == report["inputs"], "application inputs")
    rows = report["checks"]
    require(len(rows) == 49, "check count")
    original = Path(rows[0]["report"]).parents[1]
    cli, tlc = rows[0]["command"][0], rows[0]["command"][10]
    summaries, traces, results = {}, {}, {}
    for spec, row in zip(plan["check"],rows,strict=True):
        name = spec["name"]
        require(all(row[k] == spec[k] for k in ("name","kind","claims")),name)
        cmd = row["command"]
        substitutions = {"{cli}":cli, "{tlc}":tlc, "{out}":str(original/name)}
        if name in run.CASES:
            substitutions["{pocketic}"] = cmd[cmd.index("--pocket-ic")+1]
            substitutions["{out}.json"] = str(original/(name+".json"))
        require(cmd == [substitutions.get(x,x) for x in spec["command"]],name+" command")
        if spec["kind"] != "custom":
            summaries[name] = audit.check_run(folder/name,spec,row,inputs,traces,models.EXPECTED)
        else:
            require(row["exitCode"] == 0 and row["status"] == "app-command-passed",name)
            if name in run.CASES:
                results[name] = installed(folder,name)
    models.assess(summaries,traces)
    require(set(results) == set(run.CASES),"installed scenarios")
    spec, = plan["claim"]
    claim, = report["claims"]
    require(all(claim[k] == v for k,v in spec.items()) and claim["qualified"] is False
            and claim["qualifiedEvidence"] == [] and claim["implementation"] == "unresolved"
            and claim["checks"] == [r["name"] for r in rows], "claim")
    results_log = [line.split("  ",1)[1]+": OK" for line in
                   (ROOT/"dependencies.sha256").read_text().splitlines()]
    require((folder/"dependencies.log").read_text().splitlines() == results_log and
            not (folder/"releases.log").read_bytes(), "dependency evidence")
    require((folder/"artifacts.log").read_text().strip() ==
            "All four services, five C14 upgrade images and five preflights matched the CLI receipts.",
            "artifact evidence")
    log = (folder/"native.log").read_text()
    for k,n in {"tests":81,"pass":81,"fail":0,"skipped":0,"cancelled":0,"todo":0}.items():
        require(re.findall(r"^ℹ "+k+r" (\d+)$",log,re.M) == [str(n)],k+" count")
    require(log.count("✔ ") == 81,"Node test rows")
    return dict(report=sha(folder/"report.json"),inputs=len(inputs),checks=len(rows),
                design=dict(states=1078,witnesses=38,controls=39,traces=len(traces)),
                accounting=accounting(folder/"accounting.log"),native=81,installed=results,qualified=False,implementation="unresolved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

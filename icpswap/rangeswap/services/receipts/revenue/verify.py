"""Verify the two independent revenue payments and archived evidence on local V5 and V4."""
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

REGISTRY = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
PROFILE = ROOT.parents[1] / "registry14/profile"
POOL = "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"
RECEIVER = "dff3acdd7bb2b20259a430113238dd7ecfe8b207dca6a8930fef99df672c2c89"
RELEASE = dict(pool=POOL, registry=REGISTRY, receiver=RECEIVER, ledgers=[
    "354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a",
    "e2d266d3834cecda2a8be8e87ecc435ebffe1a3ae490cd4a807889967e35927f",
])
ARCHIVE = "cd78959e48c84925da9c1e207301d4fecce6aedd676801e1edbe763c50031f93"


def accounting(log):
    lines = log.read_text().splitlines()
    require(len(lines) == 84,"accounting lines")
    cases = {"proof":set(), "witness":set(), "control":set()}
    for label, result in zip(lines[::2],lines[1::2],strict=True):
        kind, name = label.split()
        require(kind in cases and name not in cases[kind] and
                result == ("unsat" if kind == "proof" else "sat"), label)
        cases[kind].add(name)
    require(sha(log) == "269f3771905bd2412749c61b333783bce27bff9c7f668bd79267a117e405b486",
            "reviewed integer proof transcript")
    return {k:len(v) for k,v in cases.items()}


def expected(name):
    enrolled = name == "checkpoint"

    def payment(treasury):
        gross = 60 if treasury else 57
        block = 5 if treasury else 15
        pages, archives = ((2,1) if treasury else (2,2)) if enrolled else ((3,2) if treasury else (5,6))
        return dict(method="reconcile_surplus" if treasury else "confirm_transfer",
                    id="1", gross=str(gross), fee="3", net=str(gross-3), block=str(block),
                    reply=True if enrolled == treasury else None,
                    tips=[block-1 if enrolled else None,14 if treasury else 20],
                    cold=dict(tips=1,pages=pages,archives=archives),
                    resumed=dict(tips=1,pages=0,archives=0),approvals=1,updates=1)

    balances = dict(wallet="12860",vault="28",receiver="0",governance="54",height="21",
                    supply="12942",archive=ARCHIVE)
    return dict(**RELEASE, mode=name, manager=1, archive=ARCHIVE,
                treasury=payment(True),payment=payment(False),balances=balances,
                refunded="12",free="28",earned="60",paid="60")


def native(log):
    for k,n in {"tests":22,"pass":22,"fail":0,"skipped":0,"cancelled":0,"todo":0}.items():
        require(re.findall(r"^ℹ "+k+r" (\d+)$",log,re.M) == [str(n)],k+" count")
    names = re.findall(r"^✔ (.*) \([\d.]+ms\)$",log,re.M)
    require(log.count("✔ ") == len(names) == 22 and audit.fingerprint(sorted(names)) ==
            "bfc9cdce807abefb14244edc718bcf46dde09b2c17cad68a21fd6a2c409f3c29",
            "expected Node tests")
    return len(names)


def check_inputs(path):
    checked = set()
    for line in path.read_text().splitlines():
        pin, file = line.split("  ")
        require(file not in checked and sha(path.parent / file) == pin, file)
        checked.add(file)
    require(checked, "dependency list")
    return len(checked)


def installed(folder, name):
    report = json.loads((folder / (name+".json")).read_bytes(), object_pairs_hook=models.distinct)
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
    marker = "REVENUE_RECEIPTS"
    lines = re.findall("^"+marker+r" (.*)$",log,re.M)
    require(len(lines) == 1 and log.count("Local fresh-install test passed.") == 1,name+" results")
    row = json.loads(lines[0],object_pairs_hook=models.distinct)
    require(json.dumps(row,sort_keys=True) == json.dumps(expected(name),sort_keys=True), name+" economics")
    return row


def verify(output):
    require(check_inputs(ROOT/"dependencies.sha256") == 44,"dependencies")
    check_inputs(PROFILE/"inputs.sha256")
    proof = output / "verification.toml"
    require(proof.read_text() == run.expanded(), "reviewed application plan")
    plan = tomllib.loads(proof.read_text())
    folder = output / "checks"
    report = json.loads((folder/"report.json").read_bytes(), object_pairs_hook=models.distinct)
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["cliSha256"] == audit.CLI
            and report["status"] == "checks-passed" and report["skipped"] == []
            and report["implementation"] == "unresolved" and report["designOnly"] is False
            and report["qualified"] is False and report["qualificationRequested"] is False, "RSX gates")
    inputs = models.files()
    inputs.update({f:sha(ROOT/f) for f in run.FILES})
    inputs["proof/verification.toml"] = sha(proof)
    require(inputs == report["inputs"], "application inputs")
    rows = report["checks"]
    require(len(rows) == 48, "check count")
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
            require(row["report"] == str(original / name / "summary.json"), name+" report")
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
    return dict(report=sha(folder/"report.json"),inputs=len(inputs),checks=len(rows),
                design=dict(states=553,witnesses=29,controls=40,traces=len(traces)),
                accounting=accounting(folder/"accounting.log"),native=native(log),
                installed=results,qualified=False,implementation="unresolved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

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
RELEASE = dict(pool=POOL, registry=REGISTRY, creation="9", ledgers=[
    "354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a",
    "e2d266d3834cecda2a8be8e87ecc435ebffe1a3ae490cd4a807889967e35927f",
], archive="cd78959e48c84925da9c1e207301d4fecce6aedd676801e1edbe763c50031f93")
CONTROLS = ["missing archived payment", "missing certified tip", "scope", "changed fee",
            "late enrollment", "genesis", "budget", "sent", "revoked", "approval",
            "stale policy", "lost reply", "wrong paid block"]


def payment(kind, before, vault, method, reply):
    return dict(kind=kind,before=str(before),delivered=str(before-6),after=str(before-21),
                vault=vault,archived="5",checkpoints=[3,10],method=method,approvals=1,
                updates=1,reply=reply,state="paid")


def expected(name):
    if name == "returns":
        return dict(**RELEASE,controls=CONTROLS,reserved0="198",payments=[
            payment("paired",12992,1,"reconcile_staged_return_at",True),
            payment("foreign",12993,0,"reconcile_mistransfer_at",None),
        ])
    require(name == "renewal","installed case")
    return dict(**RELEASE,protectedRefusals=8,transaction=32777,id="1",gross="4000",fee="3",
                archivedBlock="5",ledgerLength=11,wallet=12972,vault=0,
                before=dict(state="unknown",available="0",reserved="4000",confirmedNet="0",block=None),
                after=dict(state="paid",available="0",reserved="0",confirmedNet="3997",block="5"),
                checkpoints=[4,10],approvals=2,updates=["verify_renewal_receipt","reconcile_renewal_at"])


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
    wasm = POOL if name == "returns" else REGISTRY
    require(report["status"] == "PASS" and report["assertionsPassed"] is True and
            report["installedWasmSha256"] == wasm and report["ticks"]["submitted"] > 0 and
            report["pocketIc"]["sha256"] == run.POCKET, name+" local installation")
    for field, file in zip(["artifact","scenario"],run.CASES[name],strict=True):
        entry = report[field]
        path = ROOT / file
        require(entry["sha256"] == sha(path) and entry["bytes"] == path.stat().st_size and
                Path(entry["path"]).name == path.name, name+"/"+field)
    log = (folder / (name+".log")).read_text()
    marker = "RECEIPT_FINDER" if name == "returns" else "RENEWAL_FINDER"
    lines = re.findall("^"+marker+r" (.*)$",log,re.M)
    require(len(lines) == 1 and log.count("Local fresh-install test passed.") == 1,name+" results")
    if name == "renewal":
        require(re.findall(r"^RENEWAL_PREFIX (\d+)$",log,re.M) ==
                ["98","8258","16450","24642","32768"] and
                re.findall(r"^RENEWAL_READY (\d+)$",log,re.M) == ["32776"], "renewal prefix")
    row = json.loads(lines[0])
    require(json.dumps(row,sort_keys=True) == json.dumps(expected(name),sort_keys=True), name+" economics")
    return row


def verify(output):
    require(check_inputs(ROOT/"dependencies.sha256") == 40,"dependencies")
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
    require(len(rows) == 39, "check count")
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
    for k,n in {"tests":27,"pass":27,"fail":0,"skipped":0,"cancelled":0,"todo":0}.items():
        require(re.findall(r"^ℹ "+k+r" (\d+)$",log,re.M) == [str(n)],k+" count")
    require(log.count("✔ ") == 27,"Node test rows")
    return dict(report=sha(folder/"report.json"),inputs=len(inputs),checks=len(rows),
                design=dict(states=986,witnesses=33,controls=32,traces=len(traces)),
                native=27,installed=results,qualified=False,implementation="unresolved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

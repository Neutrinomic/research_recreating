"""Check the terminal withdrawal plan, proof traces and installed economic outcomes."""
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
RELEASE = dict(registry=REGISTRY, ledgers=[
    "354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a",
    "e2d266d3834cecda2a8be8e87ecc435ebffe1a3ae490cd4a807889967e35927f",
])
ARCHIVE = "cd78959e48c84925da9c1e207301d4fecce6aedd676801e1edbe763c50031f93"


def accounting(log):
    lines = log.read_text().splitlines()
    require(len(lines) == 72,"accounting lines")
    cases = {"proof":set(), "witness":set(), "control":set()}
    for label, result in zip(lines[::2],lines[1::2],strict=True):
        kind, name = label.split()
        require(kind in cases and name not in cases[kind] and
                result == ("unsat" if kind == "proof" else "sat"), label)
        cases[kind].add(name)
    require(sha(log) == "eac7ad4e7718c558aee4b590f3be51d779dfe9410b783d3b8b0f94869200b38b",
            "reviewed integer proof transcript")
    return {k:len(v) for k,v in cases.items()}


def expected(name):
    shared = name == "shared"
    return dict(**RELEASE, route=name, manager=1, archive=ARCHIVE,
                ordinal="18" if shared else "1", sequence=17 if shared else 1,
                ordinaryRefusals=4, protectedRefusals=16 if shared else 0,
                returned="12", repriced="17", gross="12", fee="3", net="9",
                block="5", height="11", wallet="12960" if shared else "12972",
                vault="12" if shared else "0", checkpoints=[4,10],
                cold=dict(tips=1,pages=2,archives=2), resumedReads=dict(tips=1,pages=0,archives=0),
                peer=dict(net="8",vault="0",height="12",fee="4",sequence=2,block="11",
                          ordinal="19",dispatches=1) if shared else None,
                approvals=2, updates=2, reply=None if shared else True,
                immediate="uncertain" if shared else "pending")


def native(log):
    for k,n in {"tests":36,"pass":36,"fail":0,"skipped":0,"cancelled":0,"todo":0}.items():
        require(re.findall(r"^ℹ "+k+r" (\d+)$",log,re.M) == [str(n)],k+" count")
    names = re.findall(r"^✔ (.*) \([\d.]+ms\)$",log,re.M)
    require(log.count("✔ ") == len(names) == 36 and audit.fingerprint(sorted(names)) ==
            "38f391cbc7554176416c8f84dc91c9ff9d5e54632e1b55935743f26da3e8efbd",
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
    marker = "CREATOR_EXIT"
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
                design=dict(states=398,witnesses=32,controls=40,traces=len(traces)),
                accounting=accounting(folder/"accounting.log"),native=native(log),
                installed=results,qualified=False,implementation="unresolved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    print(json.dumps(verify(parser.parse_args().output),indent=2))

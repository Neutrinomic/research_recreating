"""Verify the stored local J21 application results against the reviewed workspace."""
import argparse
import json
from pathlib import Path
import re
import sys
import tomllib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import run
import audit
from orders import models
from connected import models as projections, results as connected_results
from returns import models as recovery, results as return_results
from audit import require, fingerprint

REGISTRY = "be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf"
PROFILE = ROOT.parent / "registry14/profile"
REVISIONS = dict(direct=10, single=15, linked=17, series=19, chain=21)
SOURCE = dict(single="upgrade1213", linked="upgrade111213", series="upgrade10111213",
              chain="upgrade9111213")
INTERRUPTIONS = {
    "edit": (9,10,0,[["Admitted"],["Admitted"]]),
    "stopped": (9,9,0,[["Ready"],["Ready"]]),
    "custody": (9,10,1,[["Restoring"],["Restoring"]]),
    "lost": (10,12,2,[["Confirming","Admitted"],["Restoring","Admitted"],["Restoring","Installing"],
                        ["Removing","Done"],["Done","Done"]]),
}


def check_inputs(path):
    for line in path.read_text().splitlines():
        sha, name = line.split("  ", 1)
        require(run.sha(path.parent / name) == sha, name)


def test_log(path, marker):
    prefix = "UPGRADE14_" + marker + " "
    row, = [line[len(prefix):] for line in path.read_text().splitlines() if line.startswith(prefix)]
    return json.loads(row)


def check_path(data, name, archive):
    if name == "direct":
        src, dst = archive["direct"]["baseline"], archive["direct"]["keep"]
    else:
        pair = archive["pairs"][SOURCE[name]]
        src, dst = pair["baseline"], pair["candidate"]
    start, n = REVISIONS[name], 2 if name == "direct" else 1
    require((data["path"], data["registry"], data["from"], data["to"], data["start"], data["end"]) ==
            (name, REGISTRY, src["wasm"], dst["wasm"], start, start+n), name)
    expected = {"gross":"100", "fee":"2", "net":"98", "block":"13"} if name == "direct" else None
    require(data["withdrawal"] == expected, "owner receipt")
    groups = []
    for key in ("fresh", "current"):
        batch = data[key]
        fresh = key == "fresh"
        require(batch["batch"] == key and batch["waitingFor"] is None
                and batch["confirmed"] == (n if fresh else 0)
                and batch["revision"] == (start if fresh else start+n), key)
        ids = []
        for i, t in enumerate(batch["tasks"]):
            require(t["id"] == key+"/"+t["pool"] and int(t["creation"]) > 0, "identity")
            require(t["action"] == "none" and t["attempts"] == 1 and t["error"] is None
                    and t["possibleOpen"] is False, "terminal task")
            if fresh:
                require(t["stage"] == "Done" and t["revision"] == start+i+1
                        and re.fullmatch("(?:[a-f0-9]{2})+", t["snapshot"]), "confirmation")
            else:
                require(t["stage"] == "Skipped" and t["revision"] is None
                        and t["snapshot"] is None, "skip")
            ids.append((t["pool"], t["creation"]))
        require(len(ids) == len(set(ids)) == n, "target count")
        groups.append(ids)
    require(groups[0] == groups[1], "repeated plan identities")
    return dict(start=start, end=start+n, registered=n, skipped=n, withdrawal=expected)


def check_interruption(data, name):
    start, end, confirmed, actions = INTERRUPTIONS[name]
    require((data["scenario"], data["start"], data["end"], data["confirmed"], data["actions"]) ==
            (name, start, end, confirmed, actions) and data["possibleOpen"] == (name == "custody"),
            "interruption state")
    events = data["events"]
    pools = list(dict.fromkeys(e[0] for e in events))
    require(len(pools) == {"edit":0,"lost":2,"stopped":1,"custody":1}[name], "dispatch count")
    for i, pool in enumerate(pools):
        rows = [r[1:] for r in events if r[0] == pool]
        expected = [["mode",2]]
        if name != "stopped":
            expected.extend([["install"], ["registration", start+i], ["mode",i]])
        if name == "lost":
            require(re.fullmatch("(?:[a-f0-9]{2})+", rows[-1][-1]), "snapshot id")
            expected.append(["remove", rows[-1][-1]])
        require(rows == expected, "dispatch sequence")
    return dict(start=start, end=end, confirmed=confirmed, actions=actions, possibleOpen=data["possibleOpen"])


def installed(folder, name, archive):
    data = json.loads((folder / (name+".json")).read_bytes())
    require(data["status"] == "PASS" and data["assertionsPassed"] is True
            and data["installedWasmSha256"] == REGISTRY and data["ticks"]["submitted"] > 0, name)
    for k, file in [("artifact", ROOT / run.BUILD), ("scenario", ROOT / run.CASES[name])]:
        info = data[k]
        require(info["sha256"] == run.sha(file) and info["bytes"] == file.stat().st_size
                and Path(info["path"]).name == file.name, name+"/"+k)
    require(data["pocketIc"]["sha256"] == run.POCKET, "PocketIC")
    log = folder / (name+".log")
    require("Local fresh-install test passed." in log.read_text(), name+" log")
    if name in run.RETURNS:
        return return_results.installed(log, name, archive)
    if name in run.CONNECTED:
        return connected_results.installed(log, name, archive)
    if name in run.ORDER_CASES:
        from orders import results as order_results
        return order_results.installed(log, name, archive)
    if name in run.PATHS:
        return check_path(test_log(log, "PATH"), name, archive)
    if name in run.FAULTS:
        return check_interruption(test_log(log, "INTERRUPTION"), name)
    return dict(controls=14)


def verify(output):
    check_inputs(ROOT / "dependencies.sha256")
    check_inputs(PROFILE / "inputs.sha256")
    proof = output / "verification.toml"
    require(proof.read_text() == run.expanded(), "reviewed application plan")
    plan = tomllib.loads(proof.read_text())
    folder = output / "checks"
    report = json.loads((folder / "report.json").read_bytes())
    require(report["schema"] == "cdk-rsx-proof-workspace-v1" and report["cliSha256"] == audit.CLI
            and report["status"] == "checks-passed" and report["skipped"] == []
            and report["implementation"] == "unresolved" and report["designOnly"] is False
            and report["qualified"] is False and report["qualificationRequested"] is False, "RSX gates")
    inputs = {str(f.relative_to(ROOT)):run.sha(f) for f in (ROOT / "proof").rglob("*") if f.is_file()}
    require(fingerprint(inputs) == audit.INPUTS, "design")
    inputs.update({"orders/"+k:v for k,v in models.files().items()})
    inputs.update({"connected/"+k:v for k,v in projections.files().items()})
    inputs.update({"returns/"+k:v for k,v in recovery.files().items()})
    inputs.update({f:run.sha(ROOT/f) for f in run.FILES})
    inputs["proof/verification.toml"] = run.sha(proof)
    require(inputs == report["inputs"], "application inputs")
    rows = report["checks"]
    require(len(rows) == 130, "check count")
    original = Path(rows[0]["report"]).parents[1]
    cli, tlc = rows[0]["command"][0], rows[0]["command"][10]
    summaries, traces, order_models, order_traces = {}, {}, {}, {}
    delivery, delivery_traces = {}, {}
    returns, return_traces = {}, {}
    archive = json.loads((ROOT.parent / "registry14/pool/archive.json").read_bytes())
    results = {}
    for spec, row in zip(plan["check"], rows, strict=True):
        name = spec["name"]
        require(all(row[k] == spec[k] for k in ("name", "kind", "claims")), name)
        cmd = row["command"]
        substitutions = {"{cli}":cli, "{tlc}":tlc, "{out}":str(original/name)}
        if name in run.CASES:
            substitutions["{pocketic}"] = cmd[cmd.index("--pocket-ic")+1]
            substitutions["{out}.json"] = str(original/(name+".json"))
        require(cmd == [substitutions.get(x,x) for x in spec["command"]], name+" command")
        if spec["kind"] != "custom":
            if spec["command"][6].startswith("returns/proof/"):
                returns[name] = audit.check_run(folder/name, spec, row, inputs, return_traces, recovery.EXPECTED)
            elif spec["command"][6].startswith("connected/proof/"):
                delivery[name] = audit.check_run(folder/name, spec, row, inputs, delivery_traces,
                                                 projections.EXPECTED)
            elif spec["command"][6].startswith("orders/proof/"):
                order_models[name] = audit.check_run(folder/name, spec, row, inputs, order_traces, models.EXPECTED)
            else:
                summaries[name] = audit.check_run(folder/name, spec, row, inputs, traces)
        else:
            require(row["exitCode"] == 0 and row["status"] == "app-command-passed", name)
            if name in run.CASES:
                results[name] = installed(folder, name, archive)
    require(fingerprint(summaries) == audit.SUMMARIES and fingerprint(traces) == audit.TRACES,
            "bounded models and controls")
    models.assess(order_models, order_traces)
    projections.assess(delivery, delivery_traces)
    recovery.assess(returns, return_traces)
    require(set(results) == set(run.CASES), "installed scenario coverage")
    require(len(report["claims"]) == 9, "claim count")
    for spec, claim in zip(plan["claim"], report["claims"], strict=True):
        require(all(claim[k] == v for k,v in spec.items()) and claim["qualified"] is False
                and claim["qualifiedEvidence"] == [] and claim["implementation"] == "unresolved"
                and claim["checks"] == [r["name"] for r in rows if claim["id"] in r["claims"]], "claim")
    log = (folder/"native.log").read_text()
    for k, n in {"tests":91, "pass":91, "fail":0, "skipped":0, "cancelled":0, "todo":0}.items():
        require(re.findall(r"^ℹ "+k+r" (\d+)$", log, re.M) == [str(n)], k+" count")
    require(log.count("✔ ") == 91, "Node test rows")
    return dict(report=run.sha(folder/"report.json"), inputs=len(inputs), checks=len(rows),
                design=dict(states=15159, models=9, witnesses=91, controls=96),
                native=91, installed=results, qualified=False, implementation="unresolved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    opt = parser.parse_args()
    print(json.dumps(verify(opt.output), indent=2))

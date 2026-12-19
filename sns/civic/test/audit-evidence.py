"""Check linked Civic evidence with Python 3.11+ from the tested project root.

Use RUN OUT as the last custom proof check. Use RUN alone after qualification,
including on an extracted bundle. Read local copies, never the absolute paths
in the receipts. This checks consistency under a trusted SDK and publisher.
It does not rerun TLC, Z3, PocketIC, or the application's observation adapters.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import tomllib
import sys

sys.dont_write_bytecode = True
import reserved
import ticket_room


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def check_hash(path, expected):
    require(digest(path) == expected, f"digest mismatch for {path}")


def options(check, key):
    args = check["command"]
    return [v for k, v in zip(args, args[1:]) if k == key]


def option(check, key):
    value, = options(check, key)
    return value


def check_fault(example, operator):
    require(example["invariant"] == operator, "wrong fault invariant")
    require(example["actions"] and example["initial"] is False, "empty fault path")


def check_log(path, violation=None):
    log = path.read_text()
    if violation:
        require(f"Invariant {violation} is violated" in log and "State 2:" in log,
                f"missing {violation} trace in {path}")
    else:
        require("Model checking completed. No error has been found." in log, f"incomplete {path}")


def check_model(check, directory, report):
    model = Path(option(check, "--model"))
    cfg = Path(option(check, "--config")) if "--config" in check["command"] else model.with_suffix(".cfg")
    require(report["target"] == "ic" and report["module"] == model.stem
            and model.stem in report["loadedModules"], "model mismatch")
    check_hash(model, report["sourceSha256"][model.name])
    check_hash(cfg, report["configSha256"])
    check_hash(directory / "Safety.cfg", report["configSha256"])
    if check["kind"] == "control":
        op = check["violation"]
        require(report["status"] == "refuted" and op in report["invariants"], "missing fault")
        example = report["counterexample"]
        check_fault(example, op)
        check_log(directory / example["log"], op)
        return
    require(report["status"] == "bounded" and
            check.get("invariant", check["claims"][0]) in report["invariants"], "model not checked")
    safety, *witnesses = report["results"]
    require(safety["case"] == "Safety" and safety["outcome"] == "bounded" and
            safety["queuedAtExit"] == 0 and safety["distinctStates"] > 0, "incomplete search")
    check_log(directory / "Safety.log")
    require([w["expectedViolation"] for w in witnesses] == options(check, "--witness"), "missing witness")
    for w in witnesses:
        check_hash(directory / (w["case"] + ".cfg"), w["configSha256"])
        require(w["outcome"] == "witness" and w["actions"], "missing witness path")
        check_log(directory / (w["case"] + ".log"), w["expectedViolation"])


def check_projections(directory, totals):
    # check-projections.py copies the auxiliary plan into a separate SDK root.
    # Keep these model checks distinct from qualified implementation evidence.
    design = directory / "design"
    plan_path = Path("proof/projections.toml")
    plan = tomllib.loads(plan_path.read_text())
    report = read(design / "report.json")
    require(report["designOnly"] and report["status"] == "design-checked"
            and not report["skipped"], "incomplete projection report")
    for path, sha in report["inputs"].items():
        check_hash(directory / "source" / path, sha)
        check_hash(plan_path if path == "proof/verification.toml" else Path(path), sha)
    for check, row in zip(plan["check"], report["checks"], strict=True):
        require(all(check[k] == row[k] for k in ("name", "kind", "claims")), "changed projection")
        folder = design / check["name"]
        check_hash(folder / "summary.json", row["sha256"])
        check_model(check, folder, read(folder / "summary.json"))
        if check["kind"] == "control":
            require(row["status"] == "fault-detected", "undetected projection fault")
            check_fault(row["counterexample"], check["violation"])
            totals["additionalControls"] += 1
        else:
            require(row["status"] == "bounded" and row["witnesses"] == options(check, "--witness"),
                    "incomplete projection")
            totals["additionalModels"] += 1


def check_trace(trace, observations, workflow):
    require(trace["status"] == "matched", "workflow did not match")
    require(observations == trace["observations"], "detached observations")
    require((observations["workflow"], observations["version"]) ==
            (workflow["id"], workflow["version"]), "wrong workflow")
    rows = observations["checkpoints"]
    require(rows and all(r["execution"] == observations["execution"] for r in rows),
            "mixed executions")
    # Reconstruct the one-based match indices from the monitor's actual advances.
    monitor = trace["check"]
    require(monitor["status"] == "bounded" and monitor["violation"] == "TraceIncomplete",
            "no complete monitor path")
    expected = []
    for number, state in enumerate(monitor["trace"], 1):
        index = state["state"]["traceIndex"]
        if index != len(expected):
            require(number > 1 and index == len(expected) + 1 and index <= len(rows),
                    "invalid monitor advance")
            expected.append((number, state["source"]["pointer"], rows[index - 1]["step"]))
    actual = [(m["modelStep"], m["pointer"], m["step"]) for m in trace["matches"]]
    require(len(expected) == len(rows) and actual == expected, "disconnected matches")


def check_workflow(check, directory, report, identity, manifest_hash):
    inputs = report["inputs"]
    build = inputs["build"]
    require(build["manifest"]["sha256"] == manifest_hash and build["wasmSha256"] == identity,
            "different workflow build")
    check_hash(Path(option(check, "--workflow")), build["workflow"]["sha256"])
    app = inputs["application"]
    check_hash(Path(option(check, "--invariants")), app["source"]["sha256"])
    if "--operations" in check["command"]:
        check_hash(Path(option(check, "--operations")), app["operations"]["sha256"])
    operators = [check["invariant"]] if "invariant" in check else check["claims"]
    require(set(operators) == set(app["invariants"]), "different workflow invariants")
    require([w["name"] for w in app["witnesses"]] ==
            [w.split("=")[-1] for w in options(check, "--witness")], "workflow witness mismatch")
    for spec, result in zip(inputs["checks"], report["checks"], strict=True):
        require(result["name"] == spec["name"] and result["kind"] == spec["kind"] and
                result["status"] == "bounded" and result["violation"] == spec["expectedViolation"],
                "unexpected workflow check")
        check_log(directory / result["log"], result["violation"])
        if result["violation"] is None:
            require(result["remaining"] == 0 and result["distinct"] > 0, "unfinished search")
        else:
            require(len(result["trace"]) > 1, "missing workflow witness or fault")
    trace = report["workflowTrace"]
    check_log(directory / trace["log"], "TraceIncomplete")
    for folder, hashes in (("model", inputs["generated"]), ("trace-model", trace["generated"])):
        for name, sha in hashes.items():
            check_hash(directory / folder / name, sha)
    check_trace(trace, read(directory / "observations.json"), report["workflow"])


def check_path(receipt, installed):
    require(len(receipt["steps"]) == len(installed) > 0, "incomplete installed path")
    before = receipt["initial"]
    for observed, edge in zip(receipt["steps"], installed):
        require(edge == {**observed, "before": before}, "disconnected installed edge")
        before = edge["after"]


def checked_rows(path, sha):
    check_hash(path, sha)
    return [json.loads(line) for line in path.read_bytes().splitlines()]


def check_graph(check, directory, report, receipt):
    require(report["status"] == "bounded" and report["final"] and report["phase"] == "installed"
            and report["native"]["status"] == report["installed"]["status"] == "matched",
            "observation without matched comparison")
    check_hash(directory / "installed-test.json", report["installation"]["receipt"]["sha256"])
    require(receipt["artifact"] == report["installation"]["manifest"] and
            receipt["installedWasmSha256"] == report["installation"]["wasmSha256"],
            "different comparison build")
    expected = report["matchedEdges"]
    require(receipt["graph"]["initial"] == expected["initial"], "wrong initial state")
    rows = {}
    for phase, count in (("native", report["transitions"]), ("installed", report["installed"]["steps"])):
        entry = expected[phase]
        rows[phase] = checked_rows(directory / entry["file"], entry["sha256"])
        require(len(rows[phase]) == entry["rows"] == count > 0, "missing graph rows")
        outcomes = Counter(r["kind"] for r in rows[phase])
        require(set(options(check, "--require-outcome")) <= outcomes.keys(), "missing required outcome")
    check_path(receipt["graph"], rows["installed"])
    return rows


def check_solver(directory, entry, answer):
    for field in ("query", "log"):
        check_hash(directory / entry[field], entry[field + "Sha256"])
    require(answer in ("sat", "unsat") and (directory / entry["log"]).read_text().split()[0] == answer,
            "wrong solver answer")


def check_induction(check, directory, report):
    require(report["status"] == "inductive" and report["results"], "missing induction")
    model, = [i for i in report["inputs"] if i["role"] == "model"]
    check_hash(Path(option(check, "--model")), model["sha256"])
    for key in ("case", "guarantee", "path"):
        require(report["composition"][key + "s"] == options(check, "--" + key), "induction " + key)
    for result in report["results"]:
        require(result["passed"] and result["expected"] == result["actual"], "failed obligation")
        check_solver(directory, result, result["expected"])
        if result.get("witness"):
            check_solver(directory, result["witness"], "sat")


def check_steps(check, directory, report, graphs):
    def linked(name):
        path = Path(option(check, "--" + name).replace("{run}", str(directory.parent)))
        check_hash(path, report[name + "Sha256"])
        return read(path), path.parent.name

    graph, graph_name = linked("comparison")
    induction, _ = linked("induction")
    check_hash(Path(option(check, "--adapter")), report["adapterSha256"])
    require(report["status"] == "bounded" and report["final"] and
            all(report[k] == graph[k] for k in ("graphSha256", "matchedEdges", "installation")) and
            report["inductionInputs"] == induction["inputs"] and
            report["composition"] == induction["composition"], "unlinked step comparison")
    projected = checked_rows(directory / "projection.ndjson", report["projectionSha256"])
    rows = graphs[graph_name]
    require(sum(map(len, rows.values())) == len(projected), "wrong projected row count")
    for phase, edges in rows.items():
        stats = report["phases"][phase]
        require(not stats["exclusions"] and stats["rows"] == len(edges), "unprojected steps")
        selected = [r for r in projected if r["phase"] == phase]
        for i, (row, edge) in enumerate(zip(selected, edges, strict=True), 1):
            require(row["index"] == i and row["row"] == edge and row["mapping"]["reply"] == edge["reply"],
                    "different projected edge or reply")
    for query in report["checks"]:
        check_solver(directory, query, "sat")
        require(query["answer"] == "sat", "step query failed")
    require(report["checks"][-1]["rows"] == len(projected), "solver omitted rows")


def check_receipt(receipt, manifest_hash, wasm_hash, scenario):
    require(receipt["status"] == "PASS" and receipt["assertionsPassed"] is True, "failed installation")
    require(receipt["artifact"]["sha256"] == manifest_hash and
            receipt["installedWasmSha256"] == wasm_hash, "wrong installation")
    check_hash(scenario, receipt["scenario"]["sha256"])


def audit(run, plan):
    build, = [c["name"] for c in plan["check"] if c["kind"] == "build"]
    manifest_path, = (run / build).glob("*.manifest.json")
    manifest = read(manifest_path)
    manifest_hash = digest(manifest_path)
    wasm = manifest["wasmSha256"]
    check_hash(run / build / (manifest["package"] + ".wasm"), wasm)
    require(manifest["sourceUnchangedDuringBuild"] and not manifest["features"], "unexpected build")
    for item in manifest["outputs"]:
        check_hash(run / build / Path(item["path"]).name, item["sha256"])
    # Find this checkout's tested sources without relying on its original path.
    plan_path, = [Path(s["path"]) for s in manifest["sources"]
                  if Path(s["path"]).parts[-2:] == ("proof", "verification.toml")
                  and Path(s["path"]).parts[-4:-2] not in (("design", "sns"), ("design", "sole-root"))]
    root = plan_path.parents[1]
    sources = {Path(s["path"]).relative_to(root): s["sha256"] for s in manifest["sources"]
               if Path(s["path"]).is_relative_to(root)}
    for path, sha in sources.items():
        if any(path.is_relative_to(base) for base in plan["inputs"]):
            check_hash(path, sha)

    graphs, files, auxiliary, controls = {}, {}, {}, set()
    totals = Counter()
    pocket = set()

    def reject(label, fn, *args):
        # Fail on a different error too. All mutations are in memory.
        try:
            fn(*args)
        except ValueError as error:
            if str(error) == label:
                controls.add(label)
                return
            raise
        raise ValueError(f"accepted negative control {label}")

    for check in plan["check"]:
        name, kind = check["name"], check["kind"]
        directory = run / name
        if kind == "custom":
            if "test/check-projections.py" in check["command"]:
                check_projections(directory, totals)
            # Custom check output has no common schema. Keep digests of the
            # evidence files it emitted and check the CLI verdict after the run.
            if "test/audit-evidence.py" not in check["command"]:
                for path in directory.rglob("*"):
                    if path.is_file() and path.suffix in (".json", ".log", ".smt2", ".tla", ".cfg", ".toml"):
                        auxiliary[str(path.relative_to(run))] = digest(path)
            continue
        if kind == "build":
            path = manifest_path
        elif kind in ("model", "control"):
            path = directory / "summary.json"
        elif kind in ("steps", "induction"):
            path = directory / "result.json"
        elif kind == "installed" and "--scenario" in check["command"]:
            path = run / (name + ".json")
        else:
            path = directory / "report.json"
        files[name] = digest(path)
        report = read(path)
        totals[kind] += 1
        if kind in ("model", "control"):
            check_model(check, directory, report)
            if kind == "control":
                reject("wrong fault invariant", check_fault,
                       dict(report["counterexample"], invariant="Other"), check["violation"])
        elif kind in ("installed", "workflow"):
            flag = next(k for k in ("--scenario", "--installed-scenario", "--trace-scenario")
                        if k in check["command"])
            receipt = report if flag == "--scenario" else read(directory / "installed-test.json")
            scenario = Path(option(check, flag))
            check_receipt(receipt, manifest_hash, wasm, scenario)
            reject("wrong installation", check_receipt,
                   dict(receipt, installedWasmSha256=manifest_hash), manifest_hash, wasm, scenario)
            pocket.add(receipt["pocketIc"]["sha256"])
            if flag == "--scenario":
                continue
            auxiliary[name + "/installed-test.json"] = digest(directory / "installed-test.json")
            pins = report["inputs"]["traceScenario"] if kind == "workflow" else report["installation"]
            require(all(pins[k] == receipt[k] for k in ("pocketIc", "scenario")), "wrong test inputs")
            if kind == "workflow":
                check_workflow(check, directory, report, wasm, manifest_hash)
                auxiliary[name + "/observations.json"] = digest(directory / "observations.json")
                trace = report["workflowTrace"]
                data = trace["observations"]
                rows = data["checkpoints"]
                totals["checkpoints"] += len(rows)
                changed = dict(data, checkpoints=[dict(rows[0], execution="other"), *rows[1:]])
                reject("detached observations", check_trace, trace, changed, report["workflow"])
                reject("mixed executions", check_trace, dict(trace, observations=changed), changed,
                       report["workflow"])
                reject("disconnected matches", check_trace,
                       dict(trace, matches=trace["matches"][1:]), data, report["workflow"])
            else:
                graphs[name] = check_graph(check, directory, report, receipt)
                installed = graphs[name]["installed"]
                totals["installedEdges"] += len(installed)
                totals["nativeEdges"] += len(graphs[name]["native"])
                removed = next(i for i, row in enumerate(installed) if row["kind"] == "refusal")
                reject("incomplete installed path", check_path, receipt["graph"],
                       installed[:removed] + installed[removed + 1:])
        elif kind == "induction":
            check_induction(check, directory, report)
            totals["obligations"] += len(report["results"])
        elif kind == "steps":
            check_steps(check, directory, report, graphs)
        elif kind == "contracts":
            require(report["manifestSha256"] == manifest_hash and report["wasmSha256"] == wasm and
                    set(options(check, "--require")) <= set(report["checked"]), "missing SDK evidence")
        elif kind != "build":
            raise ValueError(f"unhandled evidence kind {kind}")
    require(len(pocket) == 1, "mixed PocketIC versions")
    reserved_checks = [c["name"] for c in plan["check"] if "test/reserved.py" in c["command"]]
    if reserved_checks:
        name, = reserved_checks
        totals["reducedCapacity"] = reserved.audit(run / name, wasm, next(iter(pocket)))
    ticket_checks = [c["name"] for c in plan["check"] if "test/ticket_room.py" in c["command"]]
    if ticket_checks:
        name, = ticket_checks
        totals["ticketCapacity"] = ticket_room.audit(run / name, wasm, next(iter(pocket)))
    return dict(wasmSha256=wasm, manifestSha256=manifest_hash, pocketIcSha256=pocket.pop(),
                counts=dict(totals), rejected=sorted(controls), reports=files, auxiliary=auxiliary), sources


def completed(run, plan, summary, sources):
    report = read(run / "report.json")
    require(report["status"] == "checks-passed" and report["qualified"] and
            report["qualificationRequested"] and not report["designOnly"] and not report["skipped"],
            "incomplete strict report")
    for path, sha in report["inputs"].items():
        require(sources[Path(path)] == sha, f"unlinked build input {path}")
        check_hash(Path(path), sha)
    for wanted, actual in zip(plan["claim"], report["claims"], strict=True):
        require(all(actual[k] == wanted[k] for k in ("id", "property", "assumptions"))
                and actual["qualified"] and actual["qualifiedEvidence"],
                "unqualified claim")
    for wanted, actual in zip(plan["check"], report["checks"], strict=True):
        require(all(actual[k] == wanted[k] for k in ("name", "kind", "claims")), "changed plan")
        name = actual["name"]
        if wanted["kind"] == "control":
            require(actual["status"] == "fault-detected" and actual["exitCode"] != 0, name)
            check_fault(actual["counterexample"], wanted["violation"])
        else:
            require(actual["exitCode"] == 0, name)
        if wanted["kind"] == "workflow":
            trace = read(run / name / "report.json")["workflowTrace"]
            require(all(actual["workflowTrace"][k] == trace[k] for k in ("matches", "status")), name)
        if wanted["kind"] == "steps":
            require(actual["phases"] == read(run / name / "result.json")["phases"], name)
        if wanted["kind"] == "custom":
            require(actual["status"] == "app-command-passed", name)
            if "test/audit-evidence.py" in wanted["command"]:
                require(read(run / name / "summary.json") == summary, "evidence changed after audit")
        else:
            require(actual["sha256"] == summary["reports"][name], f"detached report {name}")
            for k in ("wasmSha256", "manifestSha256"):
                if k in actual:
                    require(actual[k] == summary[k], f"wrong build for {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    parser.add_argument("out", type=Path, nargs="?")
    args = parser.parse_args()
    plan = tomllib.loads(Path("proof/verification.toml").read_text())
    summary, sources = audit(args.run, plan)
    if args.out:
        args.out.mkdir()
        (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    else:
        completed(args.run, plan, summary, sources)
    print("Linked evidence", summary["counts"])
    print("Rejected", ", ".join(summary["rejected"]))

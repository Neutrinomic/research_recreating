"""Recompute the J19 evidence from local inputs, proof reports and PocketIC receipts."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import tomllib

ROOT = Path(__file__).resolve().parent
APP = ROOT.parents[2]
EVIDENCE = ROOT / "evidence.json"
CLI = "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727"
POCKET = "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
STEMS = {"fees":"fees/joined9/build/fees", "pool":"candidate13/rangeswap",
         "registry":"reg13-strict/final/build/registry", "catalog":"index/catalog-growth-v1/build/catalog"}
STATES = {"SafePrice":270, "SafeReceipt":22, "SafeRecovery":63, "SafeOperatorRead":8833,
          "SafeRoutes":64, "Backed":29}
FLOW = dict(treasuryGross="3", treasuryNet="1", protocolGross="1199", protocolNet="1197",
            input="1198", deposit="1192", staged="2", minimum="1123", output="1183",
            governanceNet="1177", refunded="3", backedWallets="21")


def require(ok, label):
    if not ok:
        raise ValueError(f"J19 verification failed for {label}")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text())


def file_pin(path):
    return dict(path=str(path.resolve()), sha256=digest(path), bytes=path.stat().st_size)


def dependencies():
    pins = ROOT / "proof/dependencies.sha256"
    require(digest(pins) == "851e3e9ff204e0f4fe0df146588a9db03763c5ef30f499284a96cf475fb84b4f", pins)
    names = []
    for line in pins.read_text().splitlines():
        expected, name = line.split("  ")
        require(digest(ROOT / name) == expected, name)
        names.append(name)
    images = {"ledger":digest(APP / "target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm")}
    for label, stem in STEMS.items():
        path = APP / "target" / stem
        manifest = path.with_suffix(".manifest.json")
        data = read(manifest)
        images[label] = digest(path.with_suffix(".wasm"))
        require(data["canonicalBuild"]["features"] == [] and data["wasmSha256"] == images[label], label)
        files = {f["path"]: f for f in data["outputs"]}
        for ext in (".wasm", ".wire.runtime.mjs", ".wire.codec.mjs", ".wire.ts", ".wire.json"):
            file = path.with_suffix(ext)
            require(all(files[str(file)][k] == v for k,v in file_pin(file).items()), file)
        if label in ("fees", "catalog"):
            report = read(path.parent.parent / "report.json")
            build, = [c for c in report["checks"] if c["kind"] == "build"]
            require(report["status"] == "checks-passed" and report["skipped"] == []
                    and build["status"] == "verified" and build["sha256"] == digest(manifest)
                    and build["wasmSha256"] == images[label], label)
    return images, names


def proof(folder, plan, inputs, design):
    result = read(folder / "report.json")
    expected = "design-checked" if design else "checks-passed"
    require(result["status"] == expected and result["cliSha256"] == CLI
            and result["inputs"] == inputs and result["designOnly"] is design
            and result["implementation"] == "unresolved", folder)
    checks = plan["check"]
    custom = [c["name"] for c in checks if c["kind"] == "custom"]
    require(result["skipped"] == (custom if design else []), "omissions")
    selected = [c for c in checks if not design or c["kind"] != "custom"]
    states, controls, witnesses = {}, [], 0
    for spec, event in zip(selected, result["checks"], strict=True):
        name, kind = spec["name"], spec["kind"]
        require(all(spec[k] == event[k] for k in ("name", "kind", "claims")), name)
        if kind == "custom":
            require(event["status"] == "app-command-passed" and event["exitCode"] == 0, name)
            continue
        command = spec["command"]
        model = ROOT / command[command.index("--model") + 1]
        config = ROOT / command[command.index("--config") + 1] if "--config" in command else model.with_suffix(".cfg")
        path = folder / name / "summary.json"
        summary = read(path)
        claim, = spec["claims"]
        require(event["sha256"] == digest(path) and summary["jarSha256"] == TLC
                and summary["sourceSha256"][model.name] == digest(model)
                and summary["configSha256"] == digest(config) and summary["target"] == "ic"
                and summary["standards"] == ["icrc"] and claim in summary["invariants"], name)
        if kind == "model":
            safety, *cases = summary["results"]
            require(safety["case"] == "Safety" and safety["queuedAtExit"] == 0 and
                    event["status"] == summary["status"] == safety["outcome"] == "bounded" and
                    event["distinctStates"] == safety["distinctStates"] == STATES[claim], name)
            wanted = [command[i+1] for i,v in enumerate(command) if v == "--witness"]
            require(wanted == event["witnesses"] == [c["case"] for c in cases] and
                    all(c["outcome"] == "witness" and c["expectedViolation"] == c["case"] for c in cases), name)
            states[claim] = safety["distinctStates"]
            witnesses += len(cases)
        else:
            require(event["status"] == "fault-detected" and summary["status"] == "refuted"
                    and summary["counterexample"]["invariant"] == spec["violation"] == claim, name)
            controls.append(name)
    require(states == STATES and witnesses == 25 and len(controls) == 7, folder)
    return dict(states=states, witnesses=witnesses, controls=controls)


def emitted(lines, key):
    value, = [json.loads(line[len(key)+1:]) for line in lines if line.startswith(key+" ")]
    return value


def receipt(path, spec, images):
    name = spec["name"]
    data = read(path)
    command = spec["command"]
    scenario = ROOT / command[command.index("--scenario")+1]
    manifest = APP / "target" / (STEMS["fees"]+".manifest.json")
    require(data["scenario"] == file_pin(scenario) and data["pocketIc"]["sha256"] == POCKET
            and data["status"] == "PASS", name)
    if name == "keep":
        stage, = data["stages"]
        check = stage["preflight"]
        require(stage["verified"] is True and data["baseline"] == stage["candidate"] == file_pin(manifest)
                and check["status"] == "compiler-policy-match"
                and check["baseline"]["wasm_sha256"] == check["candidate"]["wasm_sha256"] == images["fees"]
                and stage["check"] == "Recovered one committed transfer after KEEP. Both clients read the matching receipt.", name)
    else:
        require(data["assertionsPassed"] is True and data["artifact"] == file_pin(manifest)
                and data["installedWasmSha256"] == images["fees"], name)
    lines = path.with_suffix(".log").read_text().splitlines()
    if name != "operator_reads":
        expected = {k:images[k] for k in ("pool","registry","ledger")}
        require(emitted(lines,"FEE_RECEIVER_PEERS") == {**expected,"localFixtures":False}, name)
    if name == "market":
        require("Verified catalog image "+images["catalog"] in lines, name)
    if name in ("market", "protocol"):
        require("Protocol principal, LP fee split and timed withdrawal verified 11n 9n" in lines, name)
    if name in ("settlement","repeat"):
        require(emitted(lines,"J19_SETTLEMENT") == FLOW, name)
    if name == "trace":
        wire = read(manifest.with_name("fees.wire.json"))
        methods = sorted(m["name"] for m in wire["methods"])
        require(len(methods) == 27 and emitted(lines,"J19_METHODS") == methods, name)
    return sha256(path.read_bytes()+path.with_suffix(".log").read_bytes()).hexdigest()


def summarize(run):
    run = run.resolve()
    require(run.parent == ROOT/"target" and run.name.startswith("run."), "workspace")
    images, names = dependencies()
    proof_path = ROOT / "proof/verification.toml"
    plan = tomllib.loads(proof_path.read_text())
    inputs = {name:digest(ROOT/name) for name in
              ("proof/dependencies.sha256","proof/verification.toml","settlement.mjs","trace.mjs","run.sh","recheck.py")}
    design = proof(run/"design", plan, inputs, True)
    full = run / "checked"
    require(proof(full, plan, inputs, False) == design, "design mismatch")
    require((full/"dependencies.log").read_text().splitlines() == [n+": OK" for n in names], "pinned inputs")
    receipts = {spec["name"]:receipt(full/(spec["name"]+".json"), spec, images)
                for spec in plan["check"] if spec["kind"] == "custom" and spec["name"] != "dependencies"}
    require(len(receipts) == 11 and len(set(receipts.values())) == 11, "distinct runs")
    return dict(scope="J19 local PocketIC, bounded models, no implementation proof",
                run=str(run.relative_to(ROOT)), images=images,
                host=dict(cli=CLI, pocketIc=POCKET, tlc=TLC),
                reports={key:digest(run/key/"report.json") for key in ("design","checked")},
                models=design, receiptAndLogSha256=receipts,
                receiverMethods=27, settlementAtoms=FLOW)


def check():
    saved = read(EVIDENCE)
    current = summarize(ROOT / saved["run"])
    require(current == saved, "retained evidence")
    return current


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, help="check a fresh target/run.* workspace")
    parser.add_argument("--record", action="store_true", help="explicitly retain a verified fresh run")
    args = parser.parse_args()
    if args.record and args.run is None:
        parser.error("--record requires --run")
    result = summarize(args.run) if args.run else check()
    if args.record:
        EVIDENCE.write_text(json.dumps(result, indent=2)+"\n")
        check()
    print(f"J19 verified {result['run']} locally. 11 receipts, 27 fee methods, "
          "6 finite models, 25 witnesses and 7 expected faults.")


if __name__ == "__main__":
    main()

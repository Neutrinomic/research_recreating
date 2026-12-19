#!/usr/bin/env python3
"""Exercise the RSX 0.1.5 SDK TLA+ catalog independently of the exchange model.

Run with Python 3.11+, Java, cdk-rsx, and TLC_JAR pointing at TLA+ tools 1.7.4.
Pass a new output directory. Review summary.json and the individual logs.
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

CLI = "cdk-rsx-cli 0.1.5"
TLC = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
KIT = "3747af1e4fdff272c5ba92c3ecea40a6eaea0e2b06aed1d93b2029db1b571bee"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def export(out):
    if subprocess.check_output(["cdk-rsx", "--version"], text=True).strip() != CLI:
        raise SystemExit(f"Catalog requires {CLI}")
    subprocess.run(["cdk-rsx", "model", "export", "--target", "ic", str(out / "kit"),
                    "--standard", "icrc"], check=True)
    root = out / "kit" / "verification"
    # Check the model, configuration and SDK helper bytes before importing tools.
    files = sorted(p for p in root.rglob("*") if p.suffix in {".py", ".tla", ".cfg", ".toml"})
    lines = "".join(f"{p.relative_to(root).as_posix()} {sha(p)}\n" for p in files)
    if hashlib.sha256(lines.encode()).hexdigest() != KIT:
        raise SystemExit("SDK kit differs from reviewed 0.1.5 export")
    sys.path.insert(0, str(root / "tools"))
    return root


def cases(root):
    import async_delivery, transaction_expiry
    # Cover every shipped config, including the deliberate Rechain fault.
    overrides = {"Duplicate": "Notices", "Progress": "AsyncDelivery",
                 "Base": "DeliveryInduction", "Step": "DeliveryInduction"}
    for path in sorted(root.rglob("*.cfg")):
        name = path.stem
        expected = "Monotone" if name == "Duplicate" else None
        yield name, overrides.get(name, name), path.read_text(), expected
    # The SDK generates configs for these models and instantiates the graph template.
    yield "OwnerChecks", "OwnerChecks", "INIT Init\nNEXT Next\nINVARIANT Safety\n", None
    for model in ["Bank", "SequenceGraph", "StreetRows"]:
        yield model, "ReducerGraph", "INIT Init\nNEXT Next\nINVARIANT Invariant\n", None
    for name, cfg, expected in transaction_expiry.cases():
        yield "Expiry" + name, "TransactionExpiry", cfg, expected
    # Exercise Reactor receipt ordering and Takt recovery, including loss of ACK fairness.
    files, _ = async_delivery.audit_source()
    for name, model, cfg, expected in async_delivery.cases(files):
        if expected:
            yield name, model, cfg, expected
    # Falsify each selected "never" predicate to require the corresponding trace.
    for model, witness in [
        ("Market", "NeverSettled"),
        ("OutcallDesk", "NeverAgedQuorum"),
        ("Checkout", "NeverRecovered"),
        ("HistoryReader", "NeverArchivedRead"),
        ("LedgerDesk", "NeverSpent"),
        ("PairedOrders", "NeverRetry"),
        ("PairedOrders", "NeverFenced"),
    ]:
        cfg = next(root.rglob(model + ".cfg")).read_text()
        yield model + witness, model, cfg + f"\n  {witness}\n", witness
    for model, fault, property_name in [
        ("Market", "ShipOnAck", "PaidBeforeSale"),
        ("Checkout", "RefundOnTrap", "NoDoublePayout"),
        ("OutcallDesk", "FirstShare", "Quorum"),
        ("PairedOrders", "ReplayPost", "SinglePost"),
    ]:
        cfg = next(root.rglob(model + ".cfg")).read_text()
        yield model + fault, model, cfg.replace('Fault = "None"', f'Fault = "{fault}"'), property_name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--jobs", type=int, choices=range(1, 5), default=2)
    args = parser.parse_args()
    if not os.environ.get("TLC_JAR"):
        parser.error("Set TLC_JAR to the TLA+ tools 1.7.4 JAR")
    jar = Path(os.environ["TLC_JAR"]).resolve()
    if sha(jar) != TLC:
        raise SystemExit("Wrong TLC_JAR. Use TLA+ tools 1.7.4.")
    out = args.out.resolve()
    out.mkdir(parents=True)
    root = export(out)
    import app_kit, delivery_induction, reducer_graph, tlc_result, transaction_expiry

    paths = sorted(root.rglob("*.tla"))
    sources = {p.name: p.read_bytes() for p in paths}
    catalog = {p.stem for p in paths}
    if len(catalog) != len(paths):
        raise SystemExit("Ambiguous SDK module name")

    def check(spec):
        name, model, cfg, expected = spec
        files = sources.copy()
        if model == "ReducerGraph":
            files["ReducerGraph.tla"] = files["ReducerGraph.tla"].replace(b"RG_APP_MODULE", name.encode())
        code, log = app_kit.execute(jar, out, files, model, name, cfg, pin=TLC)
        if model == "DeliveryInduction":
            row = delivery_induction.validate(name, expected, code, log)
        elif model == "TransactionExpiry":
            row = transaction_expiry.validate(name.removeprefix("Expiry"), expected, code, log)
        else:
            row = tlc_result.validate(name, expected, code, log, temporal="PROPERTY" in cfg)
        if model == "ReducerGraph":
            reducer_graph.model_graph(log)
        outcome = "witness" if expected and expected.startswith("Never") else (
            "control" if expected else "checked")
        loaded = sorted(catalog.intersection(app_kit.loaded_modules(log)))
        print(name, outcome, row["distinctStates"], flush=True)
        return {"case": name, "module": model, "outcome": outcome, "expectedViolation": expected,
                "distinctStates": row["distinctStates"], "loaded": loaded}

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
        results = list(pool.map(check, cases(root)))
    loaded = set().union(*(row["loaded"] for row in results if row["outcome"] == "checked"))
    if loaded != catalog:
        raise SystemExit(f"Missing modules from positive runs {sorted(catalog - loaded)}")
    counts = {kind: sum(row["outcome"] == kind for row in results)
              for kind in ("checked", "control", "witness")}
    summary = {"scope": "Bounded SDK examples only, independent of application guarantees",
               "cli": CLI, "kitSha256": KIT, "tlcSha256": TLC, "modules": len(catalog),
               "shippedConfigs": len(list(root.rglob("*.cfg"))), **counts, "runs": results}
    (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(f"SDK modules loaded in positive runs {len(loaded)}/{len(catalog)}", counts)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Exercise all SMT models shipped with CDK RSX 0.1.5, without building any app."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys


def run(*command):
    print("+", *command, flush=True)
    subprocess.run(command, check=True)


def read(path):
    return json.loads(path.read_text())


def main(out):
    version = subprocess.check_output(["cdk-rsx", "--version"], text=True).strip()
    if version != "cdk-rsx-cli 0.1.5":
        raise SystemExit(f"Review the SDK model inventory before using {version}")
    out.mkdir(parents=True, exist_ok=False)
    kit = out / "kit"
    run("cdk-rsx", "model", "export", "--target", "ic", "--standard", "icrc", kit)
    verification = kit / "verification"
    proofs = verification / "proofs"
    tools = verification / "tools"
    induction = proofs / "induction"
    owners = proofs / "owner-collections"

    # These SDK suites require the exact expected failures of deliberate faults.
    run(sys.executable, "-B", induction / "check.py", "--output", out / "induction")
    run(sys.executable, "-B", tools / "owner_collections.py", "model", "--output", out / "collections")
    run(sys.executable, "-B", tools / "owner_history.py", "--output", out / "history")

    # Use the independent successor and admission checks from the SDK guide.
    run("cdk-rsx", "model", "induct", "--target", "ic",
        "--module", owners / "OwnerCollections.smt2", "--module", owners / "OwnerIndex.smt2",
        "--module", induction / "IndexedOwner.smt2", "--model", induction / "OwnerIndexContract.smt2",
        "--enabled", "Enabled", "--successor", "Expected", "--guarantee", "Exact",
        "--guarantee", "Admission", "--cover", "StoredZero", "--cover", "Denied",
        "--path", "Fund,Clear", "--out-dir", out / "index")
    # Same shared mathematical rules as the SDK Notices portable starter.
    notices = proofs / "reducer-graph/notices/notices.smt2"
    run("cdk-rsx", "model", "induct", "--target", "portable", "--model", notices,
        "--component", "Empty", "--case", "Append", "--case", "Reject", "--enabled", "Enabled",
        "--successor", "Expected", "--guarantee", "Once", "--guarantee", "RefusalFrame",
        "--path", "Append,Reject,Append", "--out-dir", out / "notices")

    # SMT-only portion of owner-sequences/check.py. The TLA+ suite covers the queue.
    window = proofs / "owner-sequences/Window.smt2"
    answers = subprocess.check_output(["z3", window], text=True, timeout=30).splitlines()
    if answers != ["unsat"] * 3 + ["sat"] * 2:
        raise SystemExit(f"Queue suffix proof, witness or wrong-end control failed: {answers}")

    inputs = [window, notices, *[induction / f"{name}.smt2" for name in
              ("Custody", "Escrow", "IndexedOwner", "OwnerIndexContract", "Settlement")],
              *[owners / f"{name}.smt2" for name in ("HistoryLedger", "HistoryPoint", "Ledger",
                                                 "Ordered", "OwnerCollections", "OwnerIndex", "claims")]]
    if set(inputs) != set(verification.rglob("*.smt2")):
        raise SystemExit("SDK SMT inventory changed")
    cases = {p.parent.name: read(p)["status"] for p in sorted((out / "induction").glob("*/result.json"))}
    collections = read(out / "collections/summary.json")
    history = read(out / "history/summary.json")
    report = {
        "scope": "SDK mathematical examples only. No application, native or installed evidence.",
        "cli": version,
        "solver": collections["solver"]["version"],
        "models": {str(p.relative_to(proofs)): hashlib.sha256(p.read_bytes()).hexdigest() for p in inputs},
        "induction": cases,
        "collections": {k: len(v) for k, v in collections["model"].items()},
        "history": {"proofs": list(history["proofs"]), "controls": list(history["controls"])},
        "index": read(out / "index/result.json")["status"],
        "notices": read(out / "notices/result.json")["status"],
        "window": answers,
    }
    (out / "summary.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"Checked {len(inputs)} SDK SMT files. Details in {out / 'summary.json'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, required=True, help="Fresh evidence directory")
    main(parser.parse_args().out_dir.resolve())
